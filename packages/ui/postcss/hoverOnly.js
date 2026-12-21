// Hover styles only where something can hover. A touch screen fires :hover on tap and keeps it until the next tap
// elsewhere, so a tile stays lifted or a row stays shaded after the finger has gone. Every rule with a :hover selector is
// moved into @media (hover: hover), unless it already sits in a media query about hovering. A selector list is split:
// the parts without :hover (often :focus-visible) stay where they are.
/** @type {import('postcss').PluginCreator<void>} */
export const hoverOnly = () => ({
  postcssPlugin: 'storyshelf-hover-only',
  Rule(rule, { AtRule }) {
    if (!rule.selector.includes(':hover')) return;
    for (let p = rule.parent; p; p = p.parent) {
      if (p.type === 'atrule' && (/hover/.test(p.params) || /keyframes$/.test(p.name))) return;
    }
    const hover = rule.selectors.filter((s) => s.includes(':hover'));
    const rest = rule.selectors.filter((s) => !s.includes(':hover'));
    const media = new AtRule({ name: 'media', params: '(hover: hover)' });
    media.append(rule.clone({ selectors: hover }));
    if (rest.length) {
      rule.selectors = rest;
      rule.after(media);
    } else rule.replaceWith(media);
  },
});
hoverOnly.postcss = true;
