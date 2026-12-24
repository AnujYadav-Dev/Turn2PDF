import { PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, type PDFRef } from 'pdf-lib';

/** Every invisible character is half an em wide. */
export const CHAR_WIDTH = 0.5;

/** A minimal TrueType font with two empty glyphs. Nothing in it can be drawn. */
export function emptyFont(): Uint8Array {
  const u16 = (...v: number[]) => v.flatMap((n) => [(n >> 8) & 255, n & 255]);
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const tables: [string, number[]][] = [
    ['cmap', [...u16(0, 1, 3, 1), ...u32(12), ...u16(4, 24, 0, 2, 2, 0, 0, 0xffff, 0, 0xffff, 1, 0)]],
    ['glyf', [0, 0, 0, 0]],
    ['head', [...u32(0x10000), ...u32(0x10000), ...u32(0), ...u32(0x5f0f3cf5), ...u16(0, 1000), ...Array(16).fill(0), ...u16(0, 0, 500, 1000, 0, 8, 2, 0, 0)]],
    ['hhea', [...u32(0x10000), ...u16(800, 0xff38, 0, 500, 0, 0, 500, 1, 0, 0, 0, 0, 0, 0, 0, 2)]],
    ['hmtx', u16(500, 0, 500, 0)],
    ['loca', u16(0, 0, 0)],
    ['maxp', [...u32(0x10000), ...u16(2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)]],
    ['name', u16(0, 0, 6)],
    ['post', [...u32(0x30000), ...Array(28).fill(0)]],
  ];
  const sum = (b: number[]) => { let s = 0; for (let i = 0; i < b.length; i += 4) s = (s + (((b[i] << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0)) >>> 0; return s; };
  const pad = (b: number[]) => [...b, ...Array((4 - (b.length % 4)) % 4).fill(0)];
  let offset = 12 + tables.length * 16;
  const directory: number[] = [], body: number[] = [];
  let headAt = 0;
  for (const [tag, bytes] of tables) {
    if (tag === 'head') headAt = offset;
    directory.push(...[...tag].map((c) => c.charCodeAt(0)), ...u32(sum(bytes)), ...u32(offset), ...u32(bytes.length));
    const p = pad(bytes);
    body.push(...p); offset += p.length;
  }
  const file = [...u32(0x10000), ...u16(tables.length, 128, 3, tables.length * 16 - 128), ...directory, ...body];
  const adjust = u32((0xb1b0afba - sum(file)) >>> 0);
  file.splice(headAt + 8, 4, ...adjust);
  return new Uint8Array(file);
}

const TO_UNICODE = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
1 beginbfrange
<0000> <FFFF> <0000>
endbfrange
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;

/** One font for every script: each code is simply the Unicode value of the character. */
export function addTextFont(doc: PDFDocument): PDFRef {
  const c = doc.context;
  const ttf = emptyFont();
  const file = c.register(c.flateStream(ttf, { Length1: ttf.length }));
  const map = new Uint8Array(65536 * 2);
  for (let i = 1; i < map.length; i += 2) map[i] = 1;
  const descriptor = c.register(c.obj({
    Type: 'FontDescriptor', FontName: 'InvisibleText', Flags: 5, FontBBox: [0, 0, 500, 1000],
    ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 800, StemV: 80, FontFile2: file,
  }));
  const cid = c.obj({
    Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'InvisibleText', FontDescriptor: descriptor, DW: 500,
    CIDToGIDMap: c.register(c.flateStream(map)),
  });
  cid.set(PDFName.of('CIDSystemInfo'), c.obj({ Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: PDFNumber.of(0) }));
  return c.register(c.obj({
    Type: 'Font', Subtype: 'Type0', BaseFont: 'InvisibleText', Encoding: 'Identity-H',
    DescendantFonts: [c.register(cid)], ToUnicode: c.register(c.flateStream(TO_UNICODE)),
  }));
}

export function encodeText(text: string): string {
  let hex = '';
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, '0');
  return PDFHexString.of(hex).toString();
}
