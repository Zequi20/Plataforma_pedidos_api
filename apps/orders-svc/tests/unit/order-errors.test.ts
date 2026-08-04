import { describe, expect, it } from 'vitest';

import { unavailableCatalogItemsError } from '../../src/modules/orders/order-errors';

describe('order availability errors', () => {
  it('returns product names and actionable customer guidance', () => {
    const problem = unavailableCatalogItemsError([
      {
        productId: 1001,
        name: 'Pizza Margarita',
        availabilityStatus: 'OUT_OF_STOCK',
      },
      {
        productId: 1002,
        name: 'Agua 600ml',
        availabilityStatus: 'INACTIVE',
      },
    ]).toProblem();

    expect(problem.title).toBe('Productos no disponibles');
    expect(problem.detail).toContain('Pizza Margarita');
    expect(problem.detail).toContain('Sin stock');
    expect(problem.detail).toContain('Agua 600ml');
    expect(problem.detail).toContain('Inactivo');
    expect(problem.detail).toContain('Actualiza el carrito');
    expect(problem.detail).not.toContain('Catalog items not available');
    expect(problem).toMatchObject({
      code: 'CART_PRODUCTS_UNAVAILABLE',
      unavailableProducts: [
        { productId: 1001, availabilityStatus: 'OUT_OF_STOCK' },
        { productId: 1002, availabilityStatus: 'INACTIVE' },
      ],
    });
  });
});
