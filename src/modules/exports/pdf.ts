/**
 * A small PDF writer for report snapshots (AHM-217). Built-in Helvetica only, so no font files and no dependency.
 * Text is Latin; anything else is written as "?" rather than dropped silently. Pages are A4 with a footer on every page.
 */
import { deflateSync } from 'node:zlib';

const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

export type RGB = [number, number, number];
export const INK: RGB = [0.09, 0.09, 0.11];
export const MUTED: RGB = [0.42, 0.44, 0.5];
export const ACCENT: RGB = [0.37, 0.42, 0.82];
export const GOOD: RGB = [0.13, 0.55, 0.36];
export const WARN: RGB = [0.78, 0.5, 0.05];
export const BAD: RGB = [0.75, 0.2, 0.2];

const PAGE = { width: 595, height: 842, margin: 50, footer: 34 };

/** Latin text only: curly punctuation is straightened, everything else outside ASCII becomes "?". */
export function pdfText(value: string): string {
  return value
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—·•]/g, '-')
    .replace(/…/g, '...')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '?');
}

export function textWidth(text: string, size: number, bold = false): number {
  let units = 0;
  for (const ch of text) units += WIDTHS[ch.charCodeAt(0) - 32] ?? 556;
  return (units / 1000) * size * (bold ? 1.06 : 1);
}

export function wrap(text: string, maxWidth: number, size: number, bold = false): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of pdfText(text).split(' ')) {
    let piece = word;
    // A single word wider than the line is broken so it never runs off the page.
    while (textWidth(piece, size, bold) > maxWidth && piece.length > 1) {
      let cut = piece.length - 1;
      while (cut > 1 && textWidth(piece.slice(0, cut), size, bold) > maxWidth) cut--;
      if (line) {
        out.push(line);
        line = '';
      }
      out.push(piece.slice(0, cut));
      piece = piece.slice(cut);
    }
    const candidate = line ? `${line} ${piece}` : piece;
    if (line && textWidth(candidate, size, bold) > maxWidth) {
      out.push(line);
      line = piece;
    } else line = candidate;
  }
  if (line || out.length === 0) out.push(line);
  return out;
}

const escapePdf = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const fixed = (n: number) => (Math.round(n * 100) / 100).toString();
const color = (c: RGB) => c.map(fixed).join(' ');

export interface TextOptions {
  size?: number;
  bold?: boolean;
  color?: RGB;
  indent?: number;
  gapAfter?: number;
}

export class PdfDocument {
  private pages: string[][] = [[]];
  private y: number = PAGE.height - PAGE.margin;
  constructor(private readonly footerText: string) {}

  get contentWidth() {
    return PAGE.width - PAGE.margin * 2;
  }
  get pageCount() {
    return this.pages.length;
  }

  private ensure(height: number) {
    if (this.y - height < PAGE.margin + PAGE.footer) this.newPage();
  }
  newPage() {
    this.pages.push([]);
    this.y = PAGE.height - PAGE.margin;
  }
  space(points: number) {
    this.y -= points;
  }
  private op(line: string) {
    this.pages[this.pages.length - 1]!.push(line);
  }

  text(value: string, options: TextOptions = {}) {
    const size = options.size ?? 10;
    const lineHeight = size * 1.35;
    const indent = options.indent ?? 0;
    for (const line of wrap(value, this.contentWidth - indent, size, options.bold)) {
      this.ensure(lineHeight);
      this.y -= lineHeight;
      this.op(`BT /${options.bold ? 'F2' : 'F1'} ${size} Tf ${color(options.color ?? INK)} rg ${fixed(PAGE.margin + indent)} ${fixed(this.y)} Td (${escapePdf(line)}) Tj ET`);
    }
    this.y -= options.gapAfter ?? 0;
  }

  /** Label in muted text, value in ink, on one line when it fits. */
  field(label: string, value: string, indent = 0, size = 9.5) {
    const labelText = `${pdfText(label)}: `;
    const labelWidth = textWidth(labelText, size, true);
    const lines = wrap(value, this.contentWidth - indent - labelWidth, size);
    const lineHeight = size * 1.35;
    lines.forEach((line, i) => {
      this.ensure(lineHeight);
      this.y -= lineHeight;
      const x = PAGE.margin + indent;
      if (i === 0) this.op(`BT /F2 ${size} Tf ${color(MUTED)} rg ${fixed(x)} ${fixed(this.y)} Td (${escapePdf(labelText)}) Tj ET`);
      this.op(`BT /F1 ${size} Tf ${color(INK)} rg ${fixed(x + labelWidth)} ${fixed(this.y)} Td (${escapePdf(line)}) Tj ET`);
    });
  }

  /** A label on the left and right-aligned cells. A long label wraps; the cells stay on its first line. */
  row(label: string, cells: string[], options: { bold?: boolean; color?: RGB; size?: number; /** The same width for every cell. */ width?: number } = {}) {
    const size = options.size ?? 9.5;
    const lineHeight = size * 1.5;
    const widths = cells.map((_, i) => options.width ?? [105, 90, 130][i] ?? 90);
    const labelWidth = this.contentWidth - widths.reduce((a, b) => a + b, 0);
    const font = options.bold ? 'F2' : 'F1';
    const put = (x: number, value: string) => this.op(`BT /${font} ${size} Tf ${color(options.color ?? INK)} rg ${fixed(x)} ${fixed(this.y)} Td (${escapePdf(value)}) Tj ET`);
    const lines = label ? wrap(label, labelWidth - 6, size, options.bold) : [''];
    this.ensure(lineHeight * lines.length);
    lines.forEach((line, n) => {
      this.y -= lineHeight;
      put(PAGE.margin, line);
      if (n > 0) return;
      let right = PAGE.margin + labelWidth;
      cells.forEach((cell, i) => {
        right += widths[i]!;
        const value = pdfText(cell);
        // Digits and signs are as wide in bold as in regular, so a bold total lines up with the lines above it.
        put(right - textWidth(value, size, options.bold && /[A-Za-z]/.test(value)), value);
      });
    });
  }

  rule(c: RGB = [0.88, 0.89, 0.92]) {
    this.ensure(8);
    this.y -= 4;
    this.op(`${color(c)} RG 0.6 w ${PAGE.margin} ${fixed(this.y)} m ${PAGE.width - PAGE.margin} ${fixed(this.y)} l S`);
    this.y -= 4;
  }

  /** A filled pill with white text, for the completeness status. */
  badge(label: string, fill: RGB) {
    const size = 9;
    const text = pdfText(label).toUpperCase();
    const width = textWidth(text, size, true) + 16;
    this.ensure(22);
    this.y -= 18;
    this.op(`${color(fill)} rg ${PAGE.margin} ${fixed(this.y - 4)} ${fixed(width)} 16 re f`);
    this.op(`BT /F2 ${size} Tf 1 1 1 rg ${fixed(PAGE.margin + 8)} ${fixed(this.y)} Td (${escapePdf(text)}) Tj ET`);
    this.y -= 6;
  }

  build(): Buffer {
    const total = this.pages.length;
    const objects: Buffer[] = [];
    const add = (body: string | Buffer) => objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'));
    // 1 catalog, 2 pages, 3 and 4 fonts, then a content stream and a page for each page.
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add(`<< /Type /Pages /Kids [${this.pages.map((_, i) => `${5 + i * 2 + 1} 0 R`).join(' ')}] /Count ${total} >>`);
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    this.pages.forEach((ops, i) => {
      const footer = `BT /F1 8 Tf ${color(MUTED)} rg ${PAGE.margin} 36 Td (${escapePdf(pdfText(`${this.footerText}  |  Page ${i + 1} of ${total}`))}) Tj ET`;
      const stream = deflateSync(Buffer.from([...ops, footer].join('\n'), 'latin1'));
      add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), stream, Buffer.from('\nendstream', 'latin1')]));
      add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`);
    });
    const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    const offsets: number[] = [];
    let position = chunks[0]!.length;
    objects.forEach((body, i) => {
      offsets.push(position);
      const wrapped = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), body, Buffer.from('\nendobj\n', 'latin1')]);
      chunks.push(wrapped);
      position += wrapped.length;
    });
    const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(chunks);
  }
}
