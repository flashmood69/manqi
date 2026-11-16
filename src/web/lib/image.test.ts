import { expect, test } from 'vitest';
import { fitWithin, PHOTO_MAX_PX } from './image.ts';

test('fitWithin scales the longest side down to the limit, keeping the aspect ratio', () => {
  expect(PHOTO_MAX_PX).toBe(1600);
  expect(fitWithin(4032, 3024, 1600)).toEqual({ width: 1600, height: 1200 });
  expect(fitWithin(3024, 4032, 1600)).toEqual({ width: 1200, height: 1600 });
  expect(fitWithin(3000, 1000, 1600)).toEqual({ width: 1600, height: 533 });
});

test('fitWithin never scales up and keeps at least one pixel', () => {
  expect(fitWithin(1600, 900, 1600)).toEqual({ width: 1600, height: 900 });
  expect(fitWithin(640, 480, 1600)).toEqual({ width: 640, height: 480 });
  expect(fitWithin(10000, 1, 1600)).toEqual({ width: 1600, height: 1 });
});
