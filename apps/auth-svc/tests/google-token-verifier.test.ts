import type { Logger } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const verifyIdToken = vi.fn();

vi.mock('google-auth-library', () => ({
  OAuth2Client: vi.fn().mockImplementation(() => ({ verifyIdToken })),
}));

const { GoogleIdTokenVerifier } = await import('../src/modules/auth/google-token-verifier');

const logger = { warn: vi.fn() } as unknown as Logger;
const WEB_CLIENT_ID = 'web-client.apps.googleusercontent.com';

describe('GoogleIdTokenVerifier', () => {
  beforeEach(() => {
    verifyIdToken.mockReset();
  });

  it('validates the token against the configured client IDs', async () => {
    verifyIdToken.mockResolvedValue({
      getPayload: () => ({
        sub: '1234',
        email: 'Ana@Gmail.com',
        email_verified: true,
        name: ' Ana ',
      }),
    });
    const verifier = new GoogleIdTokenVerifier([WEB_CLIENT_ID], logger);

    await expect(verifier.verify('id-token')).resolves.toEqual({
      sub: '1234',
      email: 'ana@gmail.com',
      emailVerified: true,
      name: 'Ana',
    });
    expect(verifyIdToken).toHaveBeenCalledWith({ idToken: 'id-token', audience: [WEB_CLIENT_ID] });
  });

  it('responds 503 when Google sign-in is not configured', async () => {
    const verifier = new GoogleIdTokenVerifier([], logger);

    await expect(verifier.verify('id-token')).rejects.toMatchObject({ status: 503 });
    expect(verifyIdToken).not.toHaveBeenCalled();
  });

  it('responds 401 for tokens Google rejects', async () => {
    verifyIdToken.mockRejectedValue(
      new Error('Wrong recipient, payload audience != requiredAudience'),
    );
    const verifier = new GoogleIdTokenVerifier([WEB_CLIENT_ID], logger);

    await expect(verifier.verify('id-token')).rejects.toMatchObject({ status: 401 });
  });

  it('responds 401 when the token carries no email', async () => {
    verifyIdToken.mockResolvedValue({ getPayload: () => ({ sub: '1234' }) });
    const verifier = new GoogleIdTokenVerifier([WEB_CLIENT_ID], logger);

    await expect(verifier.verify('id-token')).rejects.toMatchObject({ status: 401 });
  });
});
