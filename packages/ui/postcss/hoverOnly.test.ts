import { describe, expect, it } from 'vitest';
import postcss from 'postcss';
import { hoverOnly } from './hoverOnly.js';

// Whitespace aside.
const squash = (css: string) => css.replace(/\s+/g, '');
const run = (css: string) => squash(postcss([hoverOnly()]).process(css, { from: undefined }).css);

describe('hoverOnly', () => {
  it('moves a hover rule under (hover: hover)', () => {
    expect(run('.a:hover { color: red; }')).toBe(squash('@media (hover: hover) { .a:hover { color: red; } }'));
  });

  it('splits a selector list, leaving focus styles for everyone', () => {
    expect(run('.a:hover, .a:focus-visible { color: red; }')).toBe(
      squash('.a:focus-visible { color: red; } @media (hover: hover) { .a:hover { color: red; } }')
    );
  });

  it('leaves rules that are already about hovering, and everything else', () => {
    const css = '@media (hover: hover) { .a:hover { color: red; } } .b { color: blue; }';
    expect(run(css)).toBe(squash(css));
  });

  it('works inside other media queries', () => {
    expect(run('@media (width > 10em) { .a:hover { color: red; } }')).toBe(
      squash('@media (width > 10em) { @media (hover: hover) { .a:hover { color: red; } } }')
    );
  });
});
