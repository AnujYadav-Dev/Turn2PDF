import type { OcrLine, OcrWord, Rect } from '../types';

export interface RawWord { text: string; box: Rect }
type Line = RawWord[];

const right = (r: Rect) => r.x + r.width;
const bottom = (r: Rect) => r.y + r.height;
function bounds(words: RawWord[]): Rect {
  const x = Math.min(...words.map((w) => w.box.x)), y = Math.min(...words.map((w) => w.box.y));
  return { x, y, width: Math.max(...words.map((w) => right(w.box))) - x, height: Math.max(...words.map((w) => bottom(w.box))) - y };
}
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;

/** Wide gaps in one line, as [from, to]. */
const gaps = (l: Line, min: number): [number, number][] =>
  l.slice(1).flatMap((w, i) => (w.box.x - right(l[i].box) >= min ? [[right(l[i].box), w.box.x] as [number, number]] : []));

/**
 * Recognition may join two columns into one long line. When three or more lines in a row share
 * a gap with real text on both sides, the left column is read first, then the right one.
 */
function splitColumns(lines: Line[], height: number): Line[] {
  const out: Line[] = [];
  for (let i = 0; i < lines.length; ) {
    let best: { end: number; at: number } | undefined;
    for (const [a, b] of gaps(lines[i], height * 1.2)) {
      let from = a, to = b, end = i + 1, both = 1;
      for (; end < lines.length; end++) {
        const l = lines[end], box = bounds(l);
        if (box.y < bounds(lines[end - 1]).y) break;
        const hit = gaps(l, height * 1.2).find(([c, d]) => Math.min(d, to) - Math.max(c, from) >= height * 0.9);
        if (hit) { from = Math.max(from, hit[0]); to = Math.min(to, hit[1]); both++; continue; }
        // A short last line may exist on one side only.
        if (right(box) <= from + height * 0.2 || box.x >= to - height * 0.2) continue;
        break;
      }
      const at = (from + to) / 2, run = lines.slice(i, end);
      const left = run.flatMap((l) => l.filter((w) => w.box.x < at)).length, all = run.flat().length;
      // Tables have few words per cell; columns of prose have several.
      if (both >= 3 && left / run.length >= 2.5 && (all - left) / run.length >= 2.5 && (!best || end > best.end)) best = { end, at };
    }
    if (!best) { out.push(lines[i++]); continue; }
    const { at, end } = best, run = lines.slice(i, end);
    const side = (keep: (w: RawWord) => boolean) => splitColumns(run.map((l) => l.filter(keep)).filter((l) => l.length), height);
    out.push(...side((w) => w.box.x < at), ...side((w) => w.box.x >= at));
    i = end;
  }
  return out;
}

/** Puts lines in reading order and groups them into paragraphs. */
export function arrange(input: Line[]): { words: OcrWord[]; lines: OcrLine[] } {
  const usable = input.filter((l) => l.length).map((l) => [...l].sort((a, b) => a.box.x - b.box.x));
  const height = median(usable.map((l) => bounds(l).height));
  const lines = splitColumns(usable, height);
  const boxes = lines.map(bounds);
  const steps = boxes.slice(1).map((b, i) => b.y - boxes[i].y).filter((d, i) => d > 0 && d < Math.max(boxes[i].height, height) * 3);
  const pitch = median(steps);
  let par = 0;
  const outLines: OcrLine[] = boxes.map((b, i) => {
    const p = boxes[i - 1];
    if (p) {
      const near = boxes.filter((o) => Math.min(right(o), right(b)) - Math.max(o.x, b.x) > 0);
      const edge = Math.max(...near.filter((o) => Math.abs(o.x - b.x) < height * 4).map(right));
      const width = edge - Math.min(p.x, b.x);
      const fresh = b.y < p.y // next column
        || b.y - p.y > pitch * 1.35 // extra space
        || Math.max(b.height, p.height) > Math.min(b.height, p.height) * 1.5 // heading
        || b.x - p.x > height * 1.1 // indented first line
        || right(p) < edge - width * 0.3; // the line before ended early
      if (fresh) par++;
    }
    return { box: b, par };
  });
  return { lines: outLines, words: lines.flatMap((l, line) => l.map((w) => ({ ...w, line }))) };
}

/** Readable text: one line per paragraph, with a blank line between. Words split by a hyphen are joined. */
export function paragraphs(words: OcrWord[], lines: OcrLine[]): string {
  let out = '';
  lines.forEach((l, i) => {
    const text = words.filter((w) => w.line === i).map((w) => w.text).join(' ');
    if (!i) out = text;
    else if (l.par === undefined) out += `\n${text}`; // pages saved by an older version
    else if (l.par !== lines[i - 1].par) out += `\n\n${text}`;
    else if (/\p{Ll}-$/u.test(out) && /^\p{Ll}/u.test(text)) out = out.slice(0, -1) + text;
    else out += ` ${text}`;
  });
  return out;
}
