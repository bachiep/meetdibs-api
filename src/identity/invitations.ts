import { sql } from 'kysely';
import { z } from 'zod';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { ROLES } from '../platform/http/access.js';
import type { PageQuery } from '../platform/http/page.js';
import { recordAudit } from './audit-log.js';

const HOUR = 60 * 60_000;
export const INVITATION_HOURS = 72;
const EMAILS_PER_HOUR = 3;

const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const InviteInput = z.strictObject({
  /** As typed: a line that is no email is answered, not refused together with the others. */
  emails: z.array(z.string().max(400)).min(1).max(50),
  roles: z
    .array(z.enum(ROLES))
    .min(1)
    .refine((roles) => new Set(roles).size === roles.length),
  departmentId: z.uuid().nullable().default(null),
});

const RESULTS = [
  'INVITED',
  'INVALID_EMAIL',
  'ALREADY_MEMBER',
  'ALREADY_INVITED',
  'QUOTA_REACHED',
] as const;
type Result = (typeof RESULTS)[number];

export const InviteResult = z.strictObject({
  /** One for each line, in the same order. */
  items: z.array(z.strictObject({ email: z.string(), result: z.enum(RESULTS) })),
});
export type InviteResult = z.infer<typeof InviteResult>;

const STATES = ['SENDING', 'SENT', 'FAILED', 'EXPIRED'] as const;

export const InvitationList = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.uuid(),
      email: z.string(),
      roles: z.array(z.enum(ROLES)),
      department: z.string().nullable(),
      invitedBy: z.string(),
      expiresAt: z.iso.datetime(),
      state: z.enum(STATES),
    }),
  ),
  total: z.int(),
  /** Staff who have not left and invitations that have not expired count together (BR-43). */
  quota: z.strictObject({ used: z.int(), max: z.int() }),
});
export type InvitationList = z.infer<typeof InvitationList>;

const quotaReached = () =>
  new AppError('QUOTA_REACHED', 'Công ty đã dùng hết số chỗ cho nhân viên.');
const notFound = () =>
  new AppError('NOT_FOUND', 'Không tìm thấy lời mời. Có thể người đó đã nhận rồi.');

/** In one statement, so that somebody who is just accepting is counted once. */
const placesUsed = async (db: Queryable, now: Date) =>
  (
    await db
      .selectNoFrom(
        sql<number>`((SELECT count(*) FROM users WHERE status <> 'INACTIVE')
          + (SELECT count(*) FROM invitations WHERE expires_at > ${now}))::integer`.as('used'),
      )
      .executeTakeFirstOrThrow()
  ).used;

/** Administrators who invite at the same time go one after the other, so the last place goes once. */
async function lockForInviting(trx: Queryable) {
  const company = await trx
    .selectFrom('companies')
    .select(['status', 'max_users as max'])
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow();
  if (company.status !== 'ACTIVE') {
    throw new AppError('INVALID_STATE', 'Công ty đang chờ duyệt nên chưa mời được ai.');
  }
  return company;
}

/** The email goes out soon; the old link stops working at once. */
const toBeSent = (now: Date) => ({
  token_hash: null,
  status: 'PENDING',
  scheduled_at: now,
  sent_at: null,
  attempts: 0,
  last_error: null,
  expires_at: new Date(now.getTime() + INVITATION_HOURS * HOUR),
});

export const invite = (
  db: Database,
  now: Date,
  actorId: string,
  { emails, roles, departmentId }: z.infer<typeof InviteInput>,
): Promise<InviteResult> =>
  db.transaction().execute(async (trx) => {
    const { max } = await lockForInviting(trx);
    if (departmentId !== null) await requireDepartment(trx, departmentId);

    const inviteOne = async (email: string): Promise<Result> => {
      const member = await trx
        .selectFrom('users')
        .select('id')
        .where(sql`lower(email)`, '=', email)
        .where('status', '<>', 'INACTIVE') // somebody who left may come back
        .executeTakeFirst();
      if (member) return 'ALREADY_MEMBER';
      const open = await trx
        .selectFrom('invitations')
        .select('id')
        .where(sql`lower(email)`, '=', email)
        .where('expires_at', '>', now)
        .executeTakeFirst();
      if (open) return 'ALREADY_INVITED';
      if ((await placesUsed(trx, now)) >= max) return 'QUOTA_REACHED';
      await trx
        .deleteFrom('invitations') // one that expired
        .where(sql`lower(email)`, '=', email)
        .execute();
      const { id } = await trx
        .insertInto('invitations')
        .values({
          email,
          roles: [...roles].sort(),
          department_id: departmentId,
          invited_by: actorId,
          created_at: now,
          asked_at: [now],
          ...toBeSent(now),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await recordAudit(trx, {
        actorId,
        action: 'PERSON_INVITED',
        targetType: 'INVITATION',
        targetId: id,
        details: { roles: [...roles].sort() },
      });
      return 'INVITED';
    };

    const items: InviteResult['items'] = [];
    for (const line of emails) {
      const email = Email.safeParse(line);
      items.push(
        email.success
          ? { email: email.data, result: await inviteOne(email.data) }
          : { email: line.trim(), result: 'INVALID_EMAIL' },
      );
    }
    return { items };
  });

async function requireDepartment(db: Queryable, id: string) {
  const department = await db
    .selectFrom('departments')
    .select('id')
    .where('id', '=', id)
    .where('status', '=', 'ACTIVE')
    .executeTakeFirst();
  if (!department) throw new AppError('NOT_FOUND', 'Không tìm thấy phòng ban.');
}

export const resendInvitation = (db: Database, now: Date, id: string): Promise<void> =>
  db.transaction().execute(async (trx) => {
    const { max } = await lockForInviting(trx);
    const invitation = await trx
      .selectFrom('invitations')
      .select(['expires_at as expiresAt', 'asked_at as askedAt'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!invitation) throw notFound();
    const recent = invitation.askedAt.filter((time) => time.getTime() > now.getTime() - HOUR);
    if (recent.length >= EMAILS_PER_HOUR) {
      const waitMs = recent[0]!.getTime() + HOUR - now.getTime();
      throw new AppError('RATE_LIMITED', 'Lời mời này vừa được gửi nhiều lần.', {
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      });
    }
    // One that expired had given its place back.
    if (invitation.expiresAt <= now && (await placesUsed(trx, now)) >= max) throw quotaReached();
    await trx
      .updateTable('invitations')
      .set({ ...toBeSent(now), asked_at: [...recent, now] })
      .where('id', '=', id)
      .execute();
  });

export const withdrawInvitation = (db: Database, actorId: string, id: string): Promise<void> =>
  db.transaction().execute(async (trx) => {
    const deleted = await trx.deleteFrom('invitations').where('id', '=', id).executeTakeFirst();
    if (deleted.numDeletedRows === 0n) throw notFound();
    await recordAudit(trx, {
      actorId,
      action: 'INVITATION_WITHDRAWN',
      targetType: 'INVITATION',
      targetId: id,
      details: {},
    });
  });

export async function listInvitations(
  db: Queryable,
  now: Date,
  { page, pageSize }: PageQuery,
): Promise<InvitationList> {
  const state = sql<(typeof STATES)[number]>`CASE
    WHEN i.expires_at <= ${now} THEN 'EXPIRED'
    WHEN i.status = 'PENDING' THEN 'SENDING' ELSE i.status END`;
  const [items, { total }, { max }, used] = await Promise.all([
    db
      .selectFrom('invitations as i')
      .innerJoin('users as u', 'u.id', 'i.invited_by')
      .leftJoin('departments as d', 'd.id', 'i.department_id')
      .select([
        'i.id',
        'i.email',
        sql<(typeof ROLES)[number][]>`i.roles`.as('roles'),
        'd.name as department',
        'u.full_name as invitedBy',
        'i.expires_at as expiresAt',
        state.as('state'),
      ])
      .orderBy('i.created_at', 'desc')
      .orderBy('i.id', 'desc')
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    db
      .selectFrom('invitations')
      .select((eb) => eb.cast<number>(eb.fn.countAll(), 'integer').as('total'))
      .executeTakeFirstOrThrow(),
    db.selectFrom('companies').select('max_users as max').executeTakeFirstOrThrow(),
    placesUsed(db, now),
  ]);
  return {
    items: items.map((item) => ({ ...item, expiresAt: item.expiresAt.toISOString() })),
    total,
    quota: { used, max },
  };
}
