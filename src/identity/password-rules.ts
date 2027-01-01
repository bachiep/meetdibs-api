import { z } from 'zod';
import { AppError } from '../platform/errors.js';

/** Long instead of complicated, as NIST SP 800-63B-4 advises for a password used alone. */
export const NewPassword = z.string().min(15).max(256);

/** After these, only a new password lets its owner in. */
export const MAX_FAILURES_IN_A_ROW = 100;

// What long passwords that many people share are put together from.
const COMMON_PARTS = [
  ...['password', 'passw', 'matkhau', 'admin', 'administrator', 'welcome', 'login', 'letmein'],
  ...['iloveyou', 'anhyeuem', 'emyeuanh', 'yeuem', 'vietnam', 'hanoi', 'saigon', 'meetdibs'],
  ...['qwertyuiop', 'qwerty', 'asdfghjkl', 'asdfgh', 'asdf', 'zxcvbnm', 'zxcvbn', 'zxcv'],
  ...[
    'qaz',
    'wsx',
    'edc',
    'rfv',
    'tgb',
    'yhn',
    'ujm',
    'abcdefghijklmnopqrstuvwxyz',
    'abcdef',
    'abc',
  ],
  ...['dragon', 'monkey', 'football', 'baseball', 'sunshine', 'princess', 'superman', 'changeme'],
];

const lettersOf = (text: string) =>
  text
    .normalize('NFD')
    .toLowerCase()
    .replaceAll('đ', 'd')
    .replace(/[^\p{Letter}]/gu, '');

/** True when only common words, the person's own email, digits or one repeated piece are in it. */
export function isCommonPassword(password: string, email: string): boolean {
  if (/^(.+?)\1+$/su.test(password)) return true;
  const own = [lettersOf(email), lettersOf(email.split('@')[0]!)].filter(
    ({ length }) => length > 2,
  );
  const left = [...own, ...COMMON_PARTS].reduce(
    (text, part) => text.replaceAll(part, ''),
    lettersOf(password),
  );
  return left === '';
}

export const refusePassword = (path: string, reason: 'common' | 'wrong') =>
  new AppError('VALIDATION_FAILED', 'Dữ liệu gửi lên không hợp lệ.', {
    fields: [{ path, reason }],
  });
