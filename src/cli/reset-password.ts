import { resetPassword } from './reset-account-password.js';
import { askNewPassword, runCommand } from './terminal.js';

await runCommand(async (platform, ask) => {
  const email = await ask('Email: ');
  await resetPassword(platform, { email, password: await askNewPassword(ask) });
  return 'Đã đổi mật khẩu và đăng xuất người này khỏi mọi thiết bị.';
});
