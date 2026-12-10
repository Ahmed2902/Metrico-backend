/**
 * Table exports (AHM-217). Pure: columns and rows go in, CSV text or an XLSX file comes out.
 *
 *  - A missing value is written as text ("Unknown"), never as 0 or a blank that looks like zero. A column whose blank is
 *    meaningful (a cancel reason on an order that was not cancelled) says so with `blank`.
 *  - Dates are written in the store's own time zone, as text, so a spreadsheet cannot shift them.
 *  - CSV text that could be read as a formula (starts with = + - @) is prefixed with an apostrophe.
 *  - Customer personal data is not a column of any dataset; the dataset definitions are the allow-list.
 */
import { deflateRawSync } from 'node:zlib';

export type Cell = string | number | boolean | null | undefined | Date;
export interface Column<Row> {
  header: string;
  value: (row: Row) => Cell;
  /** Written for a missing value. Default "Unknown". */
  blank?: string;
  /** Numbers stay numbers in Excel; everything else is text. */
  kind?: 'text' | 'number';
  width?: number;
}

export const UNKNOWN = 'Unknown';

/** 2026-03-03 14:05 in the store's time zone. */
export function localDateTime(value: Date, timeZone: string): string {
  const parts = new Map(
    new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(value)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, p.value]),
  );
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')} ${parts.get('hour')}:${parts.get('minute')}`;
}

/** One cell as exported: text or a finite number. Anything missing becomes the column's blank text. */
export function toCell<Row>(column: Column<Row>, row: Row, timeZone: string): string | number {
  const raw = column.value(row);
  const blank = column.blank ?? UNKNOWN;
  if (raw === null || raw === undefined || raw === '') return blank;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? blank : localDateTime(raw, timeZone);
  if (typeof raw === 'boolean') return raw ? 'Yes' : 'No';
  if (column.kind === 'number') {
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(n) ? n : blank;
  }
  return typeof raw === 'number' ? (Number.isFinite(raw) ? raw : blank) : raw;
}

const FORMULA_START = /^[=+\-@\t\r]/;
export function csvField(cell: string | number): string {
  let text = String(cell);
  if (typeof cell === 'string' && FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** UTF-8 byte order mark so Excel opens Arabic and other non-Latin text correctly. */
export const CSV_BOM = '﻿';
export const csvLine = (cells: ReadonlyArray<string | number>) => `${cells.map(csvField).join(',')}\r\n`;
export const csvHeader = <Row>(columns: ReadonlyArray<Column<Row>>) => CSV_BOM + csvLine(columns.map((c) => c.header));
export const csvRows = <Row>(columns: ReadonlyArray<Column<Row>>, rows: ReadonlyArray<Row>, timeZone: string) =>
  rows.map((row) => csvLine(columns.map((c) => toCell(c, row, timeZone)))).join('');

// ---------------------------------------------------------------------------------------------------------------------
// XLSX: the smallest valid workbook (one sheet, inline strings, bold frozen header row), written as a zip.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
export function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Characters XML 1.0 cannot carry are dropped. */
function xmlSafe(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    const allowed = code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;
    if (allowed) out += ch;
  }
  return out;
}
const xmlText = (value: string) => xmlSafe(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function columnLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

export function sheetName(name: string): string {
  const clean = name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31);
  return clean || 'Export';
}

function zip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const compressed = deflateRawSync(file.data);
    const crc = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, compressed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(0, 12);
    entry.writeUInt16LE(0x21, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(file.data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuffer, end]);
}

export function buildXlsx<Row>(title: string, columns: ReadonlyArray<Column<Row>>, rows: ReadonlyArray<Row>, timeZone: string): Buffer {
  const cellXml = (ref: string, cell: string | number, style: number, numeric: boolean) =>
    numeric && typeof cell === 'number' ? `<c r="${ref}" s="${style}"><v>${cell}</v></c>` : `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(String(cell))}</t></is></c>`;
  const lines: string[] = [];
  lines.push(`<row r="1">${columns.map((c, i) => cellXml(`${columnLetter(i)}1`, c.header, 1, false)).join('')}</row>`);
  rows.forEach((row, r) => {
    const cells = columns.map((c, i) => cellXml(`${columnLetter(i)}${r + 2}`, toCell(c, row, timeZone), 0, c.kind === 'number'));
    lines.push(`<row r="${r + 2}">${cells.join('')}</row>`);
  });
  const widths = columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? Math.min(40, Math.max(12, c.header.length + 2))}" customWidth="1"/>`).join('');
  const lastRef = `${columnLetter(Math.max(columns.length - 1, 0))}${rows.length + 1}`;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastRef}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${lines.join('')}</sheetData></worksheet>`;
  const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`;
  return zip([
    { name: '[Content_Types].xml', data: Buffer.from(xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>')) },
    { name: '_rels/.rels', data: Buffer.from(xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')) },
    { name: 'xl/workbook.xml', data: Buffer.from(xml(`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlText(sheetName(title))}" sheetId="1" r:id="rId1"/></sheets></workbook>`)) },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')) },
    { name: 'xl/styles.xml', data: Buffer.from(xml('<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>')) },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet) },
  ]);
}
