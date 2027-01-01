import { setTimeout } from 'node:timers/promises';
import type { Letter } from '../../src/notification/letter.js';
import type { Mail, Mailer } from '../../src/notification/mailer.js';

/** Makes the app believe that a mail service is set up. */
export const MAIL_ENV = {
  SMTP_URL: 'smtp://127.0.0.1:1',
  MAIL_FROM: 'no-reply@example.test',
};

/** Keeps what would be sent. While `isDown`, it takes nothing. */
export class TestMailbox implements Mailer {
  readonly mails: Mail[] = [];
  tries = 0;
  isDown = false;
  /** How long it takes to answer, in milliseconds. */
  delay = 0;

  async send(mail: Mail) {
    this.tries += 1;
    if (this.delay) await setTimeout(this.delay);
    if (this.isDown) {
      const error = new Error(`451 no service for ${mail.to}`);
      throw Object.assign(error, { code: 'ECONNECTION', responseCode: 451 });
    }
    this.mails.push(mail);
  }

  close() {}

  /** Takes out what has arrived, as text: who it is for, the subject, then the content. */
  take() {
    return this.mails
      .splice(0)
      .map(({ to, letter }) => ({ to, subject: letter.subject, text: textOf(letter) }));
  }
}

export const textOf = ({ lines, action }: Letter) =>
  [...lines, ...(action ? [action.url] : [])].join('\n');
