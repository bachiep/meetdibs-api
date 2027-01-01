import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { renderLetter } from '../../src/notification/letter.js';
import { SmtpMailer } from '../../src/notification/mailer.js';

/** Just enough of a mail server to read what arrives. It does not offer encryption. */
async function startMailServer() {
  const received: string[] = [];
  const server = createServer((socket) => {
    let inData = false;
    let data = '';
    socket.write('220 test\r\n');
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      for (const line of chunk.toString().split('\r\n')) {
        if (inData) {
          if (line === '.') {
            inData = false;
            received.push(data);
            socket.write('250 taken\r\n');
          } else data += `${line}\n`;
        } else if (line.startsWith('EHLO')) socket.write('250 test\r\n');
        else if (line === 'DATA') {
          inData = true;
          socket.write('354 go\r\n');
        } else if (line === 'QUIT') socket.end('221 bye\r\n');
        else if (line) {
          received.push(line);
          socket.write('250 ok\r\n');
        }
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => void server.close());
  return { url: `smtp://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

const mail = {
  id: '01890000-0000-7000-8000-000000000001',
  to: 'chi@example.test',
  letter: {
    subject: 'Đổi giờ\r\nBcc: thief@example.test',
    lines: ['Xin chào <script>alert(1)</script>'],
    action: { label: 'Mở', url: 'https://rooms.example.test/?a=1&b="2"' },
  },
};

describe('the mail service', () => {
  it('sends to one address only, with the same message id every time', async () => {
    const { url, received } = await startMailServer();
    const mailer = new SmtpMailer({ url, from: 'no-reply@example.test', requireTls: false });
    onTestFinished(() => mailer.close());
    await mailer.send(mail);
    const all = received.join('\n');
    expect(received.filter((line) => line.startsWith('RCPT'))).toEqual([
      'RCPT TO:<chi@example.test>',
    ]);
    const [headers] = received.at(-1)!.split('\n\n');
    expect(headers).toContain('Subject:');
    expect(headers).not.toMatch(/^Bcc:/im);
    expect(all).toContain(`Message-ID: <${mail.id}@example.test>`);
    expect(all).toContain('Auto-Submitted: auto-generated');
  });

  it('AC-KT15-01 sends the calendar file as an invitation and as an attachment', async () => {
    const { url, received } = await startMailServer();
    const mailer = new SmtpMailer({ url, from: 'no-reply@example.test', requireTls: false });
    onTestFinished(() => mailer.close());
    const calendar = { method: 'CANCEL' as const, content: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n' };
    await mailer.send({ ...mail, letter: { ...mail.letter, calendar } });
    const message = received.at(-1)!.replaceAll('\n ', ' ');
    expect(message).toMatch(/Content-Type: text\/calendar; charset=utf-8; method=CANCEL/i);
    expect(message).toMatch(/Content-Disposition: attachment; filename=meeting\.ics/i);
  });

  it('does not send in the clear when encryption is required', async () => {
    const { url, received } = await startMailServer();
    const mailer = new SmtpMailer({ url, from: 'no-reply@example.test', requireTls: true });
    onTestFinished(() => mailer.close());
    await expect(mailer.send(mail)).rejects.toThrow();
    expect(received.join('\n')).not.toMatch(/chi@example|Xin/);
  });

  it('shows what people wrote as text', () => {
    const { html, text } = renderLetter(mail.letter);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script');
    expect(html).toContain('href="https://rooms.example.test/?a=1&amp;b=&quot;2&quot;"');
    expect(text).toContain('https://rooms.example.test/?a=1&b="2"');
  });
});
