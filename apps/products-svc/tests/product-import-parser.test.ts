import { Buffer } from 'node:buffer';

import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { parseProductImportWorkbook } from '../src/modules/products/product-import-parser';

const headers = ['sku', 'name', 'description', 'price', 'currency', 'available', 'type', 'metadata'];

const buildWorkbookBuffer = async (rows: unknown[][]): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Products');

  worksheet.addRow(headers);
  for (const row of rows) {
    worksheet.addRow(row);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
};

describe('parseProductImportWorkbook', () => {
  it('parses valid product rows from xlsx buffers', async () => {
    const buffer = await buildWorkbookBuffer([
      ['SKU-1', 'Product 1', 'Description', '12,50', 'pyg', 'si', 'product', '{"category":"food"}']
    ]);

    const result = await parseProductImportWorkbook(buffer);

    expect(result).toEqual({
      totalRows: 1,
      errors: [],
      rows: [
        {
          rowNumber: 2,
          sku: 'SKU-1',
          name: 'Product 1',
          description: 'Description',
          price: 12.5,
          currency: 'PYG',
          available: true,
          type: 'PRODUCT',
          metadata: { category: 'food' }
        }
      ]
    });
  });

  it('accepts blank SKUs and keeps other invalid rows out of the parsed row list', async () => {
    const buffer = await buildWorkbookBuffer([
      ['', 'No SKU', '', 10, 'PYG', true, 'PRODUCT', ''],
      ['SKU-2', 'Product 2', '', -1, 'PYG', true, 'PRODUCT', '']
    ]);

    const result = await parseProductImportWorkbook(buffer);

    expect(result.totalRows).toBe(2);
    expect(result.rows).toEqual([
      {
        rowNumber: 2,
        sku: undefined,
        name: 'No SKU',
        description: undefined,
        price: 10,
        currency: 'PYG',
        available: true,
        type: 'PRODUCT',
        metadata: undefined
      }
    ]);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 3, field: 'price' })
      ])
    );
  });
});
