import admin from 'firebase-admin';
import type { Logger } from 'pino';

import { env } from '../../env';

let firebaseApp: admin.app.App | undefined;

const getFirebaseApp = (): admin.app.App => {
  if (!firebaseApp) {
    if (!env.FCM_PROJECT_ID || !env.FCM_CLIENT_EMAIL || !env.FCM_PRIVATE_KEY) {
      throw new Error('FCM credentials are required when PUSH_PROVIDER=firebase');
    }

    firebaseApp = admin.initializeApp({
      credential: admin.credential.cert({
        projectId: env.FCM_PROJECT_ID,
        clientEmail: env.FCM_CLIENT_EMAIL,
        privateKey: env.FCM_PRIVATE_KEY.replace(/\\n/g, '\n')
      })
    });
  }

  return firebaseApp;
};

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

export interface PushResult {
  successCount: number;
  failureCount: number;
  failedTokens: string[];
  rawResponse: unknown;
}

export interface PushTarget {
  fcmToken: string;
}

export interface PushProvider {
  sendToDevices(tokens: PushTarget[], payload: PushPayload): Promise<PushResult>;
}

class FirebasePushProvider implements PushProvider {
  private readonly messaging = getFirebaseApp().messaging();

  async sendToDevices(tokens: PushTarget[], payload: PushPayload): Promise<PushResult> {
    if (tokens.length === 0) {
      return {
        successCount: 0,
        failureCount: 0,
        failedTokens: [],
        rawResponse: null
      } satisfies PushResult;
    }

    const multicast: admin.messaging.MulticastMessage = {
      tokens: tokens.map(token => token.fcmToken),
      notification: {
        title: payload.title,
        body: payload.body
      },
      data: payload.data,
      android: {
        priority: 'high'
      },
      apns: {
        payload: {
          aps: {
            sound: 'default'
          }
        }
      }
    };

    const response = await this.messaging.sendEachForMulticast(multicast);
    const failedTokens: string[] = [];

    response.responses.forEach((result, index) => {
      if (!result.success) {
        const token = multicast.tokens[index];
        if (token) {
          failedTokens.push(token);
        }
      }
    });

    return {
      successCount: response.successCount,
      failureCount: response.failureCount,
      failedTokens,
      rawResponse: response
    } satisfies PushResult;
  }
}

class NoopPushProvider implements PushProvider {
  constructor(private readonly logger: Logger) {}

  sendToDevices(tokens: PushTarget[], payload: PushPayload): Promise<PushResult> {
    if (tokens.length === 0) {
      return Promise.resolve({
        successCount: 0,
        failureCount: 0,
        failedTokens: [],
        rawResponse: null
      } satisfies PushResult);
    }

    this.logger.info(
      { tokenCount: tokens.length, title: payload.title },
      'Push provider noop active, skipping Firebase delivery'
    );

    return Promise.resolve({
      successCount: tokens.length,
      failureCount: 0,
      failedTokens: [],
      rawResponse: { mode: 'noop' }
    } satisfies PushResult);
  }
}

export const createPushProvider = (logger: Logger): PushProvider => {
  if (env.PUSH_PROVIDER === 'firebase') {
    logger.info('Push provider configured as firebase');
    return new FirebasePushProvider();
  }

  logger.info('Push provider configured as noop');
  return new NoopPushProvider(logger);
};
