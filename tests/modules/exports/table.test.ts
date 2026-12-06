import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { buildXlsx, columnLetter, crc32, csvField, csvHeader, csvRows, localDateTime, sheetName, toCell, type Column } from '../../../src/modules/exports/table.js';

interface Row {
  name: string | null;
  total: string | null;
  when: Date | null;
  test: boolean;
}
const columns: Column<Row>[] = [
  { header: 'Name', value: (r) => r.name },
  { header: 'Total', kind: 'number', value: (r) => r.total },
  { header: 'When', value: (r) => r.when },
  { header: 'Test', value: (r) => r.test },
  { header: 'Reason', value: () => null, blank: '' },
];

describe('cells', () => {
  it('writes a missing value as Unknown, never 0 or a bare blank', () => {
    expect(toCell(columns[0]!, { name: null, total: null, when: null, test: false }, 'UTC')).toBe('Unknown');
    expect(toCell(columns[1]!, { name: 'x', total: null, when: null, test: false }, 'UTC')).toBe('Unknown');
    expect(toCell(columns[1]!, { name: 'x', total: 'abc', when: null, test: false }, 'UTC')).toBe('Unknown');
    expect(toCell(columns[4]!, { name: 'x', total: '1', when: null, test: false }, 'UTC')).toBe('');
  });
  it('keeps a real zero as 0', () => {
    expect(toCell(columns[1]!, { name: 'x', total: '0', when: null, test: false }, 'UTC')).toBe(0);
  });
  it('writes dates in the store time zone, not UTC', () => {
    const instant = new Date('2026-03-03T22:30:00Z');
    expect(localDateTime(instant, 'Africa/Cairo')).toBe('2026-03-04 00:30');
    expect(localDateTime(instant, 'UTC')).toBe('2026-03-03 22:30');
  });
  it('writes booleans as Yes and No', () => {
    expect(toCell(columns[3]!, { name: 'x', total: null, when: null, test: true }, 'UTC')).toBe('Yes');
  });
});

describe('CSV', () => {
  it('quotes commas, quotes and new lines', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
  });
  it('neutralises text that a spreadsheet would run as a formula, but not numbers', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('+1')).toBe("'+1");
    expect(csvField('-cmd')).toBe("'-cmd");
    expect(csvField('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvField(-5)).toBe('-5');
  });
  it('starts with a byte order mark and ends every line with CRLF', () => {
    const header = csvHeader(columns);
    expect(header.startsWith('﻿Name,Total')).toBe(true);
    const body = csvRows(columns, [{ name: 'Ahmed, Cairo', total: '10.5', when: new Date('2026-03-03T10:00:00Z'), test: false }], 'Africa/Cairo');
    expect(body).toBe('"Ahmed, Cairo",10.5,2026-03-03 12:00,No,\r\n');
  });
});

/** Reads the zip central directory back, checking every CRC, so the workbook is known to be well formed. */
function readZip(buffer: Buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(end + 10);
  let cursor = buffer.readUInt32LE(end + 16);
  const files: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    expect(buffer.readUInt32LE(cursor)).toBe(0x02014b50);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const offset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString();
    const localName = buffer.readUInt16LE(offset + 26);
    const start = offset + 30 + localName;
    const data = inflateRawSync(buffer.subarray(start, start + compressed));
    expect(crc32(data)).toBe(crc);
    files[name] = data.toString();
    cursor += 46 + nameLength;
  }
  return files;
}

describe('XLSX', () => {
  const rows: Row[] = [
    { name: 'A & B <x>', total: '12.5', when: new Date('2026-03-03T10:00:00Z'), test: false },
    { name: null, total: null, when: null, test: true },
  ];
  const files = readZip(buildXlsx('Orders', columns, rows, 'Africa/Cairo'));

  it('has the parts Excel needs', () => {
    expect(Object.keys(files).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
    expect(files['xl/workbook.xml']).toContain('name="Orders"');
  });
  it('keeps numbers as numbers, text as escaped text, and missing values as Unknown', () => {
    const sheet = files['xl/worksheets/sheet1.xml']!;
    expect(sheet).toContain('<v>12.5</v>');
    expect(sheet).toContain('A &amp; B &lt;x&gt;');
    expect(sheet).toContain('>Unknown<');
    expect(sheet).toContain('<dimension ref="A1:E3"/>');
    expect(sheet.match(/<row /g)).toHaveLength(3);
  });
  it('names columns and sheets safely', () => {
    expect(columnLetter(0)).toBe('A');
    expect(columnLetter(25)).toBe('Z');
    expect(columnLetter(26)).toBe('AA');
    expect(sheetName('a/b:c*?')).not.toMatch(/[\\/?*[\]:]/);
    expect(sheetName('x'.repeat(50))).toHaveLength(31);
  });
});
