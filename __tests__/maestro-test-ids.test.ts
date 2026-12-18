import fs from 'fs';
import path from 'path';
import {docPopups, documentText, type DocPopup, type DocumentApproval} from '../src/messenger/documents';

// documents.ts talks to ERP through the Messenger session; these tests only read its labels and chips.
jest.mock('../src/messenger/session', () => ({currentSession: () => null, erpCall: jest.fn()}));

// The Maestro flows (.maestro, docs/E2E.md) find buttons and fields by their testID. They run
// only on a phone, so nothing else would notice a testID that was renamed or removed: this
// checks every id the flows use against the testIDs in the app's code.

const ROOT = path.join(__dirname, '..');
const CODE = /\.(tsx?|jsx?)$/;
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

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

// A group of plain names spelled out, so each name is checked on its own:
// "tick-(sent|read)" -> ["tick-sent", "tick-read"].
export function spellOut(pattern: string): string[] {
  const m = pattern.match(/\(([\w-]+(?:\|[\w-]+)*)\)/);
  if (!m || m.index === undefined) return [pattern];
  const [before, after] = [pattern.slice(0, m.index), pattern.slice(m.index + m[0].length)];
  return m[1].split('|').flatMap(name => spellOut(before + name + after));
}

// Whether a Maestro selector (a Java regular expression, matched whole, or the exact text) picks this
// text. ${VARIABLES} match nothing here; (?i) at the start ignores case.
export function selects(pattern: string, value: string) {
  if (pattern === value) return true;
  const caseless = pattern.startsWith('(?i)');
  const source = (caseless ? pattern.slice(4) : pattern).replace(/\$\{[^}]*\}/g, '\u0000');
  try {
    return new RegExp(`^(?:${source})$`, caseless ? 'i' : '').test(value);
  } catch {
    return false;
  }
}

// The testIDs in the code: fixed ones (testID="x", testID={on ? 'a' : 'b'}) and built ones
// (testID={`menu-item-${item.name}`}, kept as "menu-item-*").
export function codeTestIds(source: string): {fixed: Set<string>; built: Set<string>} {
  const fixed = new Set([...source.matchAll(/testID="([^"]+)"/g)].map(m => m[1]));
  for (const m of source.matchAll(/testID=\{([^`{}]*)\}/g)) for (const q of m[1].matchAll(/'([^']+)'|"([^"]+)"/g)) fixed.add(q[1] ?? q[2]);
  const built = new Set([...source.matchAll(/testID=\{`([^`]*\$\{[^`]*)`\}/g)].map(m => m[1].replace(/\$\{[^}]*\}/g, '*')));
  return {fixed, built};
}

// The values a built testID's ${...} takes, read from the code that decides them, so a flow's
// menu-item-CustomerVisit fails here when that page is renamed. A new built testID needs a line here.
export function builtValues(): Record<string, string[]> {
  const ticks = read('src/messenger/format.ts').match(/export function ticks\([\s\S]*?\):\s*([^{]+)\{/)?.[1] ?? '';
  return {
    // The sidebar's pages (App.tsx pagesFor) and Durar Mail.
    'menu-item-*': [...read('App.tsx').matchAll(/\bname:\s*'([^']+)',\s*label:/g)].map(m => m[1]),
    // The approval card's chips (DocPopup).
    'approval-chip-*': Object.keys(documentText('en').popups),
    // A message's ticks (format.ts ticks).
    'tick-*': [...ticks.matchAll(/'([^']+)'/g)].map(m => m[1]),
  };
}

// Every testID the app can have: the fixed ones, and the built ones with each of their values.
// `unknown`: built testIDs whose values builtValues doesn't know.
export function allTestIds(code: {fixed: Set<string>; built: Set<string>}, values: Record<string, string[]>) {
  const ids = new Set(code.fixed);
  const unknown: string[] = [];
  for (const b of code.built) {
    const v = b.split('*').length === 2 ? values[b] : undefined;
    if (!v?.length) unknown.push(b);
    else for (const x of v) ids.add(b.replace('*', x));
  }
  return {ids, unknown};
}

// A plain id must be one of the app's testIDs. A pattern must start with a fixed part (".*" alone
// would pass anything) and match one of them in full, as Maestro matches it.
export function inCode(alternative: string, ids: Set<string>) {
  if (/^[\w-]+$/.test(alternative)) return ids.has(alternative);
  if (!/^[\w-]/.test(alternative)) return false;
  return [...ids].some(id => selects(alternative, id));
}

describe('Maestro test ids', () => {
  it('reads ids and patterns the way the flows write them', () => {
    expect(flowIds('- tapOn:\n    id: menu-button\n  - id: "a|b-.*"\n    text: "x"\n')).toEqual(['menu-button', 'a|b-.*']);
    expect(alternatives('login-.*|chat-(sent|read)|x')).toEqual(['login-.*', 'chat-(sent|read)', 'x']);
    expect(spellOut('tick-(sent|read)')).toEqual(['tick-sent', 'tick-read']);
    expect(spellOut('a-(b|c)-(d|e)')).toEqual(['a-b-d', 'a-b-e', 'a-c-d', 'a-c-e']);
    expect(spellOut('login-.*')).toEqual(['login-.*']);
    const code = codeTestIds(
      'testID="menu-button" testID={`menu-item-${item.name}`} testID={`tick-${state}`} testID={mine ? \'card-mine\' : "card"}',
    );
    expect([...code.fixed]).toEqual(['menu-button', 'card-mine', 'card']);
    expect([...code.built]).toEqual(['menu-item-*', 'tick-*']);
    expect(allTestIds(code, {'menu-item-*': ['Attendance']}).unknown).toEqual(['tick-*']);
    const {ids, unknown} = allTestIds(code, {'menu-item-*': ['Attendance', 'CustomerVisit'], 'tick-*': ['sent', 'read']});
    expect(unknown).toEqual([]);
    expect(inCode('menu-button', ids)).toBe(true);
    expect(inCode('card-mine', ids)).toBe(true);
    expect(inCode('menu-item-Attendance', ids)).toBe(true);
    // A built id checks what follows its start: a renamed page fails.
    expect(inCode('menu-item-Attendence', ids)).toBe(false);
    expect(inCode('menu-item-AnythingElse', ids)).toBe(false);
    expect(spellOut('tick-(sent|read)').every(alt => inCode(alt, ids))).toBe(true);
    expect(spellOut('tick-(sent|delivered)').every(alt => inCode(alt, ids))).toBe(false);
    expect(inCode('menu-.*', ids)).toBe(true);
    expect(inCode('tick-.*', ids)).toBe(true);
    expect(inCode('menu-buttons', ids)).toBe(false);
    expect(inCode('logout-button', ids)).toBe(false);
    expect(inCode('logout-.*', ids)).toBe(false);
    expect(inCode('.*', ids)).toBe(false);
  });

  it('knows the values of the built testIDs the flows use', () => {
    const values = builtValues();
    expect(values['menu-item-*']).toEqual(expect.arrayContaining(['Attendance', 'CustomerVisit', 'DurarMail']));
    expect(values['approval-chip-*']).toEqual(expect.arrayContaining(['items', 'details', 'cost']));
    expect(values['tick-*']).toEqual(['pending', 'failed', 'sent', 'delivered', 'read']);
  });

  it('every id the flows use is a testID in the app', () => {
    const flows = walk('.maestro').filter(f => f.endsWith('.yaml'));
    expect(flows.length).toBeGreaterThan(3);
    const source = ['App.tsx', ...walk('src')]
      .filter(f => CODE.test(f))
      .map(read)
      .join('\n');
    const {ids, unknown} = allTestIds(codeTestIds(source), builtValues());
    // A built testID the test can't spell out: add its values to builtValues.
    expect(unknown).toEqual([]);
    const missing = flows.flatMap(flow =>
      flowIds(read(flow))
        // Android's own ids (its permission dialog), not the app's.
        .filter(id => !id.includes(':id/'))
        .flatMap(alternatives)
        .flatMap(spellOut)
        .filter(alt => !inCode(alt, ids))
        .map(alt => `${flow}: ${alt}`),
    );
    expect(missing).toEqual([]);
  });
});

// The approval card chips a flow may tap: both only read (Items reads the document, Details is on the
// card). The other chips are off limits: Cost calculator, for one, makes a Quotation Cost Calculator in
// ERP (durar_cost_calculator) when the quotation has none, and the flows run against the live ERP.
export const READ_ONLY_CHIPS: DocPopup[] = ['items', 'details'];

// What a flow taps: `- tapOn: "text"`, or the `id:` and `text:` right under `tapOn:` (not those under
// childOf and the like, which only narrow it down). doubleTapOn and longPressOn count too.
export function tapSelectors(yaml: string): {id?: string; text?: string}[] {
  const lines = yaml.split(/\r?\n/);
  const out: {id?: string; text?: string}[] = [];
  const unquote = (v: string) => v.trim().replace(/^(["'])(.*)\1$/, '$2');
  const indent = (line: string) => line.match(/^\s*/)![0].length;
  lines.forEach((line, i) => {
    const m = line.match(/^(\s*)(?:-\s+)?(?:tapOn|doubleTapOn|longPressOn):\s*(.*?)\s*$/);
    if (!m) return;
    if (m[2] && !m[2].startsWith('#')) {
      out.push({text: unquote(m[2])});
      return;
    }
    const own = indent(line);
    const below = lines.slice(i + 1).filter(l => l.trim() && !l.trim().startsWith('#'));
    const end = below.findIndex(l => indent(l) <= own);
    const block = end < 0 ? below : below.slice(0, end);
    if (!block.length) return;
    const child = indent(block[0]);
    const selector: {id?: string; text?: string} = {};
    for (const l of block) {
      const kv = indent(l) === child && l.match(/^\s*(id|text):\s*(.+)$/);
      if (kv) selector[kv[1] as 'id' | 'text'] = unquote(kv[2]);
    }
    out.push(selector);
  });
  return out;
}

// The approval chips a flow's taps can hit that are not read-only: by testID, or by the chip's
// English or Arabic label.
export function unsafeChipTaps(yaml: string): string[] {
  const kinds = Object.keys(documentText('en').popups) as DocPopup[];
  const risky = kinds.filter(k => !READ_ONLY_CHIPS.includes(k));
  return tapSelectors(yaml).flatMap(sel =>
    risky
      .filter(
        k =>
          (sel.id !== undefined && selects(sel.id, `approval-chip-${k}`)) ||
          (sel.text !== undefined && (['en', 'ar'] as const).some(lang => selects(sel.text!, documentText(lang).popups[k]))),
      )
      .map(k => `${sel.id ?? sel.text} -> ${k}`),
  );
}

describe('Maestro flows on approval cards', () => {
  it('reads what a flow taps', () => {
    const yaml = [
      '- tapOn: "(?i)later"',
      '- tapOn:',
      '    # a comment',
      '    id: "approval-chip-(items|cost)"',
      '    index: 0',
      '- tapOn:',
      '    text: "(?i).*${CHAT}.*"',
      '    childOf:',
      '      id: chat-row',
      '- runFlow:',
      '    when:',
      '      visible:',
      '        id: approval-chip-cost',
      '    commands:',
      '      - longPressOn:',
      '          id: approval-popup-close',
    ].join('\n');
    expect(tapSelectors(yaml)).toEqual([{text: '(?i)later'}, {id: 'approval-chip-(items|cost)'}, {text: '(?i).*${CHAT}.*'}, {id: 'approval-popup-close'}]);
    expect(selects('approval-chip-(items|details)', 'approval-chip-items')).toBe(true);
    expect(selects('approval-chip-(items|details)', 'approval-chip-cost')).toBe(false);
    expect(selects('approval-.*', 'approval-chip-cost')).toBe(true);
    expect(selects('(?i)cost.*', 'Cost calculator')).toBe(true);
    expect(selects('(?i).*${CHAT}.*', 'Cost calculator')).toBe(false);
    expect(unsafeChipTaps(yaml)).toEqual(['approval-chip-(items|cost) -> cost']);
    expect(unsafeChipTaps('- tapOn: ".*"\n')).toContain('.* -> cost');
    expect(unsafeChipTaps(`- tapOn: "${documentText('ar').popups.cost}"\n`)).toEqual([expect.stringContaining('-> cost')]);
    expect(unsafeChipTaps('- tapOn:\n    id: "approval-chip-(items|details)"\n')).toEqual([]);
  });

  it('every flow taps only read-only chips (never Cost calculator, which can make a record in ERP)', () => {
    const flows = walk('.maestro').filter(f => f.endsWith('.yaml'));
    const unsafe = flows.flatMap(flow => unsafeChipTaps(fs.readFileSync(path.join(ROOT, flow), 'utf8')).map(hit => `${flow}: ${hit}`));
    expect(unsafe).toEqual([]);
  });

  it('every approval card offers a read-only chip, so the flow always finds one', () => {
    const card = (over: Partial<DocumentApproval>) => ({doctype: 'Sales Order', name: 'X', ...over}) as DocumentApproval;
    const cards = [
      card({doctype: 'Sales Order'}),
      card({doctype: 'Quotation'}),
      card({doctype: 'Purchase Order'}),
      card({doctype: 'Vehicle Expense Request', vehicle: {plate: '1'}}),
      card({doctype: 'Materials Service General Request Form', request: {type: 'IT'}}),
      card({doctype: 'Material Request', request: {type: 'Purchase'}}),
      card({doctype: 'Credit Note Request - Sales Return', request: {reference: 'SINV-1'}}),
      card({doctype: 'DM Letters', request: {subject: 'Letter'}}),
      card({doctype: 'DM Official Memo', request: {subject: 'Memo'}}),
      card({doctype: 'Salary Change', request: {subject: 'Increase'}}),
    ];
    for (const c of cards) expect(docPopups(c).some(k => READ_ONLY_CHIPS.includes(k))).toBe(true);
  });
});
