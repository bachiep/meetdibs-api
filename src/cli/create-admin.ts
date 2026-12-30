import { companyExists } from '../identity/companies.js';
import { createFirstCompany } from './first-company.js';
import { askPerson, runCommand } from './terminal.js';

await runCommand(async (platform, ask) => {
  if (await companyExists(platform)) return 'Đã có công ty, không thay đổi gì.';
  const companyName = await ask('Tên công ty: ');
  const result = await createFirstCompany(platform, { companyName, ...(await askPerson(ask)) });
  return result === 'CREATED' ? 'Đã tạo công ty và chủ công ty.' : 'Đã có công ty.';
});
