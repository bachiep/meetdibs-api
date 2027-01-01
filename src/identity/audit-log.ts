import type { Transaction } from 'kysely';
import type { DB } from '../platform/database/schema.js';

interface AuditEntry {
  /** Null when the change was made by a command on the server. */
  actorId: string | null;
  action:
    | 'ROLES_CHANGED'
    | 'PERSON_STATUS_CHANGED'
    | 'PERSON_INVITED'
    | 'INVITATION_WITHDRAWN'
    | 'PASSWORD_RESET'
    | 'PASSWORD_CHANGED'
    | 'ROOM_STATUS_CHANGED'
    | 'EQUIPMENT_STATUS_CHANGED'
    | 'MEETING_CHANGED'
    | 'MEETING_CANCELLED'
    | 'MEETING_ORGANIZER_CHANGED'
    | 'CHECK_IN_CODE_CHANGED';
  targetType: 'USER' | 'INVITATION' | 'ROOM' | 'EQUIPMENT' | 'MEETING';
  targetId: string;
  /** Never names, emails or addresses: entries cannot be anonymized later. */
  details: Record<string, string | string[]>;
}

/** Takes a transaction, so that the entry and the change it describes are saved together. */
export async function recordAudit(trx: Transaction<DB>, entry: AuditEntry) {
  await trx
    .insertInto('audit_logs')
    .values({
      actor_id: entry.actorId,
      action: entry.action,
      target_type: entry.targetType,
      target_id: entry.targetId,
      details: JSON.stringify(entry.details),
    })
    .execute();
}
