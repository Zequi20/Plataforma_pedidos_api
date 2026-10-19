import { describe, expect, it, vi } from 'vitest';

import {
  BrevoEmailProvider,
  ResendEmailProvider,
  parseEmailAddress,
} from '../../src/modules/notifications/email-provider';

const message = {
  to: 'cliente@example.com',
  subject: 'Tu código',
  text: 'Código 123456',
  html: '<p>Código 123456</p>',
};

describe('ResendEmailProvider', () => {
  it('posts the message to the Resend API with the API key', async () => {
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ id: 'email-id' }), { status: 200 }),
    );
    const provider = new ResendEmailProvider(
      're_test_key',
      'El Ponce <no-reply@example.com>',
      fetchFn,
    );

    await provider.send(message);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ authorization: 'Bearer re_test_key' });
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'El Ponce <no-reply@example.com>',
      to: ['cliente@example.com'],
      subject: 'Tu código',
      text: 'Código 123456',
      html: '<p>Código 123456</p>',
    });
  });

  it('throws on a non-2xx response so the stream consumer retries the event', async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ name: 'validation_error', message: 'domain is not verified' }),
          {
            status: 403,
          },
        ),
    );
    const provider = new ResendEmailProvider('re_test_key', 'no-reply@example.com', fetchFn);

    await expect(provider.send(message)).rejects.toThrow(
      /Resend responded 403: .*domain is not verified/,
    );
  });
});

describe('BrevoEmailProvider', () => {
  it('posts the message to the Brevo API with the sender split into name and email', async () => {
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ messageId: 'id' }), { status: 201 }),
    );
    const provider = new BrevoEmailProvider(
      'xkeysib-test',
      'El Ponce <elponce@gmail.com>',
      fetchFn,
    );

    await provider.send(message);

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.headers).toMatchObject({ 'api-key': 'xkeysib-test' });
    expect(JSON.parse(init.body as string)).toEqual({
      sender: { name: 'El Ponce', email: 'elponce@gmail.com' },
      to: [{ email: 'cliente@example.com' }],
      subject: 'Tu código',
      textContent: 'Código 123456',
      htmlContent: '<p>Código 123456</p>',
    });
  });

  it('throws on a non-2xx response so the stream consumer retries the event', async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: 'unauthorized', message: 'Key not found' }), {
          status: 401,
        }),
    );
    const provider = new BrevoEmailProvider('bad-key', 'elponce@gmail.com', fetchFn);

    await expect(provider.send(message)).rejects.toThrow(/Brevo responded 401: .*Key not found/);
  });
});

describe('parseEmailAddress', () => {
  it('accepts a bare address, a named address and a quoted name', () => {
    expect(parseEmailAddress('elponce@gmail.com')).toEqual({ email: 'elponce@gmail.com' });
    expect(parseEmailAddress('El Ponce <elponce@gmail.com>')).toEqual({
      name: 'El Ponce',
      email: 'elponce@gmail.com',
    });
    expect(parseEmailAddress('"El Ponce" <elponce@gmail.com>')).toEqual({
      name: 'El Ponce',
      email: 'elponce@gmail.com',
    });
    expect(parseEmailAddress('<elponce@gmail.com>')).toEqual({ email: 'elponce@gmail.com' });
  });
});
