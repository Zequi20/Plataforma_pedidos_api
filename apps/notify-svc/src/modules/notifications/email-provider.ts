import nodemailer, { type Transporter } from 'nodemailer';
import type { Logger } from 'pino';

import { env } from '../../env';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

export class SmtpEmailProvider implements EmailProvider {
  private readonly transporter: Transporter;

  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    this.transporter = nodemailer.createTransport(smtpUrl);
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }
}

export class NoopEmailProvider implements EmailProvider {
  constructor(private readonly logger: Logger) {}

  send(message: EmailMessage): Promise<void> {
    this.logger.warn({ subject: message.subject }, 'Email delivery disabled (EMAIL_PROVIDER=noop)');
    return Promise.resolve();
  }
}

export const createEmailProvider = (logger: Logger): EmailProvider => {
  if (env.EMAIL_PROVIDER === 'smtp' && env.SMTP_URL && env.EMAIL_FROM) {
    return new SmtpEmailProvider(env.SMTP_URL, env.EMAIL_FROM);
  }

  return new NoopEmailProvider(logger);
};
