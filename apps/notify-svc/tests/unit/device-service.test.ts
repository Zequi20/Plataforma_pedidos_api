import { describe, expect, it, vi } from 'vitest';

import { DeviceService } from '../../src/modules/devices/device-service';

describe('DeviceService', () => {
  it('scopes device unregistration to the authenticated user', async () => {
    const deleteMany = vi.fn(async () => ({ count: 0 }));
    const service = new DeviceService({
      deviceToken: { deleteMany },
    } as never);

    await service.unregisterDevice(201, 'another-user-token');

    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        userId: 201,
        fcmToken: 'another-user-token',
      },
    });
  });
});
