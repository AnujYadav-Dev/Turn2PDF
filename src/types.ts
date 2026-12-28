export interface Rect { x: number; y: number; width: number; height: number }

export interface Viewport { width: number; height: number; dpr: number }

/** A page region in CSS pixels, with the viewport it was selected in. */
export interface Area { rect: Rect; viewport: Viewport }

export type Direction = 'next' | 'prev';
export type NavMethod = 'element' | 'point' | 'key' | 'manual';

/** Everything needed to find a navigation control again. */
export interface Control {
  frameUrl: string;
  /** CSS selectors from the document down through open shadow roots. */
  selector: string[];
  tag: string;
  label: string;
  /** Click point inside the frame, in CSS pixels. */
  point: { x: number; y: number };
  size: { width: number; height: number };
  /** Position in the top page, when the frame allows reading it. */
  box?: Rect;
}

export interface NavConfig { method: NavMethod; next?: Control; prev?: Control }

export type SpeedPreset = 'fast' | 'normal' | 'slow' | 'verySlow' | 'custom';
/** All values in milliseconds. */
export interface WaitTimes { delay: number; steady: number; max: number }

export type Quality = 'best' | 'high' | 'small';
export type Format = 'pdf' | 'docx';
export type Rotation = 0 | 90 | 180 | 270;

export interface Settings {
  startPage: number;
  totalPages: number;
  /** Capture until the user finishes; totalPages is not used. */
  openEnded?: boolean;
  view: 'single' | 'spread';
  /** Position of the split between the two pages, 0 to 1. */
  splitAt: number;
  /** The user moved the split, so it is not adjusted automatically. */
  splitFixed?: boolean;
  coverPresses: number;
  speed: SpeedPreset;
  wait: WaitTimes;
  language: string;
  quality: Quality;
  /** File saved when the book is done. Projects from before version 1.2 do not have it and use PDF. */
  format?: Format;
  rotation: Rotation;
}

export type ProjectStatus = 'draft' | 'ready' | 'capturing' | 'paused' | 'processing' | 'complete';

export interface Project {
  id: string;
  name: string;
  origin: string;
  url: string;
  status: ProjectStatus;
  rightsConfirmedAt: number;
  hasCover: boolean;
  cover?: Area;
  area?: Area;
  nav: NavConfig;
  settings: Settings;
  /** Wizard step reached, 0 to 5. */
  step: number;
  completed: number;
  coverDone: boolean;
  /** Confirmed cover, starting page and last saved screen, uncropped by rotation or split. */
  coverScreen?: Blob;
  startScreen?: Blob;
  lastScreen?: Blob;
  nextPreview?: Blob;
  prevPreview?: Blob;
  navTested?: boolean;
  createdAt: number;
  updatedAt: number;
}

export type PageFlag = 'repeated' | 'blank' | 'unsteady' | 'images';

export interface OcrWord { text: string; box: Rect; line: number }
/** par numbers the paragraph; pages saved by version 1.0 do not have it. */
export interface OcrLine { box: Rect; par?: number }
export interface OcrResult { width: number; height: number; words: OcrWord[]; lines: OcrLine[]; confidence: number;
  /** Share of words with a low score, 0 to 1. */
  doubt?: number }

/** index is -1 for the cover, then 0, 1, 2… in book order. */
export interface PageRecord {
  projectId: string;
  index: number;
  label: string;
  image: Blob;
  width: number;
  height: number;
  /** Image pixels per CSS pixel, used for the PDF page size. */
  scale: number;
  flags: PageFlag[];
  /** Which half of a spread this page came from. */
  half?: 0 | 1;
  /** Changes with every new image, so late OCR results never land on a different image. */
  stamp?: string;
  ocr: 'pending' | 'done' | 'failed';
  ocrResult?: OcrResult;
}

export type SearchState = 'searchable' | 'partial' | 'none';
export interface Verification { state: SearchState; pageCount: number; failedPages: string[]; textlessPages: string[] }

/** The Word file made from the same pages. The file itself is in the Downloads folder. */
export interface WordRecord { state: SearchState; failedPages: string[]; size: number; downloadId?: number; path?: string }

export interface PdfRecord {
  projectId: string;
  blob: Blob;
  size: number;
  pages: number;
  partial: boolean;
  verification: Verification;
  downloadId?: number;
  path?: string;
  createdAt: number;
  word?: WordRecord;
}

export interface SiteSetup { origin: string; area?: Area; nav: NavConfig; settings: Settings; savedAt: number }

export const SPEEDS: Record<Exclude<SpeedPreset, 'custom'>, WaitTimes> = {
  fast: { delay: 500, steady: 600, max: 10_000 },
  normal: { delay: 1000, steady: 1200, max: 20_000 },
  slow: { delay: 3000, steady: 2000, max: 45_000 },
  verySlow: { delay: 6000, steady: 3000, max: 90_000 },
};

export const defaultSettings = (): Settings => ({
  startPage: 1, totalPages: 0, view: 'single', splitAt: 0.5, coverPresses: 1,
  speed: 'normal', wait: { ...SPEEDS.normal }, language: 'eng', quality: 'high', format: 'pdf', rotation: 0,
});
