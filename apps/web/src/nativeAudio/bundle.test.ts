// REQ-7 (Assumed): "The web's main bundle must not import @capacitor/core statically."
// Read from the source: the modules the app's entry (src/main.tsx) reaches through static imports are its main bundle;
// those reached only through `import()` are loaded when asked for. The native player is wanted inside the iPhone app
// only, and loaded on demand there, so it is reachable from the entry, through `import()` and never statically.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const ENTRY = resolve(SRC, 'main.tsx');

interface Imports {
  static: string[];
  dynamic: string[];
}
const STATIC =
  /^[ \t]*(?:import(?!\s+type\b)|export(?!\s+type\b))\s[^'";]*?from\s*['"]([^'"]+)['"]|^[ \t]*import\s*['"]([^'"]+)['"]/gm;
const DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

function importsOf(file: string): Imports {
  const text = readFileSync(file, 'utf8');
  const specs = (re: RegExp) => [...text.matchAll(re)].map((m) => m[1] ?? m[2]);
  return { static: specs(STATIC), dynamic: specs(DYNAMIC) };
}

/** A relative specifier as the source file it names, or null (a package, or something that isn't TypeScript). */
function resolveLocal(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec.split('?')[0]);
  const found = [`${base}.ts`, `${base}.tsx`, resolve(base, 'index.ts'), resolve(base, 'index.tsx'), base].find(
    (c) => existsSync(c) && statSync(c).isFile()
  );
  return found && /\.tsx?$/.test(found) ? found : null;
}

/** Every file reached from `roots` by static imports (and, with `through`, by dynamic ones too). */
function reach(roots: string[], through: boolean): Set<string> {
  const seen = new Set<string>();
  const todo = [...roots];
  for (let file = todo.pop(); file; file = todo.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const { static: s, dynamic: d } = importsOf(file);
    for (const spec of through ? [...s, ...d] : s) {
      const next = resolveLocal(file, spec);
      if (next) todo.push(next);
    }
  }
  return seen;
}

const rel = (files: Iterable<string>) => [...files].map((f) => relative(SRC, f).replaceAll('\\', '/')).sort();

describe('REQ-7: the native player is loaded on demand, so the main bundle never carries @capacitor/core', () => {
  const main = reach([ENTRY], false);

  it('no module the entry imports statically imports @capacitor/core', () => {
    const offenders = [...main].filter((f) => importsOf(f).static.includes('@capacitor/core'));
    expect(rel(offenders), 'Expected the main bundle to have no static import of @capacitor/core').toEqual([]);
  });

  it('the native audio element and the plugin are reachable from the entry through import(), so the iPhone app can load them', () => {
    const lazy = new Set(
      [...main].flatMap((f) =>
        importsOf(f)
          .dynamic.map((s) => resolveLocal(f, s))
          .filter((x): x is string => !!x)
      )
    );
    const onDemand = rel(reach([...lazy], true));
    expect(onDemand, 'Expected nativeAudio/nativeElement.ts to be loaded on demand from the app').toContain(
      'nativeAudio/nativeElement.ts'
    );
    expect(onDemand, 'Expected nativeAudio/plugin.ts (the NativePlayer proxy) to be loaded on demand').toContain(
      'nativeAudio/plugin.ts'
    );
  });
});
