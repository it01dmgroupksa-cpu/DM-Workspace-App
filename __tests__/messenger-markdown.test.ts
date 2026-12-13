import {describe, expect, it} from '@jest/globals';
import {blocks, hasMarkdown, isNumber} from '../src/messenger/markdown';

// The shape of a real Durar Assistant answer (the CEO's P&L comparison).
const answer = [
  '**Net profit rose in November.** Two companies had postings.',
  '',
  '| SAR | Oct 2026 | Nov 2026 | Change |',
  '|---|---|---|---|',
  '| **Total income** | 5,926,314 | 8,155,940 | +37.6% |',
  '| **Net profit** | **(76,812)** | **963,520** | |',
  '',
  '**By company:**',
  '- Scaffolding revenue nearly doubled.',
  '- Tax/Zakat of 410,636 was booked in October only.',
  '',
  'Would you like it by location?',
].join('\n');

describe('assistant answers in Markdown', () => {
  it('splits an answer into paragraphs, a table and a list', () => {
    const b = blocks(answer);
    expect(b.map(x => x.kind)).toEqual(['text', 'table', 'text', 'list', 'text']);
    expect(b[0]).toEqual({
      kind: 'text',
      text: '*Net profit rose in November.* Two companies had postings.',
    });
    const table = b[1];
    if (table.kind !== 'table') throw new Error('not a table');
    expect(table.head).toEqual(['SAR', 'Oct 2026', 'Nov 2026', 'Change']);
    expect(table.rows[1]).toEqual(['*Net profit*', '*(76,812)*', '*963,520*', '']);
    // The label column stays left; the figures line up on the right.
    expect(table.numeric).toEqual([false, true, true, true]);
    const list = b[3];
    if (list.kind !== 'list') throw new Error('not a list');
    expect(list.items).toHaveLength(2);
    expect(list.ordered).toBe(false);
  });
  it('leaves plain chat replies to the usual text', () => {
    expect(hasMarkdown('Hello! How can I help?')).toBe(false);
    expect(hasMarkdown('Sales: 1,200 | 1,300')).toBe(false);
    expect(hasMarkdown(answer)).toBe(true);
  });
  it('recognises amounts, percentages and negatives as numbers', () => {
    for (const n of ['5,926,314', '+37.6%', '(27,371)', '-49,441', '1,200 SAR', '*963,520*'])
      expect(isNumber(n)).toBe(true);
    for (const w of ['Durar Masagh', 'Oct 2026', '', 'n/a']) expect(isNumber(w)).toBe(false);
  });
  it('keeps headings, ordered lists and rules', () => {
    expect(blocks('## Summary\n1. One\n2. Two\n---\nEnd').map(x => x.kind)).toEqual([
      'heading',
      'list',
      'rule',
      'text',
    ]);
  });
});
