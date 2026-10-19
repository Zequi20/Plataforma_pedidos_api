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
const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const HTTP_EMAIL_TIMEOUT_MS = 10000;

// The body names the cause (unverified sender, invalid key, rate limit); keep it short.
const httpEmailError = async (provider: string, response: Response): Promise<Error> => {
  const detail = await response.text().catch(() => '');
  return new Error(`${provider} responded ${response.status}: ${detail.slice(0, 300)}`);
};

/** Splits `"El Ponce <no-reply@example.com>"` into the name and address Brevo expects. */
export const parseEmailAddress = (value: string): { name?: string; email: string } => {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  if (!match) {
    return { email: value.trim() };
  }

  const name = match[1].trim();
  return name ? { name, email: match[2].trim() } : { email: match[2].trim() };
};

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
      signal: AbortSignal.timeout(HTTP_EMAIL_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw await httpEmailError('Resend', response);
    }
  }
}

/**
 * Sends through Brevo's HTTPS API. Brevo accepts a single verified sender address without a
 * domain; until a domain is authenticated it rewrites the sender to an @brevosend.com address.
 */
export class BrevoEmailProvider implements EmailProvider {
  private readonly sender: { name?: string; email: string };

  constructor(
    private readonly apiKey: string,
    from: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.sender = parseEmailAddress(from);
  }

  async send(message: EmailMessage): Promise<void> {
    const response = await this.fetchFn(BREVO_API_URL, {
      method: 'POST',
      headers: {
        'api-key': this.apiKey,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sender: this.sender,
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        htmlContent: message.html,
      }),
      signal: AbortSignal.timeout(HTTP_EMAIL_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw await httpEmailError('Brevo', response);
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

  if (env.EMAIL_PROVIDER === 'brevo' && env.BREVO_API_KEY && env.EMAIL_FROM) {
    return new BrevoEmailProvider(env.BREVO_API_KEY, env.EMAIL_FROM);
  }

  return new NoopEmailProvider(logger);
};
