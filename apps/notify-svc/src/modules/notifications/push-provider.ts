import admin from 'firebase-admin';
import type { Logger } from 'pino';

import { env } from '../../env';

let firebaseApp: admin.app.App | undefined;

export const FCM_MULTICAST_BATCH_SIZE = 500;

const PERMANENT_TOKEN_ERROR_CODES = new Set([
  'messaging/invalid-registration-token',
  'messaging/registration-token-not-registered',
]);

const getFirebaseApp = (): admin.app.App => {
  if (!firebaseApp) {
    if (!env.FCM_PROJECT_ID || !env.FCM_CLIENT_EMAIL || !env.FCM_PRIVATE_KEY) {
      throw new Error('FCM credentials are required when PUSH_PROVIDER=firebase');
    }

    firebaseApp = admin.initializeApp({
      credential: admin.credential.cert({
        projectId: env.FCM_PROJECT_ID,
        clientEmail: env.FCM_CLIENT_EMAIL,
        privateKey: env.FCM_PRIVATE_KEY.replace(/\\n/g, '\n'),
      }),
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
  permanentFailures: PushFailure[];
  transientFailures: PushFailure[];
  rawResponse: unknown;
}

export interface PushFailure {
  fcmToken: string;
  errorCode?: string;
  errorMessage: string;
}

export interface PushTarget {
  fcmToken: string;
}

export interface PushProvider {
  sendToDevices(tokens: PushTarget[], payload: PushPayload): Promise<PushResult>;
}

export interface MessagingClient {
  sendEachForMulticast(
    message: admin.messaging.MulticastMessage,
  ): Promise<admin.messaging.BatchResponse>;
}

export class FirebasePushProvider implements PushProvider {
  constructor(private readonly messaging: MessagingClient = getFirebaseApp().messaging()) {}

  async sendToDevices(tokens: PushTarget[], payload: PushPayload): Promise<PushResult> {
    if (tokens.length === 0) {
      return {
        successCount: 0,
        failureCount: 0,
        permanentFailures: [],
        transientFailures: [],
        rawResponse: null,
      } satisfies PushResult;
    }

    const permanentFailures: PushFailure[] = [];
    const transientFailures: PushFailure[] = [];
    const responses: admin.messaging.BatchResponse[] = [];
    let successCount = 0;
    let failureCount = 0;

    for (let offset = 0; offset < tokens.length; offset += FCM_MULTICAST_BATCH_SIZE) {
      const batch = tokens.slice(offset, offset + FCM_MULTICAST_BATCH_SIZE);
      const multicast: admin.messaging.MulticastMessage = {
        tokens: batch.map(token => token.fcmToken),
        notification: {
          title: payload.title,
          body: payload.body,
        },
        data: payload.data,
        android: {
          priority: 'high',
        },
        apns: {
          payload: {
            aps: {
              sound: 'default',
            },
          },
        },
      };

      const response = await this.messaging.sendEachForMulticast(multicast);
      responses.push(response);
      successCount += response.successCount;
      failureCount += response.failureCount;

      response.responses.forEach((result, index) => {
        if (result.success) {
          return;
        }

        const fcmToken = multicast.tokens[index];
        if (!fcmToken) {
          return;
        }

        const failure: PushFailure = {
          fcmToken,
          errorCode: result.error?.code,
          errorMessage: result.error?.message ?? 'Unknown Firebase delivery error',
        };

        if (failure.errorCode && PERMANENT_TOKEN_ERROR_CODES.has(failure.errorCode)) {
          permanentFailures.push(failure);
        } else {
          transientFailures.push(failure);
        }
      });
    }

    return {
      successCount,
      failureCount,
      permanentFailures,
      transientFailures,
      rawResponse: responses,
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
        permanentFailures: [],
        transientFailures: [],
        rawResponse: null,
      } satisfies PushResult);
    }

    this.logger.info(
      { tokenCount: tokens.length, title: payload.title },
      'Push provider noop active, skipping Firebase delivery',
    );

    return Promise.resolve({
      successCount: tokens.length,
      failureCount: 0,
      permanentFailures: [],
      transientFailures: [],
      rawResponse: { mode: 'noop' },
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
