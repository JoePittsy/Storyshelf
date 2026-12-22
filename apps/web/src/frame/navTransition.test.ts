import { describe, expect, it } from 'vitest';
import { markBack, navDirection } from './navTransition';

describe('page transitions', () => {
  it('slides forward into a page opened from anywhere', () => {
    expect(navDirection('PUSH', '/', '/book/li_1')).toBe('forward');
    expect(navDirection('PUSH', '/book/li_1', '/author/au_1')).toBe('forward');
  });

  it("doesn't slide between sections, as tabs don't", () => {
    expect(navDirection('PUSH', '/', '/history')).toBeNull();
    expect(navDirection('PUSH', '/authors', '/series')).toBeNull();
  });

  it('slides back to a section opened from a page in it', () => {
    expect(navDirection('PUSH', '/book/li_1', '/')).toBe('back');
  });

  it("leaves a pop to the browser's or iOS's own gesture unless the app's Back asked", () => {
    expect(navDirection('POP', '/book/li_1', '/')).toBeNull();
    markBack();
    expect(navDirection('POP', '/book/li_1', '/')).toBe('back');
    // Asked once only.
    expect(navDirection('POP', '/author/au_1', '/book/li_1')).toBeNull();
  });

  it('leaves the player, car mode, replaces and same-page changes alone', () => {
    expect(navDirection('PUSH', '/', '/now-playing')).toBeNull();
    expect(navDirection('PUSH', '/book/li_1', '/car')).toBeNull();
    expect(navDirection('REPLACE', '/', '/book/li_1')).toBeNull();
    expect(navDirection('PUSH', '/', '/')).toBeNull();
  });
});
