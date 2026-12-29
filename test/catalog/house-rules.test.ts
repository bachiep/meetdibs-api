import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApp, WEB } from '../support/app.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';

describe('US-10 house rules', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;

  const signInAs = async (role: Role) => {
    const { id, email } = await owner.addUser({ roles: [role] });
    const response = await request(running.server)
      .post('/api/v1/auth/login')
      .set('Origin', WEB)
      .send({ email, password: PASSWORD })
      .expect(200);
    return { id, cookie: response.get('Set-Cookie')![0]!.split(';')[0]! };
  };
  const read = async (cookie: string) => {
    const response = await request(running.server)
      .get('/api/v1/house-rules')
      .set('Cookie', cookie)
      .expect(200);
    return response.body as { content: string; updatedAt: string };
  };
  const write = (cookie: string, content: unknown) =>
    request(running.server)
      .put('/api/v1/house-rules')
      .set('Origin', WEB)
      .set('Cookie', cookie)
      .send({ content });

  beforeAll(async () => {
    running = await startApp();
    owner = await connectOwner(running.database.url('meetdibs_owner'));
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });

  it('AC-US10-05 TC-2-115 starts with seven rules that only administrators change', async () => {
    const admin = await signInAs('ADMIN');
    const organizer = await signInAs('ORGANIZER');
    const before = await read(organizer.cookie);
    expect(before.content.split('\n')).toHaveLength(7);

    const content = 'Đến đúng giờ.\nTắt đèn khi về.';
    const saved = await write(admin.cookie, ` ${content}\n`).expect(200);
    expect(saved.body).toMatchObject({ content });
    const after = await read(organizer.cookie);
    expect(after).toEqual(saved.body);
    expect(Date.parse(after.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt));
    const { rows } = await owner.db.query('SELECT updated_by FROM house_rules');
    expect(rows).toEqual([{ updated_by: admin.id }]);

    await write(admin.cookie, 'a'.repeat(5000)).expect(200);
    for (const wrong of ['a'.repeat(5001), ' \n ', null]) {
      await write(admin.cookie, wrong).expect(400);
    }
    expect((await write(organizer.cookie, content)).body).toMatchObject({ code: 'FORBIDDEN' });
    expect((await write('', content)).body).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await read(organizer.cookie)).content).toHaveLength(5000);
  });

  it('keeps one text for the whole company', async () => {
    await expect(
      owner.db.query("INSERT INTO house_rules (id, content) VALUES (2, 'x')"),
    ).rejects.toMatchObject({ constraint: 'house_rules_id_check' });
  });
});
