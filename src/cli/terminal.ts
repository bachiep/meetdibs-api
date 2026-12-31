import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { ZodError } from 'zod';
import { openDatabase, type Database } from '../platform/database/database.js';

/** Asks one question. A secret answer is not shown while it is typed. */
type Ask = (question: string, options?: { secret?: boolean }) => Promise<string>;

/** Runs a command that asks for what it needs, and says in one line why it could not be done. */
export async function runCommand(command: (platform: Database, ask: Ask) => Promise<string>) {
  const url = process.env.PLATFORM_DATABASE_URL;
  if (!url) throw new Error('PLATFORM_DATABASE_URL is not set');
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

  const ask: Ask = async (question, { secret = false } = {}) => {
    process.stdout.write(question);
    hidden = secret;
    const answer = await answers.next();
    hidden = false;
    if (secret) process.stdout.write('\n');
    if (answer.done) throw new Error('Cancelled');
    return answer.value;
  };

  const db = openDatabase(url);
  try {
    console.log(await command(db, ask));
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
}

export async function askNewPassword(ask: Ask) {
  const password = await ask('Mật khẩu (ít nhất 15 ký tự): ', { secret: true });
  if (password !== (await ask('Nhập lại mật khẩu: ', { secret: true }))) {
    throw new Error('Hai lần nhập mật khẩu không giống nhau');
  }
  return password;
}

export async function askPerson(ask: Ask) {
  const email = await ask('Email: ');
  const fullName = await ask('Họ tên: ');
  return { email, fullName, password: await askNewPassword(ask) };
}
