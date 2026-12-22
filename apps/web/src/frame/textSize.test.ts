import { describe, expect, it } from 'vitest';
import { MAX_TEXT_SCALE, textScale } from './textSize';

describe('textScale', () => {
  it('is 1 at the size iOS ships with, and follows it up and down', () => {
    expect(textScale(17)).toBe(1);
    expect(textScale(23)).toBe(1.353);
    expect(textScale(15)).toBe(0.882);
  });
  it('stops at the largest size the layouts hold', () => {
    expect(textScale(53)).toBe(MAX_TEXT_SCALE);
  });
  it('is 1 when the size cannot be read', () => {
    expect(textScale(NaN)).toBe(1);
    expect(textScale(0)).toBe(1);
  });
});
