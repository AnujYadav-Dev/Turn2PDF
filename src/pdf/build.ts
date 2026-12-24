import { PDFDocument, PDFName, type PDFRef } from 'pdf-lib';
import type { OcrResult } from '../types';
import { addTextFont, CHAR_WIDTH, encodeText } from './font';

/** One page image, ready for the PDF. `raw` is zlib data with PNG row filters. */
export type PageImage = { kind: 'jpeg'; bytes: Uint8Array } | { kind: 'raw'; bytes: Uint8Array };

export interface PdfPageInput {
  image: PageImage;
  width: number;
  height: number;
  /** Image pixels per CSS pixel; 96 CSS pixels make one inch. */
  scale: number;
  ocr?: OcrResult;
}

const n = (v: number) => String(Math.round(v * 1000) / 1000);

/** Invisible text, one operation per word, stretched to sit exactly on the printed word. */
export function textLayer(ocr: OcrResult, pageWidth: number, pageHeight: number): string {
  const sx = pageWidth / ocr.width, sy = pageHeight / ocr.height;
  const ops = ['BT', '3 Tr'];
  ocr.words.forEach((w, i) => {
    const line = ocr.lines[w.line].box;
    const size = Math.max(1, line.height * sy);
    const next = ocr.words[i + 1];
    const sameLine = next?.line === w.line && next.box.x > w.box.x;
    // The space after a word fills the gap, so selections look continuous.
    const text = w.text + ' ';
    const own = Math.max(0.5, w.box.width * sx);
    const space = sameLine ? Math.max(0, (next.box.x - w.box.x - w.box.width) * sx) : own / w.text.length;
    const stretch = ((own + space) / (text.length * CHAR_WIDTH * size)) * 100;
    ops.push(`/FbText ${n(size)} Tf`, `${n(stretch)} Tz`, `1 0 0 1 ${n(w.box.x * sx)} ${n(pageHeight - (line.y + line.height) * sy + size * 0.2)} Tm`, `${encodeText(text)} Tj`);
  });
  ops.push('ET');
  return ops.join('\n');
}

export async function buildPdf(title: string, count: number, page: (i: number) => Promise<PdfPageInput>, progress: (done: number) => void = () => {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title, { showInWindowTitleBar: true });
  doc.setProducer('Turn2PDF');
  doc.setCreator('Turn2PDF');
  const c = doc.context;
  let font: PDFRef | undefined;
  for (let i = 0; i < count; i++) {
    const p = await page(i);
    const width = (p.width / p.scale) * 0.75, height = (p.height / p.scale) * 0.75;
    const dict = { Type: 'XObject', Subtype: 'Image', Width: p.width, Height: p.height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 };
    const image = c.register(c.stream(p.image.bytes, p.image.kind === 'jpeg'
      ? { ...dict, Filter: 'DCTDecode' }
      : { ...dict, Filter: 'FlateDecode', DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: p.width } }));
    const sheet = doc.addPage([width, height]);
    sheet.node.setXObject(PDFName.of('FbImage'), image);
    let content = `q ${n(width)} 0 0 ${n(height)} 0 0 cm /FbImage Do Q`;
    if (p.ocr?.words.length) {
      font ??= addTextFont(doc);
      sheet.node.setFontDictionary(PDFName.of('FbText'), font);
      content += `\n${textLayer(p.ocr, width, height)}`;
    }
    sheet.node.set(PDFName.of('Contents'), c.register(c.flateStream(content)));
    progress(i + 1);
  }
  return doc.save({ addDefaultPage: false });
}
