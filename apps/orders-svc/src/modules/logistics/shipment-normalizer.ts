/**
 * Normalization and validation of carrier sheet rows. Pure functions: no database access, so they
 * can be checked against real sheets. The portal turns the uploaded file (Excel, CSV or PDF) into
 * these rows; the API never trusts that conversion and validates everything here.
 */

export type ShipmentLocationSourceValue = 'COORDINATES' | 'PLUS_CODE' | 'ADDRESS_TEXT';

/** A spreadsheet cell: text or number, as the file reader produced it. */
export type SheetCell = string | number | null | undefined;

export interface ImportRowInput {
  rowNumber: number;
  trackingNumber?: SheetCell;
  sourceOrder?: SheetCell;
  remito?: SheetCell;
  senderName?: SheetCell;
  serviceName?: SheetCell;
  recipientName?: SheetCell;
  recipientPhone?: SheetCell;
  address?: SheetCell;
  locality?: SheetCell;
  packages?: SheetCell;
  weight?: SheetCell;
  amountToCollect?: SheetCell;
  latitude?: SheetCell;
  longitude?: SheetCell;
  notes?: SheetCell;
}

export interface RowIssue {
  code: string;
  field?: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface NormalizedShipmentRow {
  trackingNumber: string;
  sourceOrder: string | null;
  remito: string | null;
  senderName: string | null;
  serviceName: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  addressText: string | null;
  locality: string | null;
  postalCode: string | null;
  plusCode: string | null;
  latitude: number | null;
  longitude: number | null;
  locationSource: ShipmentLocationSourceValue;
  notes: string | null;
  packages: number;
  weightRaw: string | null;
  /** Whole guaraníes. */
  amountToCollect: number;
  addressKey: string;
}

export interface RowAnalysis {
  rowNumber: number;
  normalized: NormalizedShipmentRow | null;
  errors: RowIssue[];
  warnings: RowIssue[];
}

/** The latest shipment of a guide on an earlier sheet: how it ended decides whether it may come again. */
export interface ExistingShipmentReference {
  shipmentId: number;
  importId: number;
  sheetNumber: string;
  status: string;
  /** Its route is still assigned or in progress. */
  routeOpen: boolean;
  retryNumber: number;
  /** Label of the last failed attempt, when there was one. */
  lastFailureLabel: string | null;
}

/** Carriers give up on a guide after about this many tries and report it as rejected. */
export const CARRIER_RETRY_LIMIT = 3;

/**
 * What a guide already seen on an earlier sheet means for the new one. The carrier sends an
 * undelivered guide again on the next sheets, so that is a retry (a warning). Two cases still block:
 * the guide was delivered, or it is still on an open route (it cannot go out twice at once).
 */
export const previousShipmentIssue = (
  previous: ExistingShipmentReference,
): { blocking: boolean; issue: RowIssue } => {
  const where = { importId: previous.importId, sheetNumber: previous.sheetNumber, shipmentId: previous.shipmentId };
  if (previous.status === 'DELIVERED') {
    return {
      blocking: true,
      issue: {
        code: 'TRACKING_ALREADY_DELIVERED',
        field: 'trackingNumber',
        message: `La guía ya fue entregada en la planilla ${previous.sheetNumber}.`,
        details: where,
      },
    };
  }
  // Not received: the courier never had it, so it can come back even while that route is open.
  if (previous.status !== 'MISSING' && previous.routeOpen) {
    return {
      blocking: true,
      issue: {
        code: 'TRACKING_IN_OPEN_ROUTE',
        field: 'trackingNumber',
        message: `La guía sigue en curso en la planilla ${previous.sheetNumber}: ese recorrido no está cerrado. Cerralo antes de volver a cargarla.`,
        details: where,
      },
    };
  }
  const retryNumber = previous.retryNumber + 1;
  const outcome =
    previous.status === 'MISSING'
      ? 'no llegó al repartidor'
      : `no se entregó${previous.lastFailureLabel ? ` (${previous.lastFailureLabel.toLowerCase()})` : ''}`;
  const lastTry =
    retryNumber >= CARRIER_RETRY_LIMIT
      ? ' Si tampoco se entrega esta vez, la empresa la da por rechazada.'
      : '';
  return {
    blocking: false,
    issue: {
      code: 'TRACKING_RETRY',
      field: 'trackingNumber',
      message: `Reintento: es el ${retryNumber}.º intento. En la planilla ${previous.sheetNumber} ${outcome}.${lastTry}`,
      details: { ...where, retryNumber },
    },
  };
};

export interface ShipmentTotals {
  shipments: number;
  packages: number;
  amount: number;
  stops: number;
}

export interface DeclaredTotals {
  amount?: number | null;
  shipments?: number | null;
  packages?: number | null;
  stops?: number | null;
}

export interface TotalsMismatch {
  field: 'amount' | 'shipments' | 'packages';
  declared: number;
  parsed: number;
}

export interface StopGroup<T> {
  sequence: number;
  addressKey: string;
  addressText: string | null;
  locality: string | null;
  latitude: number | null;
  longitude: number | null;
  plusCode: string | null;
  items: T[];
}

// Approximate bounding box of Paraguay, slightly widened.
const PARAGUAY_BOUNDS = {
  latitude: { min: -28, max: -19 },
  longitude: { min: -63, max: -54 },
} as const;

/** Smallest coin in circulation (₲ 50): amounts that are not a multiple cannot be paid exactly. */
export const SMALLEST_PAYABLE_UNIT = 50;
/** Decimal(12, 2) holds up to 9.999.999.999,99. */
const MAX_AMOUNT = 9_999_999_999;

const FIELD_LIMITS = {
  trackingNumber: 60,
  sourceOrder: 20,
  remito: 80,
  senderName: 160,
  serviceName: 80,
  recipientName: 160,
  address: 1000,
  locality: 120,
  notes: 500,
  weight: 30,
} as const;

const LOWERCASE_LOCALITY_WORDS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e']);

const PLUS_CODE_PATTERN =
  /\b([23456789CFGHJMPQRVWX]{4}(?:[23456789CFGHJMPQRVWX]{4})?\+[23456789CFGHJMPQRVWX]{2,3})\b/i;
const COORDINATES_IN_TEXT_PATTERN =
  /coordenadas\s*:?\s*\(\s*(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)\s*\)/i;
// Fixy appends "0 - (501)" (number and postal code) to every address, sometimes as "- (5002)".
const POSTAL_SUFFIX_PATTERN = /\s*-?\s*(?:\b0\s*)?-\s*\((\d{3,5})\)\s*$/;
// The carrier's spreadsheet export appends "0 (CORONEL OVIEDO)" (number and locality) instead.
const LOCALITY_SUFFIX_PATTERN = /\s*-?\s*\b0\s*\(\s*([^()\d][^()]*)\)\s*$/;

export const cleanText = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const text = String(value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 0 ? text : null;
};

export type AmountParseResult =
  | { ok: true; value: number }
  | { ok: false; code: 'AMOUNT_REQUIRED' | 'AMOUNT_INVALID' | 'AMOUNT_NEGATIVE' | 'AMOUNT_HAS_CENTS' | 'AMOUNT_TOO_LARGE' };

/**
 * Reads an amount in guaraníes. Accepts plain digits ("180000"), Paraguayan formatting
 * ("22.641.760,00", "180.000") and currency marks ("$", "Gs", "₲", "PYG").
 */
export const parseGuaraniAmount = (value: unknown): AmountParseResult => {
  let parsed: number;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { ok: false, code: 'AMOUNT_INVALID' };
    parsed = value;
  } else {
    const text = cleanText(value);
    if (!text) return { ok: false, code: 'AMOUNT_REQUIRED' };
    let compact = text.replace(/\$|₲|\bgs\.?|\bpyg\b/gi, '').replace(/\s/g, '');
    const negative = compact.startsWith('-');
    if (negative) compact = compact.slice(1);
    if (!/^[\d.,]+$/.test(compact)) return { ok: false, code: 'AMOUNT_INVALID' };

    let normalized: string;
    if (compact.includes('.') && compact.includes(',')) {
      normalized = compact.replace(/\./g, '').replace(',', '.');
    } else if (compact.includes('.')) {
      normalized = /^\d{1,3}(\.\d{3})+$/.test(compact) ? compact.replace(/\./g, '') : compact;
    } else if (compact.includes(',')) {
      normalized = /^\d{1,3}(,\d{3})+$/.test(compact)
        ? compact.replace(/,/g, '')
        : compact.replace(',', '.');
    } else {
      normalized = compact;
    }
    if (!/^\d+(\.\d+)?$/.test(normalized)) return { ok: false, code: 'AMOUNT_INVALID' };
    parsed = Number(normalized) * (negative ? -1 : 1);
  }

  if (parsed < 0) return { ok: false, code: 'AMOUNT_NEGATIVE' };
  if (!Number.isInteger(parsed)) return { ok: false, code: 'AMOUNT_HAS_CENTS' };
  if (parsed > MAX_AMOUNT) return { ok: false, code: 'AMOUNT_TOO_LARGE' };
  return { ok: true, value: parsed };
};

const parsePositiveInteger = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isInteger(value) && value > 0 ? value : null;
  const text = cleanText(value);
  if (!text || !/^\d+$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const isWithin = (value: number, bounds: { min: number; max: number }): boolean =>
  value >= bounds.min && value <= bounds.max;

/**
 * Reads one coordinate. Fixy prints them without the decimal point ("-25468357"), so a value with
 * no decimals and more than three digits gets the point placed where it falls inside Paraguay.
 */
export const parseCoordinate = (
  value: unknown,
  axis: 'latitude' | 'longitude',
): { value: number; inParaguay: boolean } | null => {
  const text = typeof value === 'number' ? String(value) : cleanText(value)?.replace(',', '.');
  if (!text || !/^-?\d+(\.\d+)?$/.test(text)) return null;
  const bounds = PARAGUAY_BOUNDS[axis];

  if (!text.includes('.') && text.replace('-', '').length > 3) {
    const negative = text.startsWith('-');
    const digits = text.replace('-', '');
    for (let integerDigits = 1; integerDigits <= 3; integerDigits += 1) {
      const candidate =
        Number(`${digits.slice(0, integerDigits)}.${digits.slice(integerDigits)}`) *
        (negative ? -1 : 1);
      if (isWithin(candidate, bounds)) return { value: candidate, inParaguay: true };
    }
    return null;
  }

  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return null;
  const limit = axis === 'latitude' ? 90 : 180;
  if (Math.abs(parsed) > limit) return null;
  return { value: parsed, inParaguay: isWithin(parsed, bounds) };
};

export const extractCoordinatesFromText = (
  text: string | null,
): { latitude: unknown; longitude: unknown } | null => {
  if (!text) return null;
  const match = COORDINATES_IN_TEXT_PATTERN.exec(text);
  return match ? { latitude: match[1], longitude: match[2] } : null;
};

export const extractPlusCode = (text: string | null): string | null => {
  if (!text) return null;
  const match = PLUS_CODE_PATTERN.exec(text);
  return match?.[1] ? match[1].toUpperCase() : null;
};

export const stripPostalSuffix = (
  address: string | null,
): { address: string | null; postalCode: string | null } => {
  if (!address) return { address: null, postalCode: null };
  const match = POSTAL_SUFFIX_PATTERN.exec(address);
  if (!match) {
    const locality = LOCALITY_SUFFIX_PATTERN.exec(address);
    if (!locality) return { address, postalCode: null };
    const stripped = address.slice(0, locality.index).replace(/[\s\-–]+$/, '').trim();
    return { address: stripped.length > 0 ? stripped : null, postalCode: null };
  }
  const stripped = address
    .slice(0, match.index)
    .replace(/[\s\-–]+$/, '')
    .trim();
  return { address: stripped.length > 0 ? stripped : null, postalCode: match[1] ?? null };
};

export const normalizeLocality = (value: unknown): string | null => {
  const text = cleanText(value);
  if (!text) return null;
  return text
    .toLocaleLowerCase('es')
    .split(' ')
    .map((word, index) =>
      index > 0 && LOWERCASE_LOCALITY_WORDS.has(word)
        ? word
        : word.charAt(0).toLocaleUpperCase('es') + word.slice(1),
    )
    .join(' ');
};

const foldForKey = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Same key, same stop: deliveries to an identical address are grouped. */
export const buildAddressKey = (addressText: string | null, locality: string | null): string => {
  const key = `${foldForKey(locality ?? '')}|${foldForKey(addressText ?? '')}`;
  return key.slice(0, 255);
};

export const normalizePhone = (value: unknown): string | null => {
  const text = cleanText(value);
  if (!text) return null;
  const digits = text.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 15) return null;
  // A Paraguayan number with the country code but no "+" (595 9xx xxx xxx) cannot be dialled as
  // is from Paraguay: keep it international.
  if (text.trim().startsWith('+') || /^595\d{9}$/.test(digits)) return `+${digits}`;
  return digits;
};

const tooLong = (field: keyof typeof FIELD_LIMITS, value: string | null): RowIssue | null =>
  value && value.length > FIELD_LIMITS[field]
    ? {
        code: 'FIELD_TOO_LONG',
        field,
        message: `El campo supera ${FIELD_LIMITS[field]} caracteres.`,
      }
    : null;

const AMOUNT_MESSAGES: Record<Exclude<AmountParseResult, { ok: true }>['code'], string> = {
  AMOUNT_REQUIRED: 'Falta el importe a cobrar (use 0 si no hay cobro).',
  AMOUNT_INVALID: 'El importe a cobrar no es un número válido.',
  AMOUNT_NEGATIVE: 'El importe a cobrar no puede ser negativo.',
  AMOUNT_HAS_CENTS: 'El importe en guaraníes no puede tener decimales.',
  AMOUNT_TOO_LARGE: 'El importe a cobrar es demasiado grande.',
};

export const normalizeImportRow = (input: ImportRowInput): RowAnalysis => {
  const errors: RowIssue[] = [];
  const warnings: RowIssue[] = [];

  const trackingNumber = cleanText(input.trackingNumber)?.replace(/\s/g, '').toUpperCase() ?? null;
  const sourceOrder = cleanText(input.sourceOrder);
  const remito = cleanText(input.remito)?.replace(/\s/g, '') ?? null;
  const senderName = cleanText(input.senderName);
  const serviceName = cleanText(input.serviceName);
  const recipientName = cleanText(input.recipientName);
  const rawAddress = cleanText(input.address);
  const locality = normalizeLocality(input.locality);
  const notes = cleanText(input.notes);
  const weightRaw = cleanText(input.weight);

  if (!trackingNumber) {
    errors.push({ code: 'TRACKING_REQUIRED', field: 'trackingNumber', message: 'Falta el número de guía.' });
  }

  for (const issue of [
    tooLong('trackingNumber', trackingNumber),
    tooLong('sourceOrder', sourceOrder),
    tooLong('remito', remito),
    tooLong('senderName', senderName),
    tooLong('serviceName', serviceName),
    tooLong('recipientName', recipientName),
    tooLong('address', rawAddress),
    tooLong('locality', locality),
    tooLong('notes', notes),
    tooLong('weight', weightRaw),
  ]) {
    if (issue) errors.push(issue);
  }

  const amount = parseGuaraniAmount(input.amountToCollect);
  if (!amount.ok) {
    errors.push({ code: amount.code, field: 'amountToCollect', message: AMOUNT_MESSAGES[amount.code] });
  } else if (amount.value % SMALLEST_PAYABLE_UNIT !== 0) {
    warnings.push({
      code: 'AMOUNT_NOT_PAYABLE_EXACTLY',
      field: 'amountToCollect',
      message: `El importe no es múltiplo de ${SMALLEST_PAYABLE_UNIT}: no se puede cobrar exacto en efectivo.`,
    });
  }

  const packages = parsePositiveInteger(input.packages);
  if (packages === null) {
    errors.push({ code: 'PACKAGES_INVALID', field: 'packages', message: 'La cantidad de bultos debe ser un entero mayor que 0.' });
  }

  const { address: addressText, postalCode } = stripPostalSuffix(rawAddress);

  const explicitLatitude = cleanText(input.latitude);
  const explicitLongitude = cleanText(input.longitude);
  const coordinateSource =
    explicitLatitude && explicitLongitude
      ? { latitude: explicitLatitude, longitude: explicitLongitude }
      : extractCoordinatesFromText(addressText);
  let latitude: number | null = null;
  let longitude: number | null = null;
  if (coordinateSource) {
    const lat = parseCoordinate(coordinateSource.latitude, 'latitude');
    const lon = parseCoordinate(coordinateSource.longitude, 'longitude');
    if (lat?.inParaguay && lon?.inParaguay) {
      latitude = lat.value;
      longitude = lon.value;
    } else {
      warnings.push({
        code: 'COORDINATES_OUT_OF_RANGE',
        field: 'coordinates',
        message: 'Las coordenadas no son válidas o quedan fuera de Paraguay; se ignoran.',
      });
    }
  }

  const plusCode = extractPlusCode(addressText);
  const locationSource: ShipmentLocationSourceValue =
    latitude !== null ? 'COORDINATES' : plusCode ? 'PLUS_CODE' : 'ADDRESS_TEXT';

  if (!addressText && latitude === null) {
    errors.push({ code: 'ADDRESS_REQUIRED', field: 'address', message: 'Falta la dirección y no hay coordenadas.' });
  } else if (locationSource === 'ADDRESS_TEXT') {
    warnings.push({
      code: 'LOCATION_NOT_PRECISE',
      field: 'address',
      message: 'Sin coordenadas ni plus code: el mapa buscará la dirección por texto.',
    });
  }

  if (!recipientName || recipientName.replace(/[-\s.]/g, '').length < 2) {
    warnings.push({ code: 'RECIPIENT_NAME_MISSING', field: 'recipientName', message: 'Falta el nombre completo del destinatario.' });
  }

  const recipientPhone = normalizePhone(input.recipientPhone);
  if (cleanText(input.recipientPhone) && !recipientPhone) {
    warnings.push({ code: 'PHONE_INVALID', field: 'recipientPhone', message: 'El teléfono no es válido; se ignora.' });
  }

  if (errors.length > 0 || !trackingNumber || !amount.ok || packages === null) {
    return { rowNumber: input.rowNumber, normalized: null, errors, warnings };
  }

  return {
    rowNumber: input.rowNumber,
    normalized: {
      trackingNumber,
      sourceOrder,
      remito,
      senderName,
      serviceName,
      recipientName,
      recipientPhone,
      addressText,
      locality,
      postalCode,
      plusCode,
      latitude,
      longitude,
      locationSource,
      notes,
      packages,
      weightRaw,
      amountToCollect: amount.value,
      addressKey: buildAddressKey(addressText, locality),
    },
    errors,
    warnings,
  };
};

/**
 * Validates a whole sheet: each row, guides repeated inside the file, guides seen on earlier sheets
 * (a retry, or blocking when delivered or still on an open route), and repeated carrier order
 * numbers (informative: Fixy repeats them).
 */
export const analyzeImportRows = (
  rows: ImportRowInput[],
  existing: ReadonlyMap<string, ExistingShipmentReference> = new Map(),
): RowAnalysis[] => {
  const analyses = [...rows]
    .sort((a, b) => a.rowNumber - b.rowNumber)
    .map(row => normalizeImportRow(row));

  const firstRowByTracking = new Map<string, number>();
  const rowsBySourceOrder = new Map<string, number[]>();

  for (const analysis of analyses) {
    const normalized = analysis.normalized;
    if (!normalized) continue;

    const firstRow = firstRowByTracking.get(normalized.trackingNumber);
    if (firstRow !== undefined) {
      analysis.errors.push({
        code: 'TRACKING_DUPLICATED_IN_FILE',
        field: 'trackingNumber',
        message: `La guía ya aparece en la fila ${firstRow} de esta planilla.`,
        details: { firstRow },
      });
    } else {
      firstRowByTracking.set(normalized.trackingNumber, analysis.rowNumber);
    }

    const previous = existing.get(normalized.trackingNumber);
    if (previous) {
      const { blocking, issue } = previousShipmentIssue(previous);
      (blocking ? analysis.errors : analysis.warnings).push(issue);
    }

    if (normalized.sourceOrder) {
      const list = rowsBySourceOrder.get(normalized.sourceOrder) ?? [];
      list.push(analysis.rowNumber);
      rowsBySourceOrder.set(normalized.sourceOrder, list);
    }
  }

  for (const analysis of analyses) {
    const order = analysis.normalized?.sourceOrder;
    const sharing = order ? rowsBySourceOrder.get(order) : undefined;
    if (order && sharing && sharing.length > 1) {
      analysis.warnings.push({
        code: 'SOURCE_ORDER_REPEATED',
        field: 'sourceOrder',
        message: `El número de orden ${order} se repite en ${sharing.length} filas; no se usa para agrupar.`,
        details: { rows: sharing },
      });
    }
  }

  return analyses;
};

export const computeTotals = (rows: readonly NormalizedShipmentRow[]): ShipmentTotals => ({
  shipments: rows.length,
  packages: rows.reduce((sum, row) => sum + row.packages, 0),
  amount: rows.reduce((sum, row) => sum + row.amountToCollect, 0),
  stops: new Set(rows.map(row => row.addressKey)).size,
});

/** Amount, guides and packages must match the sheet header; stops are only informative. */
export const compareTotals = (
  declared: DeclaredTotals | null | undefined,
  parsed: ShipmentTotals,
): TotalsMismatch[] => {
  if (!declared) return [];
  const mismatches: TotalsMismatch[] = [];
  for (const field of ['amount', 'shipments', 'packages'] as const) {
    const value = declared[field];
    if (value !== null && value !== undefined && value !== parsed[field]) {
      mismatches.push({ field, declared: value, parsed: parsed[field] });
    }
  }
  return mismatches;
};

/** Groups rows by address in the order they appear on the sheet. */
export const groupStops = <T extends { normalized: NormalizedShipmentRow }>(
  rows: readonly T[],
): StopGroup<T>[] => {
  const groups = new Map<string, StopGroup<T>>();
  for (const row of rows) {
    const { normalized } = row;
    let group = groups.get(normalized.addressKey);
    if (!group) {
      group = {
        sequence: groups.size + 1,
        addressKey: normalized.addressKey,
        addressText: normalized.addressText,
        locality: normalized.locality,
        latitude: null,
        longitude: null,
        plusCode: null,
        items: [],
      };
      groups.set(normalized.addressKey, group);
    }
    if (group.latitude === null && normalized.latitude !== null) {
      group.latitude = normalized.latitude;
      group.longitude = normalized.longitude;
    }
    group.plusCode ??= normalized.plusCode;
    group.items.push(row);
  }
  return Array.from(groups.values());
};
