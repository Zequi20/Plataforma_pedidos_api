import {
  COLLECTION_METHOD_VALUES,
  DELIVERY_FAILURE_REASON_VALUES,
  DELIVERY_ROUTE_STATUS_VALUES,
  SHIPMENT_COLLECTION_STATUS_VALUES,
  SHIPMENT_STATUS_VALUES,
} from '@apipedidos/shared';

/** OpenAPI fragment for /logistics. Enabled only when LOGISTICS_ENABLED=true. */

const ref = (name: string): Record<string, string> => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown): Record<string, unknown> => ({
  content: { 'application/json': { schema } },
});
const integer = { type: 'integer', format: 'int32' };

/** Numbered pages with a total (portal tables); without `page` the list pages by cursor. */
const pageParams = [
  { name: 'page', in: 'query', description: 'Page number, from 1', schema: { type: 'integer', minimum: 1 } },
  { name: 'pageSize', in: 'query', description: 'Rows per page (max 100)', schema: { type: 'integer', minimum: 1, maximum: 100 } },
] as const;
const money = { type: 'string', description: 'Whole guaraníes as a decimal string', example: '180000' };
const nullableString = { type: 'string', nullable: true };
const dateTime = { type: 'string', format: 'date-time' };
const civilDate = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-10-29' };
const cell = { oneOf: [{ type: 'string' }, { type: 'number' }], nullable: true };
const pathId = (name: string): Record<string, unknown> => ({
  name,
  in: 'path',
  required: true,
  schema: integer,
});
const idempotencyHeader = {
  name: 'Idempotency-Key',
  in: 'header',
  required: false,
  schema: { type: 'string', maxLength: 256 },
};
const TAGS = ['Logistics'];

const operation = (
  summary: string,
  options: {
    params?: Record<string, unknown>[];
    body?: string;
    responses: Record<string, unknown>;
    mutation?: boolean;
  },
): Record<string, unknown> => ({
  summary,
  tags: TAGS,
  security: [{ bearerAuth: [] }],
  parameters: [...(options.params ?? []), ...(options.mutation ? [idempotencyHeader] : [])],
  ...(options.body ? { requestBody: { required: true, ...json(ref(options.body)) } } : {}),
  responses: options.responses,
});

export const logisticsOpenApiSchemas: Record<string, unknown> = {
  LogisticsRowIssue: {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        example: 'TRACKING_RETRY',
        description:
          'Errors: TRACKING_DUPLICATED_IN_FILE, TRACKING_ALREADY_DELIVERED, TRACKING_IN_OPEN_ROUTE, among others. ' +
          'Warnings: TRACKING_RETRY (the guide failed on an earlier sheet and comes back; details carry retryNumber), among others.',
      },
      field: { type: 'string' },
      message: { type: 'string' },
      details: { type: 'object', additionalProperties: true },
    },
    required: ['code', 'message'],
  },
  ShipmentImportRowInput: {
    type: 'object',
    description: 'One sheet row as read from the file; the API normalizes and validates it.',
    properties: {
      rowNumber: { ...integer, minimum: 1 },
      trackingNumber: cell,
      sourceOrder: cell,
      remito: cell,
      senderName: cell,
      serviceName: cell,
      recipientName: cell,
      recipientPhone: cell,
      address: cell,
      locality: cell,
      packages: cell,
      weight: cell,
      amountToCollect: cell,
      latitude: cell,
      longitude: cell,
      notes: cell,
    },
    required: ['rowNumber'],
  },
  DeclaredTotals: {
    type: 'object',
    properties: {
      amount: { ...integer, nullable: true },
      shipments: { ...integer, nullable: true },
      packages: { ...integer, nullable: true },
      stops: { ...integer, nullable: true },
    },
  },
  CreateShipmentImportRequest: {
    type: 'object',
    properties: {
      carrierId: integer,
      sheetNumber: { type: 'string', maxLength: 60, example: '16523' },
      sheetDate: { ...civilDate, nullable: true },
      sourceFormat: { type: 'string', enum: ['XLSX', 'XLS', 'CSV', 'PDF', 'JSON'] },
      fileSha256: { type: 'string', pattern: '^[a-fA-F0-9]{64}$', nullable: true },
      declaredTotals: { ...ref('DeclaredTotals'), nullable: true },
      rows: { type: 'array', minItems: 1, maxItems: 800, items: ref('ShipmentImportRowInput') },
    },
    required: ['carrierId', 'sheetNumber', 'sourceFormat', 'rows'],
  },
  ShipmentTotals: {
    type: 'object',
    properties: { shipments: integer, packages: integer, amount: integer, stops: integer },
  },
  ShipmentImport: {
    type: 'object',
    properties: {
      id: integer,
      carrier: { type: 'object', additionalProperties: true },
      sheetNumber: { type: 'string' },
      sheetDate: nullableString,
      sourceFormat: { type: 'string' },
      status: { type: 'string', enum: ['DRAFT', 'CONFIRMED', 'DISCARDED'] },
      version: integer,
      routeId: { ...integer, nullable: true, description: 'First route of the sheet' },
      routeIds: { type: 'array', items: integer, description: 'Every route created from the sheet' },
      stops: { type: 'array', items: ref('DraftStop') },
      summary: { type: 'object', additionalProperties: integer },
      totals: {
        type: 'object',
        properties: {
          declared: { ...ref('DeclaredTotals'), nullable: true },
          parsed: ref('ShipmentTotals'),
          included: ref('ShipmentTotals'),
          mismatches: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      importWarnings: { type: 'array', items: ref('LogisticsRowIssue') },
      canConfirm: { type: 'boolean' },
      rows: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            rowNumber: integer,
            sourceOrder: nullableString,
            raw: { type: 'object', additionalProperties: true },
            normalized: { type: 'object', additionalProperties: true, nullable: true },
            errors: { type: 'array', items: ref('LogisticsRowIssue') },
            warnings: { type: 'array', items: ref('LogisticsRowIssue') },
            excluded: { type: 'boolean' },
          },
        },
      },
    },
  },
  ConfirmShipmentImportRequest: {
    type: 'object',
    description:
      'Send `courierId` (the whole sheet to one courier) or `assignments` (the sheet split among couriers: ' +
      'one route each). Every stop of the draft (`stops[].key`) must go to exactly one courier.',
    properties: {
      courierId: integer,
      assignments: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            courierId: integer,
            stopKeys: { type: 'array', minItems: 1, items: { type: 'string' } },
          },
          required: ['courierId', 'stopKeys'],
        },
      },
      businessDate: { ...civilDate, description: 'Defaults to the sheet date, else today' },
      acceptTotalsMismatch: { type: 'boolean', default: false },
      expectedVersion: integer,
    },
  },
  DraftStop: {
    type: 'object',
    description: 'Rows sharing an address; the unit a sheet is split by.',
    properties: {
      key: { type: 'string' },
      sequence: integer,
      addressText: nullableString,
      locality: nullableString,
      hasCoordinates: { type: 'boolean' },
      rowNumbers: { type: 'array', items: integer },
      shipments: integer,
      packages: integer,
      amountToCollect: { type: 'number' },
    },
  },
  DeliveryAttempt: {
    type: 'object',
    properties: {
      id: integer,
      result: { type: 'string', enum: ['DELIVERED', 'FAILED'] },
      reason: { type: 'string', enum: [...DELIVERY_FAILURE_REASON_VALUES], nullable: true },
      note: nullableString,
      courierId: integer,
      actorUserId: integer,
      actorRole: { type: 'string' },
      occurredAt: dateTime,
      recordedAt: dateTime,
      clientOperationId: { type: 'string' },
    },
  },
  ShipmentCollection: {
    type: 'object',
    properties: {
      id: integer,
      shipmentId: integer,
      attemptId: { ...integer, nullable: true },
      method: { type: 'string', enum: [...COLLECTION_METHOD_VALUES] },
      amount: money,
      currency: { type: 'string' },
      status: { type: 'string', enum: ['RECORDED', 'VOIDED'] },
      note: nullableString,
      occurredAt: dateTime,
      recordedAt: dateTime,
      voidedAt: { ...dateTime, nullable: true },
      voidReason: nullableString,
    },
  },
  Shipment: {
    type: 'object',
    properties: {
      id: integer,
      routeId: { ...integer, nullable: true },
      stopId: { ...integer, nullable: true },
      trackingNumber: { type: 'string' },
      retryNumber: { ...integer, description: 'Which try of this guide it is: 1 the first time, 2 when it comes back after failing, and so on.' },
      sourceOrder: nullableString,
      senderName: nullableString,
      remito: nullableString,
      recipientName: nullableString,
      recipientPhone: nullableString,
      addressText: nullableString,
      locality: nullableString,
      plusCode: nullableString,
      latitude: { type: 'number', nullable: true },
      longitude: { type: 'number', nullable: true },
      locationSource: { type: 'string', enum: ['COORDINATES', 'PLUS_CODE', 'ADDRESS_TEXT'] },
      packages: integer,
      weightRaw: nullableString,
      amountToCollect: money,
      collectedAmount: money,
      currency: { type: 'string' },
      status: { type: 'string', enum: [...SHIPMENT_STATUS_VALUES] },
      collectionStatus: { type: 'string', enum: [...SHIPMENT_COLLECTION_STATUS_VALUES] },
      canAttempt: { type: 'boolean' },
      deliveredAt: { ...dateTime, nullable: true },
      piiErased: { type: 'boolean' },
      lastAttempt: { ...ref('DeliveryAttempt'), nullable: true },
      attempts: { type: 'array', items: ref('DeliveryAttempt') },
      collections: { type: 'array', items: ref('ShipmentCollection') },
    },
  },
  DeliveryRouteSummary: {
    type: 'object',
    properties: {
      shipments: integer,
      packages: integer,
      stops: integer,
      pending: integer,
      byStatus: { type: 'object', additionalProperties: integer },
      expectedAmount: money,
      deliveredExpectedAmount: money,
      collectedAmount: money,
    },
  },
  DeliveryRoute: {
    type: 'object',
    properties: {
      id: integer,
      status: { type: 'string', enum: [...DELIVERY_ROUTE_STATUS_VALUES] },
      version: integer,
      businessDate: civilDate,
      courierId: integer,
      carrier: { type: 'object', additionalProperties: true },
      import: { type: 'object', additionalProperties: true },
      receivedAt: { ...dateTime, nullable: true },
      closedAt: { ...dateTime, nullable: true },
      hasSettlement: { type: 'boolean' },
      summary: ref('DeliveryRouteSummary'),
      stops: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: integer,
            sequence: integer,
            addressText: nullableString,
            locality: nullableString,
            latitude: { type: 'number', nullable: true },
            longitude: { type: 'number', nullable: true },
            plusCode: nullableString,
            pending: { type: 'boolean' },
            amountToCollect: money,
            shipments: { type: 'array', items: ref('Shipment') },
          },
        },
      },
    },
  },
  ReassignRouteRequest: {
    type: 'object',
    properties: { courierId: integer, expectedVersion: integer },
    required: ['courierId'],
  },
  ReceiveRouteRequest: {
    type: 'object',
    properties: {
      missingShipmentIds: { type: 'array', items: integer, default: [] },
      expectedVersion: integer,
    },
  },
  ShipmentCollectionInput: {
    type: 'object',
    properties: {
      amount: { ...integer, minimum: 1 },
      method: { type: 'string', enum: [...COLLECTION_METHOD_VALUES], default: 'CASH' },
      note: { type: 'string', maxLength: 300, nullable: true },
    },
    required: ['amount'],
  },
  RecordDeliveryAttemptRequest: {
    type: 'object',
    properties: {
      clientOperationId: {
        type: 'string',
        minLength: 8,
        maxLength: 48,
        description: 'Generated on the device before the first send; retries reuse it',
      },
      result: { type: 'string', enum: ['DELIVERED', 'FAILED'] },
      reason: { type: 'string', enum: [...DELIVERY_FAILURE_REASON_VALUES], nullable: true },
      note: { type: 'string', maxLength: 300, nullable: true },
      occurredAt: dateTime,
      latitude: { type: 'number', nullable: true },
      longitude: { type: 'number', nullable: true },
      collection: { ...ref('ShipmentCollectionInput'), nullable: true },
    },
    required: ['clientOperationId', 'result', 'occurredAt'],
  },
  RecordCollectionRequest: {
    allOf: [
      ref('ShipmentCollectionInput'),
      {
        type: 'object',
        properties: { clientOperationId: { type: 'string' }, occurredAt: dateTime },
        required: ['clientOperationId', 'occurredAt'],
      },
    ],
  },
  VoidCollectionRequest: {
    type: 'object',
    properties: { reason: { type: 'string', minLength: 3, maxLength: 300 } },
    required: ['reason'],
  },
  ShipmentOperationResponse: {
    type: 'object',
    properties: { data: ref('Shipment'), replayed: { type: 'boolean' } },
  },
  RouteSettlement: {
    type: 'object',
    properties: {
      routeId: integer,
      generatedAt: dateTime,
      generatedBy: integer,
      currency: { type: 'string' },
      expectedAmount: money,
      collectedAmount: money,
      differenceAmount: money,
      snapshot: {
        type: 'object',
        description:
          'Frozen at close: counts, packages, totals by sender, delivered lines, returns and missing. Guide numbers and amounts only.',
        additionalProperties: true,
      },
    },
  },
  LogisticsAuditEntry: {
    type: 'object',
    properties: {
      id: integer,
      entityType: { type: 'string' },
      entityId: integer,
      routeId: { ...integer, nullable: true },
      action: { type: 'string' },
      fromStatus: nullableString,
      toStatus: nullableString,
      actorUserId: integer,
      actorRole: { type: 'string' },
      data: { type: 'object', additionalProperties: true, nullable: true },
      createdAt: dateTime,
    },
  },
};

const conflict = { description: 'Business rule violation; see extensions.code' };

export const logisticsOpenApiPaths: Record<string, unknown> = {
  '/logistics/contract': {
    get: operation('Logistics statuses, failure reasons and labels', {
      responses: { '200': { description: 'Contract', ...json({ type: 'object' }) } },
    }),
  },
  '/logistics/carriers': {
    get: operation('Active carriers (admin)', {
      responses: { '200': { description: 'Carriers', ...json({ type: 'object' }) } },
    }),
  },
  '/logistics/imports': {
    get: operation('List carrier sheet imports (admin)', {
      params: [
        { name: 'status', in: 'query', schema: { type: 'string' } },
        { name: 'search', in: 'query', description: 'Sheet number fragment', schema: { type: 'string', maxLength: 60 } },
        { name: 'limit', in: 'query', schema: integer },
        { name: 'cursor', in: 'query', schema: integer },
        ...pageParams,
      ],
      responses: {
        '200': {
          description: 'Page of imports: `{ data, nextCursor }`, or `{ data, total, page, pageSize }` when `page` is sent',
          ...json({ type: 'object' }),
        },
      },
    }),
    post: operation('Upload a sheet as a reviewed draft (admin)', {
      body: 'CreateShipmentImportRequest',
      mutation: true,
      responses: {
        '201': { description: 'Draft with per-row errors and warnings', ...json(ref('ShipmentImport')) },
        '409': { description: 'IMPORT_SHEET_ALREADY_EXISTS' },
      },
    }),
  },
  '/logistics/imports/{importId}': {
    get: operation('Review an import (admin)', {
      params: [pathId('importId')],
      responses: { '200': { description: 'Import', ...json(ref('ShipmentImport')) } },
    }),
  },
  '/logistics/imports/{importId}/rows/{rowNumber}': {
    patch: operation('Exclude or include a draft row (admin)', {
      params: [pathId('importId'), pathId('rowNumber')],
      mutation: true,
      responses: { '200': { description: 'Import', ...json(ref('ShipmentImport')) }, '409': conflict },
    }),
  },
  '/logistics/imports/{importId}/discard': {
    post: operation('Discard a draft (admin)', {
      params: [pathId('importId')],
      mutation: true,
      responses: { '200': { description: 'Import', ...json(ref('ShipmentImport')) }, '409': conflict },
    }),
  },
  '/logistics/imports/{importId}/confirm': {
    post: operation('Create shipments, routes and stops from a draft, one route per courier (admin)', {
      params: [pathId('importId')],
      body: 'ConfirmShipmentImportRequest',
      mutation: true,
      responses: {
        '201': { description: 'The first route, plus `routeIds` with every route created', ...json(ref('DeliveryRoute')) },
        '409': {
          description:
            'IMPORT_HAS_ERRORS, TOTALS_MISMATCH, TRACKING_ALREADY_IMPORTED (a guide was delivered or put on an open route meanwhile), ' +
            'IMPORT_ALREADY_CONFIRMED, VERSION_CONFLICT, ' +
            'ASSIGNMENT_INVALID (stops unassigned, repeated or unknown, or a courier without stops)',
        },
      },
    }),
  },
  '/logistics/imports/{importId}/settlement': {
    get: operation('Settlement of a whole sheet, adding up every route it was split into (admin)', {
      params: [pathId('importId')],
      responses: {
        '200': {
          description: '`routes` (one per courier, `final` when closed) and the merged `snapshot`; `closed` when every route is',
          ...json({ type: 'object' }),
        },
      },
    }),
  },
  '/logistics/routes': {
    get: operation('List routes (admin: all; courier: own)', {
      params: [
        { name: 'status', in: 'query', schema: { type: 'string', enum: [...DELIVERY_ROUTE_STATUS_VALUES] } },
        { name: 'businessDate', in: 'query', schema: civilDate },
        { name: 'courierId', in: 'query', schema: integer },
        {
          name: 'search',
          in: 'query',
          description: 'Sheet number fragment, or a route number ("31" or "#31")',
          schema: { type: 'string', maxLength: 60 },
        },
        {
          name: 'finished',
          in: 'query',
          description: 'true: in progress with every guide resolved; false: in progress with guides left',
          schema: { type: 'string', enum: ['true', 'false'] },
        },
        {
          name: 'closedSince',
          in: 'query',
          description: 'Only routes closed at or after this instant',
          schema: { type: 'string', format: 'date-time' },
        },
        { name: 'limit', in: 'query', schema: integer },
        { name: 'cursor', in: 'query', schema: integer },
        ...pageParams,
      ],
      responses: {
        '200': {
          description: 'Page of routes: `{ data, nextCursor }`, or `{ data, total, page, pageSize }` when `page` is sent',
          ...json({ type: 'object' }),
        },
      },
    }),
  },
  '/logistics/routes/current': {
    get: operation("The courier's oldest open route with every stop and shipment", {
      responses: {
        '200': {
          description: 'Route or null',
          ...json({
            type: 'object',
            properties: {
              data: { ...ref('DeliveryRoute'), nullable: true },
              openRouteIds: { type: 'array', items: integer },
            },
          }),
        },
      },
    }),
  },
  '/logistics/routes/{routeId}': {
    get: operation('Route detail', {
      params: [pathId('routeId')],
      responses: { '200': { description: 'Route', ...json(ref('DeliveryRoute')) } },
    }),
    patch: operation('Change the courier before the route starts (admin)', {
      params: [pathId('routeId')],
      body: 'ReassignRouteRequest',
      mutation: true,
      responses: { '200': { description: 'Route', ...json(ref('DeliveryRoute')) }, '409': conflict },
    }),
  },
  '/logistics/routes/{routeId}/receipt': {
    post: operation('Confirm the packages received; the rest are missing', {
      params: [pathId('routeId')],
      body: 'ReceiveRouteRequest',
      mutation: true,
      responses: { '200': { description: 'Route', ...json(ref('DeliveryRoute')) }, '409': conflict },
    }),
  },
  '/logistics/routes/{routeId}/close': {
    post: operation('Close the route and freeze the settlement', {
      params: [pathId('routeId')],
      mutation: true,
      responses: {
        '200': { description: 'Settlement', ...json(ref('RouteSettlement')) },
        '409': { description: 'ROUTE_NOT_RECEIVED' },
      },
    }),
  },
  '/logistics/routes/{routeId}/settlement': {
    get: operation('Settlement of a closed route', {
      params: [pathId('routeId')],
      responses: { '200': { description: 'Settlement', ...json(ref('RouteSettlement')) } },
    }),
  },
  '/logistics/routes/{routeId}/settlement/preview': {
    get: operation('Live settlement figures of an open route', {
      params: [pathId('routeId')],
      responses: { '200': { description: 'Snapshot', ...json({ type: 'object' }) } },
    }),
  },
  '/logistics/routes/{routeId}/history': {
    get: operation('Route history', {
      params: [pathId('routeId')],
      responses: {
        '200': {
          description: 'Entries',
          ...json({ type: 'object', properties: { data: { type: 'array', items: ref('LogisticsAuditEntry') } } }),
        },
      },
    }),
  },
  '/logistics/shipments/{shipmentId}/attempts': {
    post: operation('Register a delivery attempt, optionally with its collection', {
      params: [pathId('shipmentId')],
      body: 'RecordDeliveryAttemptRequest',
      mutation: true,
      responses: {
        '201': { description: 'Attempt recorded', ...json(ref('ShipmentOperationResponse')) },
        '200': { description: 'Same operation already recorded', ...json(ref('ShipmentOperationResponse')) },
        '409': {
          description: 'ROUTE_CLOSED, ROUTE_NOT_RECEIVED, SHIPMENT_NOT_ATTEMPTABLE, OPERATION_ID_REUSED',
        },
      },
    }),
  },
  '/logistics/shipments/{shipmentId}/collections': {
    post: operation('Register a collection of a delivered shipment', {
      params: [pathId('shipmentId')],
      body: 'RecordCollectionRequest',
      mutation: true,
      responses: {
        '201': { description: 'Collection recorded', ...json(ref('ShipmentOperationResponse')) },
        '200': { description: 'Same operation already recorded', ...json(ref('ShipmentOperationResponse')) },
        '409': conflict,
      },
    }),
  },
  '/logistics/shipments/{shipmentId}/history': {
    get: operation('Shipment history', {
      params: [pathId('shipmentId')],
      responses: {
        '200': {
          description: 'Entries',
          ...json({ type: 'object', properties: { data: { type: 'array', items: ref('LogisticsAuditEntry') } } }),
        },
      },
    }),
  },
  '/logistics/collections/{collectionId}/void': {
    post: operation('Void a collection with a reason (before the route closes)', {
      params: [pathId('collectionId')],
      body: 'VoidCollectionRequest',
      mutation: true,
      responses: {
        '200': { description: 'Shipment', ...json({ type: 'object', properties: { data: ref('Shipment') } }) },
        '409': conflict,
      },
    }),
  },
};
