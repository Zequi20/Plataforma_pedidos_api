import { OrderFulfillmentType, OrderStatus, PaymentMethod, type Prisma } from '#prisma/client';
import { HttpError } from '@apipedidos/shared';

/**
 * Payment state derived from the stored method, declared cash and total, so it also works for
 * orders created before it existed. It never means money was received: TRANSFER is only the
 * method the customer chose, and there is no bank reconciliation.
 *
 * - NOT_SPECIFIED: no payment method stored.
 * - TRANSFER_SELECTED: the customer chose a transfer; nothing confirms it was paid.
 * - CASH_AMOUNT_NOT_DECLARED: cash without an amount; change cannot be calculated.
 * - CASH_AWAITING_TOTAL: cash declared but the total is not known yet (custom price pending).
 * - CASH_COVERED: the declared cash covers the current total.
 * - CASH_AMOUNT_PENDING: the total grew above the declared cash; the customer must update it
 *   before the order is picked up (or handed over, for pickup orders).
 */
export type OrderPaymentStatus =
  | 'NOT_SPECIFIED'
  | 'TRANSFER_SELECTED'
  | 'CASH_AMOUNT_NOT_DECLARED'
  | 'CASH_AWAITING_TOTAL'
  | 'CASH_COVERED'
  | 'CASH_AMOUNT_PENDING';

export interface PaymentFields {
  paymentMethod: PaymentMethod | null;
  cashAmount: Prisma.Decimal | null;
  total: Prisma.Decimal | null;
}

export const derivePaymentStatus = (order: PaymentFields): OrderPaymentStatus => {
  if (order.paymentMethod === PaymentMethod.TRANSFER) return 'TRANSFER_SELECTED';
  if (order.paymentMethod !== PaymentMethod.CASH) return 'NOT_SPECIFIED';
  if (!order.cashAmount) return 'CASH_AMOUNT_NOT_DECLARED';
  if (!order.total) return 'CASH_AWAITING_TOTAL';
  return order.cashAmount.greaterThanOrEqualTo(order.total)
    ? 'CASH_COVERED'
    : 'CASH_AMOUNT_PENDING';
};

/** Change is only known once the total is final and covered by the declared cash. */
export const changeDue = (order: PaymentFields): Prisma.Decimal | null =>
  derivePaymentStatus(order) === 'CASH_COVERED' && order.cashAmount && order.total
    ? order.cashAmount.sub(order.total)
    : null;

export const paymentEventFields = (
  order: PaymentFields,
): {
  paymentMethod: PaymentMethod | null;
  cashAmount: string | null;
  changeDue: string | null;
  paymentStatus: OrderPaymentStatus;
} => ({
  paymentMethod: order.paymentMethod,
  cashAmount: order.cashAmount?.toString() ?? null,
  changeDue: changeDue(order)?.toString() ?? null,
  paymentStatus: derivePaymentStatus(order),
});

/** Statuses that hand the goods over; they need the payment to be settled first. */
export const assertPaymentAllowsTransition = (
  order: PaymentFields & { fulfillmentType: OrderFulfillmentType },
  toStatus: OrderStatus,
): void => {
  const handsOver =
    toStatus === OrderStatus.PICKED_UP ||
    (toStatus === OrderStatus.DELIVERED && order.fulfillmentType === OrderFulfillmentType.PICKUP);
  if (!handsOver || derivePaymentStatus(order) !== 'CASH_AMOUNT_PENDING') return;

  throw new HttpError(409, {
    type: 'urn:y4pido:problem:payment-update-required',
    title: 'Payment update required',
    detail:
      'El efectivo declarado no cubre el total actual. El cliente debe actualizar el pago antes de continuar.',
    extensions: {
      code: 'PAYMENT_UPDATE_REQUIRED',
      paymentStatus: 'CASH_AMOUNT_PENDING',
      total: order.total?.toString() ?? null,
      cashAmount: order.cashAmount?.toString() ?? null,
    },
  });
};

// 400 keeps the shape creation already returned before this module existed.
export const cashAmountTooLowError = (total: Prisma.Decimal): HttpError =>
  new HttpError(400, {
    type: 'urn:y4pido:problem:cash-amount-too-low',
    title: 'Cash amount too low',
    detail: `The cash amount must cover the order total of ${total.toString()}`,
    extensions: { code: 'CASH_AMOUNT_TOO_LOW', total: total.toString() },
  });
