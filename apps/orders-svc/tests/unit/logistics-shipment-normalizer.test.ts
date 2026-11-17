import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  analyzeImportRows,
  buildAddressKey,
  compareTotals,
  computeTotals,
  extractPlusCode,
  groupStops,
  normalizeImportRow,
  normalizeLocality,
  normalizePhone,
  parseCoordinate,
  parseGuaraniAmount,
  previousShipmentIssue,
  stripPostalSuffix,
  type ExistingShipmentReference,
  type ImportRowInput,
  type NormalizedShipmentRow,
} from '../../src/modules/logistics/shipment-normalizer';

interface Fixture {
  sheet: {
    sheetNumber: string;
    declaredTotals: { amount: number; shipments: number; packages: number; stops: number };
  };
  rows: ImportRowInput[];
}

const fixture = JSON.parse(
  readFileSync(
    path.resolve(__dirname, '../fixtures/logistics/planilla-16523-anonimizada.json'),
    'utf-8',
  ),
) as Fixture;

const validRow = (overrides: Partial<ImportRowInput> = {}): ImportRowInput => ({
  rowNumber: 1,
  trackingNumber: '220863',
  sourceOrder: '1',
  senderName: 'Dropi',
  recipientName: 'Destinatario Prueba',
  address: 'Calle Ficticia 1 casi Calle Ejemplo 2 0 - (501)',
  locality: 'CORONEL OVIEDO',
  packages: '1',
  weight: '1',
  amountToCollect: '180000',
  ...overrides,
});

const codes = (issues: { code: string }[]): string[] => issues.map(issue => issue.code);

describe('parseGuaraniAmount', () => {
  it.each([
    ['180000', 180000],
    [180000, 180000],
    ['22.641.760,00', 22641760],
    ['180.000', 180000],
    ['$ 219990', 219990],
    ['Gs. 199.990', 199990],
    ['₲199700', 199700],
    ['0', 0],
  ])('reads %s as %d', (input, expected) => {
    expect(parseGuaraniAmount(input)).toEqual({ ok: true, value: expected });
  });

  it.each([
    ['', 'AMOUNT_REQUIRED'],
    [null, 'AMOUNT_REQUIRED'],
    ['abc', 'AMOUNT_INVALID'],
    ['-1000', 'AMOUNT_NEGATIVE'],
    ['1500,50', 'AMOUNT_HAS_CENTS'],
    ['99999999999', 'AMOUNT_TOO_LARGE'],
  ])('rejects %s with %s', (input, code) => {
    expect(parseGuaraniAmount(input)).toEqual({ ok: false, code });
  });
});

describe('parseCoordinate', () => {
  it('places the missing decimal point of Fixy coordinates inside Paraguay', () => {
    expect(parseCoordinate('-25468357', 'latitude')).toEqual({ value: -25.468357, inParaguay: true });
    expect(parseCoordinate('-56468470', 'longitude')).toEqual({ value: -56.46847, inParaguay: true });
  });

  it('keeps decimal coordinates and flags the ones outside Paraguay', () => {
    expect(parseCoordinate('-25,4683', 'latitude')).toEqual({ value: -25.4683, inParaguay: true });
    expect(parseCoordinate(-34.6, 'latitude')).toEqual({ value: -34.6, inParaguay: false });
    expect(parseCoordinate('123456789', 'latitude')).toBeNull();
    expect(parseCoordinate('north', 'latitude')).toBeNull();
  });
});

describe('address helpers', () => {
  it('strips the "0 - (501)" suffix in every variant seen in Fixy sheets', () => {
    // Spreadsheet export: "0 (LOCALIDAD)" at the end; a parenthesis inside the address stays.
    expect(stripPostalSuffix('Tacuary 0 (CORONEL OVIEDO)')).toEqual({ address: 'Tacuary', postalCode: null });
    expect(stripPostalSuffix('Calle San Francisco alado de la capilla - 0 (CORONEL OVIEDO)')).toEqual({
      address: 'Calle San Francisco alado de la capilla',
      postalCode: null,
    });
    expect(stripPostalSuffix('Peluquería yessi (36 m) 0 (CORONEL OVIEDO)').address).toBe('Peluquería yessi (36 m)');
    expect(stripPostalSuffix('Frente al colegio (ver foto)').address).toBe('Frente al colegio (ver foto)');
    expect(stripPostalSuffix('Calle A casi B 0 - (501)')).toEqual({
      address: 'Calle A casi B',
      postalCode: '501',
    });
    expect(stripPostalSuffix('Calle A casi B - 0 - (501)')).toEqual({
      address: 'Calle A casi B',
      postalCode: '501',
    });
    expect(stripPostalSuffix('HH56+8R5 Cnel. - (5002)')).toEqual({
      address: 'HH56+8R5 Cnel.',
      postalCode: '5002',
    });
    expect(stripPostalSuffix('Nro 10 - (501)')).toEqual({ address: 'Nro 10', postalCode: '501' });
    expect(stripPostalSuffix('Sin sufijo')).toEqual({ address: 'Sin sufijo', postalCode: null });
  });

  it('detects short and full plus codes', () => {
    expect(extractPlusCode('GFFQ+VMF Coronel Oviedo - Calle sin nombre')).toBe('GFFQ+VMF');
    expect(extractPlusCode('5MQ7GFFQ+VM Asunción')).toBe('5MQ7GFFQ+VM');
    expect(extractPlusCode('Calle 1 + Calle 2')).toBeNull();
  });

  it('unifies locality spellings', () => {
    expect(normalizeLocality('CORONEL OVIEDO')).toBe('Coronel Oviedo');
    expect(normalizeLocality('Coronel  oviedo')).toBe('Coronel Oviedo');
    expect(normalizeLocality('SAN JUAN DEL PARANÁ')).toBe('San Juan del Paraná');
  });

  it('builds the same stop key for spellings of the same address', () => {
    expect(buildAddressKey('Av. Mcal. Estigarribia Ferretería', 'Coronel Oviedo')).toBe(
      buildAddressKey('AV MCAL ESTIGARRIBIA  ferreteria', 'Coronel Oviedo'),
    );
  });
});

describe('normalizeImportRow', () => {
  it('normalizes a plain Fixy row', () => {
    const result = normalizeImportRow(validRow());
    expect(result.errors).toEqual([]);
    expect(result.normalized).toMatchObject({
      trackingNumber: '220863',
      addressText: 'Calle Ficticia 1 casi Calle Ejemplo 2',
      postalCode: '501',
      locality: 'Coronel Oviedo',
      locationSource: 'ADDRESS_TEXT',
      packages: 1,
      weightRaw: '1',
      amountToCollect: 180000,
    });
    expect(codes(result.warnings)).toEqual(['LOCATION_NOT_PRECISE']);
  });

  it('reads coordinates embedded in the address', () => {
    const result = normalizeImportRow(
      validRow({ address: 'Coordenadas: (-25465075 -56463148) cerca de "Comercio" 0 - (501)' }),
    );
    expect(result.normalized).toMatchObject({
      latitude: -25.465075,
      longitude: -56.463148,
      locationSource: 'COORDINATES',
    });
    expect(result.warnings).toEqual([]);
  });

  it('prefers explicit coordinate columns and ignores ones outside Paraguay', () => {
    const outside = normalizeImportRow(validRow({ latitude: '-34.6', longitude: '-58.4' }));
    expect(outside.normalized?.latitude).toBeNull();
    expect(codes(outside.warnings)).toContain('COORDINATES_OUT_OF_RANGE');
  });

  it('uses a plus code when there are no coordinates', () => {
    const result = normalizeImportRow(
      validRow({ address: 'GGRV+9P6 Coronel Oviedo - MGuerrero entre Ayolas y Guairá 0 - (501)' }),
    );
    expect(result.normalized).toMatchObject({ plusCode: 'GGRV+9P6', locationSource: 'PLUS_CODE' });
  });

  it('blocks rows without guide, packages, address or a valid amount', () => {
    const result = normalizeImportRow(
      validRow({ trackingNumber: ' ', packages: '0', address: '', amountToCollect: 'n/a' }),
    );
    expect(result.normalized).toBeNull();
    expect(codes(result.errors)).toEqual(
      expect.arrayContaining(['TRACKING_REQUIRED', 'PACKAGES_INVALID', 'ADDRESS_REQUIRED', 'AMOUNT_INVALID']),
    );
  });

  it('warns about amounts that cannot be paid exactly, missing names and bad phones', () => {
    const result = normalizeImportRow(
      validRow({ amountToCollect: '219990', recipientName: 'Osmar -', recipientPhone: '12' }),
    );
    expect(result.errors).toEqual([]);
    expect(codes(result.warnings)).toEqual(
      expect.arrayContaining(['AMOUNT_NOT_PAYABLE_EXACTLY', 'PHONE_INVALID']),
    );
    expect(normalizeImportRow(validRow({ amountToCollect: '199700' })).warnings).not.toContainEqual(
      expect.objectContaining({ code: 'AMOUNT_NOT_PAYABLE_EXACTLY' }),
    );
    expect(codes(normalizeImportRow(validRow({ recipientName: '-' })).warnings)).toContain(
      'RECIPIENT_NAME_MISSING',
    );
  });
});

describe('analyzeImportRows', () => {
  const previous = (overrides: Partial<ExistingShipmentReference> = {}): ExistingShipmentReference => ({
    shipmentId: 50,
    importId: 9,
    sheetNumber: '16000',
    status: 'RETURN_PENDING',
    routeOpen: false,
    retryNumber: 1,
    lastFailureLabel: 'Destinatario ausente',
    ...overrides,
  });

  it('rejects guides repeated in the file', () => {
    const analyses = analyzeImportRows([
      validRow({ rowNumber: 1, trackingNumber: '1001' }),
      validRow({ rowNumber: 2, trackingNumber: '1001' }),
    ]);
    expect(analyses[0]?.errors).toEqual([]);
    expect(analyses[1]?.errors[0]).toMatchObject({
      code: 'TRACKING_DUPLICATED_IN_FILE',
      details: { firstRow: 1 },
    });
  });

  it('takes a guide the carrier sends again after a failed day as a retry', () => {
    const [retry] = analyzeImportRows(
      [validRow({ rowNumber: 1, trackingNumber: '1002' })],
      new Map([['1002', previous()]]),
    );
    expect(retry?.errors).toEqual([]);
    expect(retry?.warnings).toContainEqual(
      expect.objectContaining({
        code: 'TRACKING_RETRY',
        message: 'Reintento: es el 2.º intento. En la planilla 16000 no se entregó (destinatario ausente).',
        details: { importId: 9, sheetNumber: '16000', shipmentId: 50, retryNumber: 2 },
      }),
    );
  });

  it('warns on the last try the carrier allows', () => {
    const { blocking, issue } = previousShipmentIssue(previous({ retryNumber: 2 }));
    expect(blocking).toBe(false);
    expect(issue.message).toContain('es el 3.º intento');
    expect(issue.message).toContain('Si tampoco se entrega esta vez, la empresa la da por rechazada.');
  });

  it('lets a guide that never reached the courier come back, even while that route is open', () => {
    const { blocking, issue } = previousShipmentIssue(previous({ status: 'MISSING', routeOpen: true }));
    expect(blocking).toBe(false);
    expect(issue.message).toContain('no llegó al repartidor');
  });

  it('blocks a guide already delivered or still on an open route', () => {
    const delivered = previousShipmentIssue(previous({ status: 'DELIVERED' }));
    expect(delivered).toMatchObject({ blocking: true, issue: { code: 'TRACKING_ALREADY_DELIVERED' } });
    for (const status of ['PENDING_RECEIPT', 'RECEIVED', 'FAILED']) {
      const open = previousShipmentIssue(previous({ status, routeOpen: true }));
      expect(open).toMatchObject({ blocking: true, issue: { code: 'TRACKING_IN_OPEN_ROUTE' } });
    }
    const [row] = analyzeImportRows(
      [validRow({ rowNumber: 1, trackingNumber: '1003' })],
      new Map([['1003', previous({ status: 'DELIVERED' })]]),
    );
    expect(row?.errors[0]).toMatchObject({ code: 'TRACKING_ALREADY_DELIVERED' });
  });
});

describe('sheet 16523 (anonymized)', () => {
  const analyses = analyzeImportRows(fixture.rows);
  const normalized = analyses
    .map(analysis => analysis.normalized)
    .filter((row): row is NormalizedShipmentRow => row !== null);

  it('accepts all 115 guides without blocking errors', () => {
    expect(analyses).toHaveLength(115);
    expect(analyses.flatMap(analysis => analysis.errors)).toEqual([]);
    expect(normalized).toHaveLength(115);
  });

  it('matches the totals printed on the sheet', () => {
    const totals = computeTotals(normalized);
    expect(totals).toMatchObject({ shipments: 115, packages: 139, amount: 22641760 });
    expect(compareTotals(fixture.sheet.declaredTotals, totals)).toEqual([]);
  });

  it('flags the carrier order numbers that repeat, without using them to group', () => {
    const repeated = analyses.filter(analysis =>
      analysis.warnings.some(warning => warning.code === 'SOURCE_ORDER_REPEATED'),
    );
    // Order 44 appears 14 times; 45, 56, 63, 73 and 87 twice each.
    expect(repeated).toHaveLength(24);
  });

  it('groups identical addresses into one stop, in sheet order', () => {
    const stops = groupStops(normalized.map(row => ({ normalized: row })));
    // Fixy declares 114 stops; two pairs of rows share an address once the "- 0 - (501)" suffix
    // is ignored, so the route has 113.
    expect(stops).toHaveLength(113);
    expect(stops.filter(stop => stop.items.length > 1)).toHaveLength(2);
    expect(stops.map(stop => stop.sequence)).toEqual(stops.map((_, index) => index + 1));
  });

  it('classifies locations like the original sheet', () => {
    const bySource = normalized.reduce<Record<string, number>>((acc, row) => {
      acc[row.locationSource] = (acc[row.locationSource] ?? 0) + 1;
      return acc;
    }, {});
    expect(bySource).toEqual({ COORDINATES: 16, PLUS_CODE: 20, ADDRESS_TEXT: 79 });
    expect(new Set(normalized.map(row => row.locality))).toEqual(new Set(['Coronel Oviedo']));
  });

  it('warns only about amounts that cannot be paid exactly in cash', () => {
    // 16 amounts are not round thousands, but only the 9 ending in 990 miss the ₲ 50 coin.
    const notPayable = analyses.filter(analysis =>
      analysis.warnings.some(warning => warning.code === 'AMOUNT_NOT_PAYABLE_EXACTLY'),
    );
    expect(notPayable).toHaveLength(9);
    expect(new Set(notPayable.map(analysis => analysis.normalized?.amountToCollect))).toEqual(
      new Set([199990, 214990, 219990, 294990, 324990]),
    );
  });

  it('detects totals that do not match the header', () => {
    const totals = computeTotals(normalized.slice(1));
    expect(compareTotals(fixture.sheet.declaredTotals, totals)).toEqual([
      { field: 'amount', declared: 22641760, parsed: 22641760 - 180000 },
      { field: 'shipments', declared: 115, parsed: 114 },
      { field: 'packages', declared: 139, parsed: 138 },
    ]);
  });
});

describe('recipient phones', () => {
  it('keeps a Paraguayan number with the country code international, with or without "+"', () => {
    expect(normalizePhone('595981343973')).toBe('+595981343973');
    expect(normalizePhone('+595 981 343 973')).toBe('+595981343973');
    expect(normalizePhone('0981343973')).toBe('0981343973');
    expect(normalizePhone('981343973')).toBe('981343973');
    expect(normalizePhone('12')).toBeNull();
  });
});
