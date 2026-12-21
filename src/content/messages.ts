import type { Control, Rect, Viewport } from '../types';

export type ContentRequest =
  | { type: 'fb:viewport' }
  | { type: 'fb:frames' }
  | { type: 'fb:select'; initial?: Rect; hint: string }
  | { type: 'fb:pick'; label: string }
  | { type: 'fb:clear' }
  | { type: 'fb:pending' }
  | { type: 'fb:locate'; control: Control }
  | { type: 'fb:press'; control?: Control; method: 'element' | 'point' | 'key'; direction: 'next' | 'prev' };

export type ContentEvent =
  | { type: 'fb:selection'; rect: Rect; viewport: Viewport; done: boolean }
  | { type: 'fb:select-cancelled' }
  | { type: 'fb:picked'; control: Control }
  | { type: 'fb:pick-cancelled' };
