import ExcelJS from 'exceljs';
import { CatalogItemType } from '#prisma/client';
import type { Buffer as NodeBuffer } from 'node:buffer';
import { z } from 'zod';

import type { ImportProductRowInput, ProductImportError } from './product-service';
import { catalogCurrencySchema } from './catalog-currency';
import { catalogMetadataSchema } from './catalog-metadata';

const EXPECTED_HEADERS = ['sku', 'name', 'description', 'price', 'currency', 'available', 'type', 'metadata'] as const;

const normalizeHeader = (value: unknown): string => stringifyCellValue(value).trim().toLowerCase();

const stringifyCellValue = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();

  if (typeof value === 'object') {
    const candidate = value as {
      text?: unknown;
      result?: unknown;
      richText?: Array<{ text?: unknown }>;
      hyperlink?: unknown;
    };

    if (candidate.result !== undefined) return stringifyCellValue(candidate.result);
    if (candidate.text !== undefined) return stringifyCellValue(candidate.text);
    if (Array.isArray(candidate.richText)) {
      return candidate.richText.map(part => stringifyCellValue(part.text)).join('');
    }
    if (candidate.hyperlink !== undefined) return stringifyCellValue(candidate.hyperlink);
  }

  return String(value);
};

const parseOptionalString = (value: unknown): string | undefined => {
  const text = stringifyCellValue(value).trim();
  return text.length > 0 ? text : undefined;
};

const parsePrice = (value: unknown): unknown => {
  if (typeof value === 'number') return value;

  const text = stringifyCellValue(value).trim();
  if (!text) return undefined;

  const normalized = text.replace(/\s/g, '').replace(',', '.');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : value;
};

const parseAvailable = (value: unknown): unknown => {
  if (typeof value === 'boolean') return value;

  const text = stringifyCellValue(value).trim().toLowerCase();
  if (!text) return undefined;

  if (['true', '1', 'si', 'sí', 'yes', 'y', 'disponible'].includes(text)) return true;
  if (['false', '0', 'no', 'n', 'no disponible'].includes(text)) return false;

  return value;
};

const parseMetadata = (value: unknown): unknown => {
  const text = stringifyCellValue(value).trim();
  if (!text) return undefined;

  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
    return value;
  } catch {
    return value;
  }
};

const importProductRowSchema = z.object({
  sku: z.preprocess(parseOptionalString, z.string().min(1).max(120).optional()),
  name: z.preprocess(parseOptionalString, z.string().min(1).max(255)),
  description: z.preprocess(parseOptionalString, z.string().max(2000).optional()),
  price: z.preprocess(parsePrice, z.number().positive()),
  currency: z.preprocess(value => parseOptionalString(value), catalogCurrencySchema),
  available: z.preprocess(parseAvailable, z.boolean().optional()),
  type: z.preprocess(
    value => parseOptionalString(value)?.toUpperCase(),
    z.nativeEnum(CatalogItemType).optional()
  ),
  metadata: z.preprocess(parseMetadata, catalogMetadataSchema.optional())
});

export interface ProductImportParseResult {
  totalRows: number;
  rows: ImportProductRowInput[];
  errors: ProductImportError[];
}

export class ProductImportParseError extends Error {
  public readonly title: string;
  public readonly detail: string;

  constructor(title: string, detail: string) {
    super(detail);
    this.name = 'ProductImportParseError';
    this.title = title;
    this.detail = detail;
  }
}

const isEmptyImportRow = (row: ExcelJS.Row, headerColumns: Map<string, number>): boolean => {
  for (const header of EXPECTED_HEADERS) {
    const column = headerColumns.get(header);
    if (column && stringifyCellValue(row.getCell(column).value).trim().length > 0) {
      return false;
    }
  }

  return true;
};

const buildHeaderColumns = (worksheet: ExcelJS.Worksheet): Map<string, number> => {
  const headerColumns = new Map<string, number>();
  const headerRow = worksheet.getRow(1);

  headerRow.eachCell((cell, columnNumber) => {
    const header = normalizeHeader(cell.value);
    if (header) {
      headerColumns.set(header, columnNumber);
    }
  });

  const missingHeaders = EXPECTED_HEADERS.filter(header => !headerColumns.has(header));
  if (missingHeaders.length > 0) {
    throw new ProductImportParseError(
      'Invalid import template',
      `Missing required headers: ${missingHeaders.join(', ')}`
    );
  }

  return headerColumns;
};

const valueForHeader = (
  row: ExcelJS.Row,
  headerColumns: Map<string, number>,
  header: (typeof EXPECTED_HEADERS)[number]
): unknown => {
  const column = headerColumns.get(header);
  return column ? row.getCell(column).value : undefined;
};

export const parseProductImportWorkbook = async (buffer: NodeBuffer): Promise<ProductImportParseResult> => {
  const workbook = new ExcelJS.Workbook();
  const workbookBuffer = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  ) as Buffer;

  try {
    await workbook.xlsx.load(workbookBuffer);
  } catch {
    throw new ProductImportParseError(
      'Invalid import file',
      'The uploaded file must be a valid .xlsx workbook'
    );
  }

  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    throw new ProductImportParseError(
      'Invalid import file',
      'The uploaded workbook does not contain worksheets'
    );
  }

  const headerColumns = buildHeaderColumns(worksheet);
  const rows: ImportProductRowInput[] = [];
  const errors: ProductImportError[] = [];
  let totalRows = 0;

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || isEmptyImportRow(row, headerColumns)) {
      return;
    }

    totalRows += 1;

    const rawRow = {
      sku: valueForHeader(row, headerColumns, 'sku'),
      name: valueForHeader(row, headerColumns, 'name'),
      description: valueForHeader(row, headerColumns, 'description'),
      price: valueForHeader(row, headerColumns, 'price'),
      currency: valueForHeader(row, headerColumns, 'currency'),
      available: valueForHeader(row, headerColumns, 'available'),
      type: valueForHeader(row, headerColumns, 'type'),
      metadata: valueForHeader(row, headerColumns, 'metadata')
    };

    const parsed = importProductRowSchema.safeParse(rawRow);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        errors.push({
          row: rowNumber,
          field: issue.path.join('.') || undefined,
          sku: parseOptionalString(rawRow.sku),
          message: issue.message
        });
      }
      return;
    }

    rows.push({
      rowNumber,
      ...parsed.data
    });
  });

  if (totalRows === 0) {
    throw new ProductImportParseError(
      'Invalid import file',
      'The uploaded workbook does not contain product rows'
    );
  }

  return { totalRows, rows, errors };
};
