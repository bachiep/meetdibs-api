import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/identity/password.js';

describe('password hashing', () => {
  it('accepts the right password and refuses others', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/,
    );
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('correct horse batterz', hash)).toBe(false);
  });

  it('reads hashes made by other tools and with other parameters', async () => {
    // Salt "somesalt"; the value was computed with Python's cryptography library.
    const hash =
      '$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHQ$CTFhFdXPJO1aFaMaO6Mm5c8y7cJHAph8ArZWb2GRPPc';
    expect(await verifyPassword('password', hash)).toBe(true);
    expect(await verifyPassword('passwore', hash)).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword('same password')).not.toBe(await hashPassword('same password'));
  });

  it('treats composed and decomposed Vietnamese letters as the same password', async () => {
    const hash = await hashPassword('mật khẩu của tôi'.normalize('NFC'));
    expect(await verifyPassword('mật khẩu của tôi'.normalize('NFD'), hash)).toBe(true);
  });
});
