import { Global, Module, type DynamicModule } from '@nestjs/common';
import type { Config } from '../platform/config.js';
import { AccountComposers, Composers } from './composers.js';
import { MailJob } from './mail-job.js';
import { Mailer, SmtpMailer } from './mailer.js';
import { Outboxes } from './outboxes.js';

const noMailer: Mailer = {
  send: () => Promise.reject(new Error('SMTP_URL is not set')),
  close: () => undefined,
};

@Global()
@Module({})
export class NotificationModule {
  static register({ mail }: Config, mailer?: Mailer): DynamicModule {
    return {
      module: NotificationModule,
      providers: [
        AccountComposers,
        Composers,
        MailJob,
        Outboxes,
        { provide: Mailer, useFactory: () => mailer ?? (mail ? new SmtpMailer(mail) : noMailer) },
      ],
      exports: [AccountComposers, Composers, Outboxes],
    };
  }
}
