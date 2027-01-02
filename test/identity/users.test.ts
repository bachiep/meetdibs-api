import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertSession } from '../../src/identity/sessions.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { api, startApp, WEB } from '../support/app.js';
import { COMPANY_OWNER } from '../support/company.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';

describe('US-20 users and roles', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;

  beforeAll(async () => {
    running = await startApp();
    owner = await connectOwner(running.database.url('meetdibs_owner'));
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  // Each test counts administrators, so none may be left over from the previous one.
  const clearPeople = () =>
    owner.db.query(`
      TRUNCATE sessions, user_credentials, user_roles, audit_logs;
      DELETE FROM users WHERE id <> '${COMPANY_OWNER}';
      DELETE FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.account_id = a.id);`);
  beforeEach(clearPeople);

  const signIn = async (email: string) => {
    const response = await api(running.server)
      .post('/api/v1/auth/login')
      .set('Origin', WEB)
      .send({ email, password: PASSWORD })
      .expect(200);
    return response.get('Set-Cookie')![0]!.split(';')[0]!;
  };
  const addSignedIn = async (person: Parameters<typeof owner.addUser>[0]) => {
    const user = await owner.addUser(person);
    return { ...user, cookie: await signIn(user.email) };
  };
  /** Without a password: hashing one is slow on purpose, too slow to repeat in a loop. */
  const addAdminWithSession = async () => {
    const { id, accountId } = await owner.addUser({ roles: ['ADMIN'], password: false });
    const token = await insertSession(running.app.get(PlatformDatabase), accountId, new Date());
    return { id, cookie: `session=${token}` };
  };
  const get = (path: string, cookie: string) =>
    api(running.server).get(`/api/v1/${path}`).set('Cookie', cookie);
  const setRoles = (cookie: string, userId: string, roles: unknown) =>
    api(running.server)
      .put(`/api/v1/users/${userId}/roles`)
      .set({ Cookie: cookie, Origin: WEB })
      .send({ roles });
  const auditLog = async () => {
    const { rows } = await owner.db.query<Record<string, unknown>>(
      'SELECT actor_id, action, target_type, target_id, details FROM audit_logs',
    );
    return rows;
  };
  const activeAdmins = async () =>
    (
      await owner.db.query(
        `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
         WHERE r.code = 'ADMIN' AND u.status = 'ACTIVE'`,
      )
    ).rowCount;

  it('refuses profile and role changes for inactive staff without writing an audit entry', async () => {
    const { cookie } = await addAdminWithSession();
    const { id } = await owner.addUser({ roles: ['PARTICIPANT'], fullName: 'Former member' });
    await owner.db.query("UPDATE users SET status='INACTIVE',deactivated_at=now() WHERE id=$1", [
      id,
    ]);
    const edit = await api(running.server)
      .patch(`/api/v1/users/${id}`)
      .set({ Cookie: cookie, Origin: WEB })
      .send({ fullName: 'Edited' });
    const roles = await setRoles(cookie, id, ['ORGANIZER']);
    expect([edit.status, roles.status]).toEqual([409, 409]);
    for (const response of [edit, roles])
      expect(response.body).toMatchObject({ code: 'INVALID_STATE' });
    expect(
      (
        await owner.db.query(
          `SELECT u.full_name,r.code FROM users u
      JOIN user_roles ur ON u.id=ur.user_id JOIN roles r ON r.id=ur.role_id WHERE u.id=$1`,
          [id],
        )
      ).rows,
    ).toEqual([{ full_name: 'Former member', code: 'PARTICIPANT' }]);
    expect(await auditLog()).toEqual([]);
  });

  it('lists people with their roles, page by page, in a stable order', async () => {
    const admin = await addSignedIn({ roles: ['ADMIN'], fullName: 'Chi' });
    const binh = await owner.addUser({ roles: ['PARTICIPANT', 'ORGANIZER'], fullName: 'Bình' });
    const an = await owner.addUser({ fullName: 'An' });
    const rest = { status: 'ACTIVE', department: null, isOwner: false };
    const first = await get('users?pageSize=2', admin.cookie).expect(200);
    expect(first.body).toEqual({
      items: [
        { id: an.id, email: an.email, fullName: 'An', roles: [], ...rest },
        {
          id: binh.id,
          email: binh.email,
          fullName: 'Bình',
          roles: ['ORGANIZER', 'PARTICIPANT'],
          ...rest,
        },
      ],
      total: 4, // with the owner of the company
    });
    const second = await get('users?pageSize=2&page=2', admin.cookie).expect(200);
    expect(second.body).toMatchObject({
      items: [{ id: admin.id }, { id: COMPANY_OWNER }],
      total: 4,
    });
  });

  it.each(['page=0', 'pageSize=101', 'pageSize=x', 'sort=password'])(
    'rejects the query %s',
    async (query) => {
      const admin = await addSignedIn({ roles: ['ADMIN'] });
      await get(`users?${query}`, admin.cookie).expect(400);
    },
  );

  it('AC-US20-01 applies a role change on the very next call', async () => {
    const admin = await addSignedIn({ roles: ['ADMIN'] });
    const user = await addSignedIn({ roles: ['PARTICIPANT'] });
    await get('users', user.cookie).expect(403);
    const response = await setRoles(admin.cookie, user.id, ['ADMIN', 'PARTICIPANT']);
    expect([response.status, response.body]).toEqual([200, { roles: ['ADMIN', 'PARTICIPANT'] }]);
    await get('users', user.cookie).expect(200);
    await setRoles(admin.cookie, user.id, ['PARTICIPANT']).expect(200);
    await get('users', user.cookie).expect(403);
  });

  it('AC-US20-02 keeps the last administrator', async () => {
    const admin = await addSignedIn({ roles: ['ADMIN'] });
    await owner.addUser({ roles: ['ADMIN'], status: 'LOCKED' }); // cannot sign in, so does not count
    const response = await setRoles(admin.cookie, admin.id, ['ORGANIZER']);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'INVALID_STATE' });
    await get('users', admin.cookie).expect(200);
    expect(await auditLog()).toEqual([]);
  });

  it('AC-US20-04 leaves one administrator when two remove each other together', async () => {
    for (let round = 0; round < 10; round++) {
      await clearPeople();
      const a = await addAdminWithSession();
      const b = await addAdminWithSession();
      const responses = await Promise.all([
        setRoles(a.cookie, b.id, ['ORGANIZER']),
        setRoles(b.cookie, a.id, ['ORGANIZER']),
      ]);
      expect(responses.map((response) => response.status)).toContain(200);
      expect(await activeAdmins()).toBe(1);
    }
  });

  it('AC-US20-05 records who changed which roles, once, without personal data', async () => {
    const admin = await addSignedIn({ roles: ['ADMIN'] });
    const user = await owner.addUser({ roles: ['PARTICIPANT'], fullName: 'Secret Name' });
    await setRoles(admin.cookie, user.id, ['ORGANIZER', 'PARTICIPANT']).expect(200);
    await setRoles(admin.cookie, user.id, ['PARTICIPANT', 'ORGANIZER']).expect(200); // no change
    expect(await auditLog()).toEqual([
      {
        actor_id: admin.id,
        action: 'ROLES_CHANGED',
        target_type: 'USER',
        target_id: user.id,
        details: { from: ['PARTICIPANT'], to: ['ORGANIZER', 'PARTICIPANT'] },
      },
    ]);
  });

  it('remembers who granted each role and keeps the grants that did not change', async () => {
    const admin = await addSignedIn({ roles: ['ADMIN'] });
    const user = await owner.addUser({ roles: ['PARTICIPANT'] });
    await setRoles(admin.cookie, user.id, ['ORGANIZER', 'PARTICIPANT']).expect(200);
    const { rows } = await owner.db.query(
      `SELECT r.code, ur.granted_by FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 ORDER BY r.code`,
      [user.id],
    );
    expect(rows).toEqual([
      { code: 'ORGANIZER', granted_by: admin.id },
      { code: 'PARTICIPANT', granted_by: null },
    ]);
  });

  it.each<[string, unknown]>([
    ['an unknown role', ['ROOT']],
    ['a repeated role', ['ADMIN', 'ADMIN']],
    ['no role at all', []],
    ['something else than a list', 'ADMIN'],
  ])('rejects %s', async (_, roles) => {
    const admin = await addSignedIn({ roles: ['ADMIN'] });
    await setRoles(admin.cookie, admin.id, roles).expect(400);
  });

  it('answers 404 for a person who does not exist and 400 for a broken id', async () => {
    const admin = await addSignedIn({ roles: ['ADMIN'] });
    await setRoles(admin.cookie, randomUUID(), ['ORGANIZER']).expect(404);
    await setRoles(admin.cookie, 'not-an-id', ['ORGANIZER']).expect(400);
  });

  it.each<Role[]>([['ORGANIZER'], ['PARTICIPANT']])(
    'AC-US20-03 does not let a %s change roles, not even their own',
    async (role) => {
      const user = await addSignedIn({ roles: [role] });
      await setRoles(user.cookie, user.id, ['ADMIN']).expect(403);
    },
  );
});
