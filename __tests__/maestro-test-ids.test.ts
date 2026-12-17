import fs from 'fs';
import path from 'path';

// The Maestro flows (.maestro, docs/E2E.md) find buttons and fields by their testID. They run
// only on a phone, so nothing else would notice a testID that was renamed or removed: this
// checks every id the flows use against the testIDs in the app's code.

const ROOT = path.join(__dirname, '..');
const CODE = /\.(tsx?|jsx?)$/;

function walk(rel: string): string[] {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return [rel];
  return fs.readdirSync(full).flatMap(name => walk(path.join(rel, name)));
}

// The ids in the flows: `id: name` or `id: "a|b-.*"` (a regular expression).
export function flowIds(yaml: string): string[] {
  return [...yaml.matchAll(/^\s*-?\s*id:\s*"?([^"\n]+?)"?\s*$/gm)].map(m => m[1]);
}

// A regular expression's alternatives at the top level: "a|b-(c|d)" -> ["a", "b-(c|d)"].
export function alternatives(pattern: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '(') depth++;
    else if (pattern[i] === ')') depth--;
    else if (pattern[i] === '|' && depth === 0) {
      out.push(pattern.slice(start, i));
      start = i + 1;
    }
  }
  return [...out, pattern.slice(start)];
}

// The testIDs in the code: fixed ones (testID="x") and the fixed start of built ones
// (testID={`menu-item-${item.name}`} -> "menu-item-").
export function codeTestIds(source: string): {fixed: Set<string>; prefixes: Set<string>} {
  const fixed = new Set([...source.matchAll(/testID="([^"]+)"/g)].map(m => m[1]));
  const prefixes = new Set([...source.matchAll(/testID=\{`([^`$]*)\$\{/g)].map(m => m[1]));
  return {fixed, prefixes};
}

// An alternative is found when the code has it as a fixed testID, or, for a pattern or a
// built name, when a testID starts the same way.
export function inCode(alternative: string, code: {fixed: Set<string>; prefixes: Set<string>}) {
  const literal = /^[\w-]+$/.test(alternative);
  const start = alternative.match(/^[\w-]*/)![0];
  if (literal && code.fixed.has(alternative)) return true;
  if (!start) return false;
  if ([...code.prefixes].some(p => p && (literal ? alternative.startsWith(p) : start.startsWith(p) || p.startsWith(start))))
    return true;
  return !literal && [...code.fixed].some(id => id.startsWith(start));
}

describe('Maestro test ids', () => {
  it('reads ids and patterns the way the flows write them', () => {
    expect(flowIds('- tapOn:\n    id: menu-button\n  - id: "a|b-.*"\n    text: "x"\n')).toEqual(['menu-button', 'a|b-.*']);
    expect(alternatives('login-.*|chat-(sent|read)|x')).toEqual(['login-.*', 'chat-(sent|read)', 'x']);
    const code = codeTestIds('testID="menu-button" testID={`menu-item-${item.name}`} testID={`tick-${state}`}');
    expect(inCode('menu-button', code)).toBe(true);
    expect(inCode('menu-item-Attendance', code)).toBe(true);
    expect(inCode('tick-(sent|read)', code)).toBe(true);
    expect(inCode('menu-.*', code)).toBe(true);
    expect(inCode('menu-buttons', code)).toBe(false);
    expect(inCode('logout-button', code)).toBe(false);
    expect(inCode('.*', code)).toBe(false);
  });

  it('every id the flows use is a testID in the app', () => {
    const flows = walk('.maestro').filter(f => f.endsWith('.yaml'));
    expect(flows.length).toBeGreaterThan(3);
    const source = ['App.tsx', ...walk('src')]
      .filter(f => CODE.test(f))
      .map(f => fs.readFileSync(path.join(ROOT, f), 'utf8'))
      .join('\n');
    const code = codeTestIds(source);
    const missing = flows.flatMap(flow =>
      flowIds(fs.readFileSync(path.join(ROOT, flow), 'utf8'))
        // Android's own ids (its permission dialog), not the app's.
        .filter(id => !id.includes(':id/'))
        .flatMap(alternatives)
        .filter(alt => !inCode(alt, code))
        .map(alt => `${flow}: ${alt}`),
    );
    expect(missing).toEqual([]);
  });
});
