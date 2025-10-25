import type { Express } from 'express';
import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';
import { z } from 'zod';

import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import { OrderService } from '../modules/orders/order-service';
import { authenticate } from '../middleware/authenticate';
import { ensurePermission } from '../middleware/ensure-permission';

interface OrdersDependencies {
  logger: Logger;
  prisma: PrismaClient;
}

const createOrderSchema = z.object({
  merchantId: z.string().min(1),
  customerId: z.string().min(1),
  currency: z.string().min(3).max(3).optional(),
  notes: z.string().max(500).optional(),
  items: z
    .array(
      z.object({
        sku: z.string().optional(),
        name: z.string().min(1),
        quantity: z.number().int().positive(),
        price: z.number().positive()
      })
    )
    .min(1)
});

const assignCourierSchema = z.object({
  courierId: z.string().min(1)
});

const updateStatusSchema = z.object({
  status: z.enum(['PENDING', 'ACCEPTED', 'ASSIGNED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED']),
  expectedVersion: z.number().int().nonnegative()
});

const serializeOrder = (order: Awaited<ReturnType<OrderService['getOrderById']>>) => {
  if (!order) {
    return null;
  }

  return {
    id: order.id,
    merchantId: order.merchantId,
    customerId: order.customerId,
    status: order.status,
    version: order.version,
    totalAmount: order.totalAmount.toString(),
    currency: order.currency,
    notes: order.notes,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    items: order.items.map(item => ({
      id: item.id,
      sku: item.sku,
      name: item.name,
      quantity: item.quantity,
      price: item.price.toString()
    })),
    assignments: order.assignments.map(assignment => ({
      id: assignment.id,
      courierId: assignment.courierId,
      assignedAt: assignment.assignedAt
    })),
    history: order.statusHistory
      .map(history => ({
        id: history.id,
        status: history.status,
        changedBy: history.changedBy,
        changedAt: history.changedAt
      }))
      .sort((a, b) => a.changedAt.getTime() - b.changedAt.getTime())
  };
};

export const registerOrderRoutes = (app: Express, deps: OrdersDependencies) => {
  const router = Router();
  const orderService = new OrderService(deps.prisma, deps.logger);

  router.post(
    '/orders',
    authenticate,
    ensurePermission('orders:create'),
    async (req, res) => {
      const body = createOrderSchema.parse(req.body);
      const actor = req.user as AuthenticatedUser | undefined;
      if (!actor) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'User session missing'
        });
      }

      const order = await orderService.createOrder({
        ...body,
        createdBy: actor.id
      });

      res.status(201).json(serializeOrder(await orderService.getOrderById(order.id)));
    }
  );

  router.patch(
    '/orders/:orderId/assign',
    authenticate,
    ensurePermission('orders:assign'),
    async (req, res) => {
      const { orderId } = req.params;
      const body = assignCourierSchema.parse(req.body);
      const actor = req.user as AuthenticatedUser | undefined;
      if (!actor) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'User session missing'
        });
      }

      await orderService.assignCourier({
        orderId,
        courierId: body.courierId,
        assignedBy: actor.id
      });

      const updated = await orderService.getOrderById(orderId);
      res.status(200).json(serializeOrder(updated));
    }
  );

  router.patch(
    '/orders/:orderId/status',
    authenticate,
    ensurePermission('orders:update-status'),
    async (req, res) => {
      const { orderId } = req.params;
      const body = updateStatusSchema.parse(req.body);
      const actor = req.user as AuthenticatedUser | undefined;
      if (!actor) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'User session missing'
        });
      }

      await orderService.updateStatus({
        orderId,
        status: body.status,
        expectedVersion: body.expectedVersion,
        changedBy: actor.id
      });

      const updated = await orderService.getOrderById(orderId);
      res.status(200).json(serializeOrder(updated));
    }
  );

  router.get(
    '/orders/:orderId',
    authenticate,
    ensurePermission('orders:read'),
    async (req, res) => {
      const { orderId } = req.params;
      const order = await orderService.getOrderById(orderId);
      if (!order) {
        throw new HttpError(404, {
          title: 'Order not found',
          detail: 'Order does not exist'
        });
      }

      res.status(200).json(serializeOrder(order));
    }
  );

  app.use('/api/v1', router);
};
