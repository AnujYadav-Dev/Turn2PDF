import { arrange, paragraphs } from '../ocr/layout';
import type { OcrResult, Rect } from '../types';

export type Block = { kind: 'text'; text: string; level: 0 | 1 | 2 } | { kind: 'picture'; rect: Rect };

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;

/** Usual height of a printed line in this book. */
export const bodyHeight = (pages: (OcrResult | undefined)[]) => median(pages.flatMap((p) => p?.lines.map((l) => l.box.height) ?? []));

/** Paragraphs, headings and pictures of one page in reading order. */
export function pageBlocks(ocr: OcrResult | undefined, figures: Rect[], body: number): Block[] {
  let words = ocr?.words ?? [], lines = ocr?.lines ?? [];
  // Pages saved by version 1.0 have no paragraphs yet.
  if (lines.some((l) => l.par === undefined)) ({ words, lines } = arrange(lines.map((_, i) => words.filter((w) => w.line === i))));
  const groups: { from: number; to: number }[] = [];
  lines.forEach((l, i) => { if (i && l.par === lines[i - 1].par) groups[groups.length - 1].to = i; else groups.push({ from: i, to: i }); });
  const blocks = groups.map(({ from, to }) => {
    const own = lines.slice(from, to + 1);
    const text = paragraphs(words.filter((w) => w.line >= from && w.line <= to).map((w) => ({ ...w, line: w.line - from })), own);
    const size = median(own.map((l) => l.box.height)) / (body || 1);
    const heading = own.length <= 3 && text.length <= 120 && /\p{L}/u.test(text);
    return { block: { kind: 'text', text, level: heading && size >= 1.9 ? 1 : heading && size >= 1.4 ? 2 : 0 } as Block, box: own[0].box };
  });
  const out: Block[] = blocks.map((b) => b.block);
  // Each picture goes before the first text below it in the same column.
  for (const f of [...figures].reverse()) {
    const i = blocks.findIndex(({ box }) => box.y >= f.y + f.height / 2 && box.x < f.x + f.width && box.x + box.width > f.x);
    const last = blocks.findLastIndex(({ box }) => box.y < f.y + f.height / 2 && box.x < f.x + f.width && box.x + box.width > f.x);
    const anchor = i >= 0 ? out.indexOf(blocks[i].block) : last >= 0 ? out.indexOf(blocks[last].block) + 1 : out.length;
    out.splice(anchor, 0, { kind: 'picture', rect: f });
  }
  return out;
}
