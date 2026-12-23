import { expect, it } from 'vitest';
import { isDoubtful } from '../../src/ocr/ocr';

it('marks pages whose text needs checking', () => {
  const r = (confidence: number, doubt: number, n = 1) => ({ width: 1, height: 1, lines: [], confidence, doubt, words: Array.from({ length: n }, () => ({ text: 'a', line: 0, box: { x: 0, y: 0, width: 1, height: 1 } })) });
  expect([r(90, 0), r(90, 0.3), r(60, 0), r(0, 0, 0)].map(isDoubtful)).toEqual([false, true, true, false]);
  expect(isDoubtful(undefined)).toBe(false);
});
