import admin from 'firebase-admin';

import type { DeviceToken } from '@prisma/client';

import { env } from '../../env';

let firebaseApp: admin.app.App | undefined;

const getFirebaseApp = (): admin.app.App => {
  if (!firebaseApp) {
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

export class PushProvider {
  private readonly messaging = getFirebaseApp().messaging();

  async sendToDevices(tokens: DeviceToken[], payload: PushPayload): Promise<PushResult> {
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
