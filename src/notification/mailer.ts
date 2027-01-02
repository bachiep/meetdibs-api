import { createTransport, type Transporter } from 'nodemailer';
import type { MailSettings } from '../platform/config.js';
import { renderLetter, type Letter } from './letter.js';

export interface Mail {
  /** The same each time this email is tried, so that a mail program can drop a second copy. */
  id: string;
  to: string;
  letter: Letter;
}

/** Hands an email to the mail service. Throws when the service did not take it. */
export abstract class Mailer {
  abstract send(mail: Mail): Promise<void>;
  abstract close(): void;
}

export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;
  private readonly domain: string;

  constructor(private readonly settings: MailSettings) {
    this.domain = settings.from.slice(settings.from.lastIndexOf('@') + 1);
    this.transport = createTransport({
      url: settings.url,
      requireTLS: settings.requireTls,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  async send({ id, to, letter }: Mail) {
    await this.transport.sendMail({
      from: { name: 'MeetDibs', address: this.settings.from },
      to: { name: '', address: to },
      messageId: `<${id}@${this.domain}>`,
      headers: { 'Auto-Submitted': 'auto-generated' },
      ...renderLetter(letter),
      ...(letter.calendar && { icalEvent: { ...letter.calendar, filename: 'meeting.ics' } }),
    });
  }

  close() {
    this.transport.close();
  }
}
