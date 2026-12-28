import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { ZodError } from 'zod';
import { createFirstAdmin } from '../identity/create-admin.js';
import { administratorExists } from '../identity/roles.js';
import { openDatabase } from '../platform/database/database.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
// A password given as an argument would stay in the shell history and the process list.
if (process.argv.length > 2) throw new Error('This command takes no arguments, it asks for them');

let hidden = false;
const output = new Writable({
  write(chunk: Buffer, _encoding, done) {
    if (!hidden) process.stdout.write(chunk);
    done();
  },
});
const lines = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
const answers = lines[Symbol.asyncIterator]();

async function ask(question: string, { secret = false } = {}) {
  process.stdout.write(question);
  hidden = secret;
  const answer = await answers.next();
  hidden = false;
  if (secret) process.stdout.write('\n');
  if (answer.done) throw new Error('Cancelled');
  return answer.value;
}

const db = openDatabase(url);
try {
  if (await administratorExists(db)) {
    console.log('Đã có quản trị viên, không thay đổi gì.');
  } else {
    const email = await ask('Email: ');
    const fullName = await ask('Họ tên: ');
    const password = await ask('Mật khẩu (ít nhất 15 ký tự): ', { secret: true });
    if (password !== (await ask('Nhập lại mật khẩu: ', { secret: true }))) {
      throw new Error('Hai lần nhập mật khẩu không giống nhau');
    }
    const result = await createFirstAdmin(db, { email, fullName, password });
    console.log(result === 'CREATED' ? 'Đã tạo quản trị viên.' : 'Đã có quản trị viên.');
  }
} catch (error) {
  // Field names only: the default text of a validation error may repeat what was typed.
  const reason =
    error instanceof ZodError
      ? `Không hợp lệ: ${error.issues.map((issue) => issue.path.join('.')).join(', ')}`
      : (error as Error).message;
  console.error(reason);
  process.exitCode = 1;
} finally {
  lines.close();
  await db.destroy();
}
