import { afterEach, describe, expect, it, vi } from 'vitest';
import { haptic, setHaptics } from './haptics';

afterEach(() => setHaptics(null));

describe('haptic', () => {
  it('does nothing until the app installs a driver', () => {
    expect(() => haptic('tap')).not.toThrow();
  });

  it('passes the kind to the installed driver', () => {
    const d = vi.fn();
    setHaptics(d);
    haptic('tick');
    expect(d).toHaveBeenCalledWith('tick');
  });

  it('never lets a failing driver break the caller', () => {
    setHaptics(() => {
      throw new Error('no engine');
    });
    expect(() => haptic('thud')).not.toThrow();
  });
});
