import { describe, expect, it } from 'vitest';

import { buildOpenApiSpecification } from '../../src/swagger';

const collectRefs = (value: unknown, refs: string[] = []): string[] => {
  if (Array.isArray(value)) {
    value.forEach(item => collectRefs(item, refs));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key === '$ref' && typeof child === 'string') refs.push(child);
      else collectRefs(child, refs);
    }
  }
  return refs;
};

describe('orders OpenAPI contract (H04–H13)', () => {
  const spec = buildOpenApiSpecification() as {
    paths: Record<string, Record<string, unknown>>;
    components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
  };

  it('documents the new endpoints', () => {
    expect(spec.paths['/orders/quote']?.post).toBeDefined();
    expect(spec.paths['/orders/{orderId}/payment']?.patch).toBeDefined();
    expect(spec.paths['/orders/courier/daily-summary']?.get).toBeDefined();
  });

  it('documents the fields the apps consume', () => {
    const { schemas } = spec.components;
    expect(Object.keys(schemas.Order?.properties ?? {})).toEqual(
      expect.arrayContaining(['paymentStatus', 'changeDue', 'contactPhone', 'addressReference']),
    );
    expect(Object.keys(schemas.OrderLine?.properties ?? {})).toEqual(
      expect.arrayContaining([
        'lineId',
        'lineTotal',
        'type',
        'fulfillmentMode',
        'serviceAttributes',
      ]),
    );
    expect(Object.keys(schemas.OrdersListResponse?.properties ?? {})).toEqual(
      expect.arrayContaining(['nextCursor', 'hasMore', 'summary']),
    );
    expect(Object.keys(schemas.CreateOrderRequest?.properties ?? {})).toContain('acceptedAmounts');
  });

  it('resolves every schema reference', () => {
    const missing = collectRefs(spec)
      .filter(ref => ref.startsWith('#/components/schemas/'))
      .map(ref => ref.replace('#/components/schemas/', ''))
      .filter(name => !spec.components.schemas[name]);
    expect(missing).toEqual([]);
  });
});
