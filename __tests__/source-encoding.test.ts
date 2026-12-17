import fs from 'fs';
import path from 'path';

// A file saved once in the wrong encoding turns "·" into "Â·", "…" into "â€¦" and "📎" into
// "ðŸ“Ž" on every phone (it happened to the chat list's search results in December 2026).
// This finds such text in the app's code before it ships.

const ROOT = path.join(__dirname, '..');
const SCAN = ['App.tsx', 'index.js', 'api.js', 'src', 'modules', 'erp'];
const TEXT = /\.(tsx?|jsx?|json|py|swift|m|kt|java|xml)$/;

// The Windows-1252 characters for bytes 0x80-0x9F (the rest of 0x80-0xFF are Latin-1).
const CP1252: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86,
  0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c,
  0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b,
  0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};
// A UTF-8 lead byte (Â..ô) followed by characters that stand for continuation bytes.
const SUSPECT =
  /[Â-ô][\u0080-¿ŒœŠšŸŽžƒˆ˜–—‘-„†-•…‰‹›€™]+/g;

// The runs in `text` that are UTF-8 bytes read as Windows-1252: they turn back into valid
// UTF-8 text. "é…" or "São" stay as they are.
export function misEncoded(text: string): string[] {
  const found: string[] = [];
  for (const [run] of text.matchAll(SUSPECT)) {
    const bytes = [...run].map(ch => {
      const code = ch.codePointAt(0)!;
      return code < 0x100 ? code : CP1252[code];
    });
    if (bytes.some(b => b === undefined)) continue;
    const buffer = Buffer.from(bytes);
    const decoded = buffer.toString('utf8');
    if (!decoded.includes('�') && Buffer.from(decoded, 'utf8').equals(buffer)) found.push(run);
  }
  return found;
}

function walk(rel: string): string[] {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return TEXT.test(rel) ? [rel] : [];
  return fs
    .readdirSync(full)
    .filter(name => name !== 'node_modules' && name !== 'build')
    .flatMap(name => walk(path.join(rel, name)));
}

describe('source encoding', () => {
  it('spots text that was saved in the wrong encoding, and nothing else', () => {
    expect(misEncoded("join(' Â· ')")).toEqual(['Â·']);
    expect(misEncoded('Searchingâ€¦')).toEqual(['â€¦']);
    expect(misEncoded("{'ðŸ“Ž '}")).toEqual(['ðŸ“Ž']);
    expect(misEncoded('`âœ“ ${text}`')).toEqual(['âœ“']);
    expect(misEncoded("join(' · ') … ✓ 📎 café… São Paulo مراسلة درر")).toEqual([]);
  });

  it('finds none in the app', () => {
    const files = SCAN.flatMap(walk);
    expect(files.length).toBeGreaterThan(100);
    const bad = files.flatMap(file =>
      fs
        .readFileSync(path.join(ROOT, file), 'utf8')
        .split(/\r?\n/)
        .flatMap((line, i) => misEncoded(line).map(run => `${file}:${i + 1} ${run}`)),
    );
    expect(bad).toEqual([]);
  });
});
