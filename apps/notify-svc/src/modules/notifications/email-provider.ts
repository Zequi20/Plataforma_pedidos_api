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

const RESEND_API_URL = 'https://api.resend.com/emails';
const RESEND_TIMEOUT_MS = 10000;

/** Sends through Resend's HTTPS API. Errors propagate so the stream consumer retries the event. */
export class ResendEmailProvider implements EmailProvider {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const response = await this.fetchFn(RESEND_API_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });

    if (!response.ok) {
      // The body names the cause (unverified domain, invalid key, rate limit); keep it short.
      const detail = await response.text().catch(() => '');
      throw new Error(`Resend responded ${response.status}: ${detail.slice(0, 300)}`);
    }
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

  if (env.EMAIL_PROVIDER === 'resend' && env.RESEND_API_KEY && env.EMAIL_FROM) {
    return new ResendEmailProvider(env.RESEND_API_KEY, env.EMAIL_FROM);
  }

  return new NoopEmailProvider(logger);
};
