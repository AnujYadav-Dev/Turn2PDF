import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { SearchState } from '../types';

export interface Picture { jpeg: Uint8Array; width: number; height: number; /** Image pixels per CSS pixel. */ scale: number; alt: string }
export type DocxBlock = { kind: 'text'; text: string; level: 0 | 1 | 2 } | { kind: 'picture'; picture: Picture };
export interface DocxPage { label: string; blocks: DocxBlock[] }

const LOCALE: Record<string, string> = { eng: 'en-US', hin: 'hi-IN', fra: 'fr-FR', deu: 'de-DE', spa: 'es-ES' };
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org';
// A4 with 2 cm margins. Pictures use English Metric Units: 9525 per CSS pixel.
const PAGE = { w: 11906, h: 16838, margin: 1134 };
const MAX = { w: (PAGE.w - 2 * PAGE.margin) * 635, h: (PAGE.h - 2 * PAGE.margin) * 635 * 0.94 };

// Characters that XML does not allow are removed.
// eslint-disable-next-line no-control-regex
const esc = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

function drawing(p: Picture, id: number): string {
  const px = 9525 / p.scale, fit = Math.min(1, MAX.w / (p.width * px), MAX.h / (p.height * px));
  const cx = Math.round(p.width * px * fit), cy = Math.round(p.height * px * fit);
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Picture ${id}" descr="${esc(p.alt)}"/>`
    + `<a:graphic><a:graphicData uri="${NS}/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="img${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

function styles(language: string): string {
  const locale = LOCALE[language] ?? 'en-US';
  const lang = locale === 'hi-IN' ? 'w:val="en-US" w:bidi="hi-IN"' : `w:val="${locale}"`;
  const size = (n: number) => `<w:sz w:val="${n}"/><w:szCs w:val="${n}"/>`;
  const heading = (n: number, sz: number) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:bCs/>${size(sz)}</w:rPr></w:style>`;
  return `${HEAD}<w:styles xmlns:w="${NS}/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Nirmala UI"/>${size(22)}<w:lang ${lang}/></w:rPr></w:rPrDefault>`
    + '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${heading(1, 36)}${heading(2, 28)}</w:styles>`;
}

/** Builds an editable Word document. Every book page starts on a new page and carries a bookmark. */
export function buildDocx(title: string, language: string, pages: DocxPage[]): Uint8Array {
  const media: Zippable = {}, rels: string[] = [];
  let id = 0;
  const body = pages.map((page, n) => {
    const blocks: DocxBlock[] = page.blocks.length ? page.blocks : [{ kind: 'text', text: '', level: 0 }];
    return blocks.map((b, i) => {
      const props = (b.kind === 'text' && b.level ? `<w:pStyle w:val="Heading${b.level}"/>` : '') + (i === 0 && n > 0 ? '<w:pageBreakBefore/>' : '');
      const mark = i === 0 ? `<w:bookmarkStart w:id="${n}" w:name="book_page_${n + 1}"/><w:bookmarkEnd w:id="${n}"/>` : '';
      let run: string;
      if (b.kind === 'picture') {
        id++;
        media[`word/media/img${id}.jpg`] = [b.picture.jpeg, { level: 0 }];
        rels.push(`<Relationship Id="img${id}" Type="${NS}/officeDocument/2006/relationships/image" Target="media/img${id}.jpg"/>`);
        run = drawing(b.picture, id);
      } else run = b.text ? `<w:r><w:t xml:space="preserve">${esc(b.text)}</w:t></w:r>` : '';
      return `<w:p>${props && `<w:pPr>${props}</w:pPr>`}${mark}${run}</w:p>`;
    }).join('');
  }).join('');
  const R = `${NS}/package/2006/relationships`;
  return zipSync({
    '[Content_Types].xml': strToU8(`${HEAD}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`),
    '_rels/.rels': strToU8(`${HEAD}<Relationships xmlns="${R}"><Relationship Id="doc" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="core" Type="${R}/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`),
    'docProps/core.xml': strToU8(`${HEAD}<cp:coreProperties xmlns:cp="${NS}/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title></cp:coreProperties>`),
    'word/styles.xml': strToU8(styles(language)),
    // Version 15 keeps Word out of its compatibility mode.
    'word/settings.xml': strToU8(`${HEAD}<w:settings xmlns:w="${NS}/wordprocessingml/2006/main"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`),
    'word/_rels/document.xml.rels': strToU8(`${HEAD}<Relationships xmlns="${R}"><Relationship Id="styles" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="settings" Type="${NS}/officeDocument/2006/relationships/settings" Target="settings.xml"/>${rels.join('')}</Relationships>`),
    'word/document.xml': strToU8(`${HEAD}<w:document xmlns:w="${NS}/wordprocessingml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships" xmlns:wp="${NS}/drawingml/2006/wordprocessingDrawing" xmlns:a="${NS}/drawingml/2006/main" xmlns:pic="${NS}/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}"/><w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.margin}" w:bottom="${PAGE.margin}" w:left="${PAGE.margin}" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`),
    ...media,
  }, { level: 6 });
}

// Hyphens at line ends are joined, so they are not compared.
const letters = (s: string) => s.normalize('NFC').replace(/[\s\u0000-\u001f-]+/g, '');

export interface WordCheck { state: SearchState; failedPages: string[] }

/** Reopens the finished file and compares every page with the recognized words, in any order. */
export function verifyDocx(file: Uint8Array, expected: { label: string; words: string[]; failed: boolean }[]): WordCheck {
  const parts = unzipSync(file);
  const xml = strFromU8(parts['word/document.xml']);
  for (const [, name] of xml.matchAll(/r:embed="(img\d+)"/g)) if (!parts[`word/media/${name}.jpg`]?.length) throw new Error('A picture is missing in the Word file.');
  const pages = xml.split(/<w:bookmarkStart [^>]*>/).slice(1);
  if (pages.length !== expected.length) throw new Error(`The Word file has ${pages.length} pages instead of ${expected.length}.`);
  const failedPages: string[] = [];
  let good = 0;
  expected.forEach((want, i) => {
    if (want.failed) { failedPages.push(want.label); return; }
    const a = letters(want.words.join(''));
    if (!a) return;
    const b = letters([...pages[i].matchAll(/<w:t [^>]*>([^<]*)<\/w:t>/g)].map((m) => unesc(m[1])).join(''));
    const sort = (s: string) => [...s].sort().join('');
    if (sort(a) === sort(b)) good++; else failedPages.push(want.label);
  });
  return { state: good === 0 ? 'none' : failedPages.length ? 'partial' : 'searchable', failedPages };
}
