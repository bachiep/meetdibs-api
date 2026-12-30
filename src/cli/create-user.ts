import type { Role } from '../platform/http/access.js';
import { addPerson } from './add-person.js';
import { askPerson, runCommand } from './terminal.js';

const ROLES: Record<string, Role> = { 1: 'ADMIN', 2: 'ORGANIZER', 3: 'PARTICIPANT' };

await runCommand(async (platform, ask) => {
  const companies = await platform
    .selectFrom('companies')
    .select(['id', 'name'])
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  // By number: two companies may have the same name.
  companies.forEach(({ name }, i) => console.log(`${i + 1}. ${name}`));
  const company = companies[Number(await ask('Thêm vào công ty số: ')) - 1];
  if (!company) throw new Error('Không có công ty này.');

  const chosen = await ask(
    'Vai trò (1 quản trị viên, 2 người đặt lịch, 3 người tham dự; nhiều vai trò thì cách nhau dấu phẩy): ',
  );
  const roles = chosen.split(',').map((number) => {
    const role = ROLES[number.trim()];
    if (!role) throw new Error('Không có vai trò này.');
    return role;
  });
  await addPerson(platform, company.id, { ...(await askPerson(ask)), roles });
  return `Đã thêm người dùng vào ${company.name}.`;
});
