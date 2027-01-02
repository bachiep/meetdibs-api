import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { migrate } from '../../src/platform/database/migrate.js';
import { addTestCompany, COMPANY_OWNER, connectTo } from '../support/company.js';
import { createTestDatabase } from '../support/database.js';

it('upgrades and rolls back live reset links and invitation windows', async () => {
  const database = await createTestDatabase('template0');
  const url = database.url('meetdibs_owner');
  const db = await connectTo(url);
  try {
    await migrate(url, { target: '0014_invitations' });
    await addTestCompany(url);
    const issue = (key: string) =>
      db.query(
        `
      INSERT INTO account_tokens (account_id,purpose,token_hash,expires_at)
      SELECT account_id,'RESET_PASSWORD',sha256(convert_to($1,'UTF8')),now()+interval '30 minutes'
      FROM users WHERE id=$2`,
        [key, COMPANY_OWNER],
      );
    await issue('first');
    await db.query(
      `INSERT INTO invitations(email,roles,invited_by,created_at,expires_at,asked_at,scheduled_at)
      VALUES ('Example@example.test','{ORGANIZER}',$1,now(),now()+interval '1 day',
        ARRAY[now()-interval '61 minutes',now()-interval '2 minutes',now()],now())`,
      [COMPANY_OWNER],
    );
    await migrate(url);
    const countRequests = async () =>
      (
        await db.query(`SELECT requested_at FROM invitation_requests
      WHERE email_hash=sha256(convert_to('example@example.test','UTF8'))`)
      ).rowCount;
    expect(await countRequests()).toBe(2);
    await issue('second');
    expect((await db.query('SELECT purpose FROM account_tokens')).rowCount).toBe(2);
    await db.query(await readFile('rollback/0015-0016.sql', 'utf8'));
    expect((await db.query('SELECT purpose FROM account_tokens')).rowCount).toBe(1);
    await db.query(
      `UPDATE account_tokens SET token_hash=sha256(convert_to('renewed','UTF8')) WHERE purpose='RESET_PASSWORD'`,
    );
    await migrate(url);
    expect(await countRequests()).toBe(2);
    expect((await db.query('SELECT purpose FROM account_tokens')).rowCount).toBe(1);
  } finally {
    await db.end();
    await database.drop();
  }
});
