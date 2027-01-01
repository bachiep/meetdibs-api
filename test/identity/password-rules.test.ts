import { expect, it } from 'vitest';
import { isCommonPassword } from '../../src/identity/password-rules.js';

const isCommon = (password: string) => isCommonPassword(password, 'nguyen.binh@example.test');

it.each([
  ...[
    'passwordpassword',
    'Password1234567!',
    '123456789012345',
    'mật khẩu mật khẩu',
    'aaaaaaaaaaaaaaaa',
  ],
  ...['1qaz2wsx3edc4rfv', 'qwertyuiopasdfghjkl', 'nguyen.binh@example.test', 'nguyenbinh2026!!'],
])('AC-KT02-06 refuses %s', (password) => expect(isCommon(password)).toBe(true));

it.each(['cathaibanghebon', 'bon con meo di hop sang nay', 'correct horse battery staple'])(
  'AC-KT02-06 takes %s',
  (password) => expect(isCommon(password)).toBe(false),
);
