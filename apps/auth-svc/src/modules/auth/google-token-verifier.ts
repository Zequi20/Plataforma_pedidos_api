import { OAuth2Client } from 'google-auth-library';
import type { Logger } from 'pino';

import { HttpError } from '@apipedidos/shared';

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

export interface GoogleTokenVerifier {
  verify(idToken: string): Promise<GoogleIdentity>;
}

/**
 * Verifies Google ID tokens (signature, expiry, issuer and audience) against the
 * configured OAuth client IDs. On Android the token audience is the Web client ID passed to
 * the SDK as `serverClientId`; iOS tokens carry the iOS client ID, so list both if needed.
 */
export class GoogleIdTokenVerifier implements GoogleTokenVerifier {
  private readonly client = new OAuth2Client();

  constructor(
    private readonly audiences: string[],
    private readonly logger: Logger,
  ) {}

  async verify(idToken: string): Promise<GoogleIdentity> {
    if (this.audiences.length === 0) {
      throw new HttpError(503, {
        title: 'Google sign-in unavailable',
        detail: 'Google sign-in is not configured on this server',
      });
    }

    let payload;
    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience: this.audiences });
      payload = ticket.getPayload();
    } catch (error) {
      this.logger.warn({ error }, 'Rejected Google ID token');
      throw new HttpError(401, {
        title: 'Invalid Google token',
        detail: 'The provided Google ID token is invalid or expired',
      });
    }

    if (!payload?.sub || !payload.email) {
      throw new HttpError(401, {
        title: 'Invalid Google token',
        detail: 'The Google ID token does not include an email identity',
      });
    }

    return {
      sub: payload.sub,
      email: payload.email.toLowerCase(),
      emailVerified: payload.email_verified === true,
      name: payload.name?.trim() || undefined,
    };
  }
}
