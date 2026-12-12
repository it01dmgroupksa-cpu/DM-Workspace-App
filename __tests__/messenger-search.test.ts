import {describe, expect, it} from '@jest/globals';
import {
  counter,
  findRanges,
  fold,
  highlightParts,
  keepPlace,
  localHits,
  markRuns,
  mergeHits,
  messageMatch,
  newer,
  normalize,
  older,
  searchCached,
  searchName,
  snippet,
} from '../src/messenger/search';
import {rich} from '../src/messenger/richtext';
import type {Message} from '../src/messenger/types';

// Message search: what matches (case- and Arabic-diacritic-insensitive), where in the text,
// and stepping through a chat's matches.

const msg = (over: Partial<Message>): Message => ({
  id: 'x',
  conversationId: 'c1',
  sender: 'sara@dm.sa',
  kind: 'text',
  body: '',
  reactions: [],
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});
const marked = (text: string, query: string) =>
  findRanges(text, query).map(([a, b]) => text.slice(a, b));

describe('folding text for search', () => {
  it('lowercases and drops Arabic short vowels, shadda, sukun and tatweel', () => {
    expect(normalize('RePORT')).toBe('report');
    expect(normalize('مُدِيرٌ')).toBe('مدير');
    expect(normalize('شـــكراً')).toBe('شكرا');
    expect(normalize('مُحَمَّد')).toBe('محمد');
  });
  it('counts the alef forms, alef maqsura and taa marbuta as one letter', () => {
    expect(normalize('أحمد إبراهيم آمال ٱلله')).toBe('احمد ابراهيم امال الله');
    expect(normalize('مستشفى')).toBe('مستشفي');
    expect(normalize('مدرسة')).toBe('مدرسه');
  });
  it('remembers where each searched character was in the text', () => {
    expect(fold('مُدير')).toEqual({text: 'مدير', at: [0, 2, 3, 4]});
  });
});

describe('finding a search in text', () => {
  it('finds every match, whatever the case', () => {
    expect(marked('Report: the REPORT and the report.', 'report')).toEqual(['Report', 'REPORT', 'report']);
    expect(findRanges('nothing here', 'report')).toEqual([]);
    expect(findRanges('anything', '  ')).toEqual([]);
  });
  it('matches Arabic written with or without vowels and any alef, and marks it as written', () => {
    // The text has vowels, the search none: the match is the word as written, vowels included.
    expect(marked('وصلت المُدِيرَةُ اليوم', 'مديره')).toEqual(['المُدِيرَةُ'.slice(2)]);
    expect(marked('قائمة أسعار الشقق', 'اسعار')).toEqual(['أسعار']);
    expect(marked('قائمة اسعار الشقق', 'أسعار')).toEqual(['اسعار']);
    expect(marked('في المستشفي', 'مستشفى')).toEqual(['مستشفي']);
  });
  it('cuts text into marked and unmarked parts', () => {
    expect(highlightParts('Q3 report.pdf', 'REPORT')).toEqual([
      {text: 'Q3 ', hit: false},
      {text: 'report', hit: true},
      {text: '.pdf', hit: false},
    ]);
    expect(highlightParts('no match', 'xyz')).toEqual([{text: 'no match', hit: false}]);
    expect(highlightParts('', 'xyz')).toEqual([{text: '', hit: false}]);
  });
  it('shows a result from a little before a match far into the text', () => {
    const long = 'word '.repeat(30) + 'the invoice 4711 is paid';
    const shown = snippet(long, 'invoice');
    expect(shown.startsWith('…')).toBe(true);
    expect(shown).toContain('the invoice 4711 is paid');
    expect(shown.length).toBeLessThan(70);
    expect(snippet('the invoice is paid', 'invoice')).toBe('the invoice is paid');
    // The panel already cut it.
    expect(snippet('…' + 'x'.repeat(40) + ' invoice', 'invoice')).toBe('…' + 'x'.repeat(40) + ' invoice');
  });
});

describe('marking a search in formatted text', () => {
  it('keeps bold and the rest, cutting only the runs the match is in', () => {
    const runs = markRuns(rich('Send the *final report* today', []), 'report today');
    expect(runs.map(r => [r.text, !!r.hit, !!r.bold])).toEqual([
      ['Send the ', false, false],
      ['final ', false, true],
      ['report', true, true],
      [' today', true, false],
    ]);
  });
  it('lets a link cut by a match open as a whole', () => {
    const runs = markRuns(rich('see https://dm.sa/report now', []), 'report');
    const link = runs.filter(r => r.kind === 'link');
    expect(link.map(r => [r.text, !!r.hit])).toEqual([
      ['https://dm.sa/', false],
      ['report', true],
    ]);
    expect(link.every(r => r.whole === 'https://dm.sa/report')).toBe(true);
  });
  it('leaves the runs alone without a match', () => {
    const runs = rich('*bold* text', []);
    expect(markRuns(runs, 'nothing')).toBe(runs);
  });
});

describe('which messages match', () => {
  it('matches text, captions, poll questions, translations and file names', () => {
    expect(messageMatch(msg({body: 'The report'}), 'REPORT')).toBe('text');
    expect(messageMatch(msg({kind: 'image', body: 'site photo', file: {name: 'IMG_1.jpg', size: 1}}), 'photo')).toBe('text');
    expect(messageMatch(msg({kind: 'poll', body: 'Lunch on Thursday?'}), 'lunch')).toBe('text');
    expect(messageMatch(msg({body: 'hello', translation: {lang: 'ar', body: 'مرحبا'}}), 'مرحبا')).toBe('text');
    expect(messageMatch(msg({kind: 'file', file: {name: 'Q3-Report.pdf', size: 1}}), 'report')).toBe('file');
    // A file still on its way, by the name it was picked with.
    expect(messageMatch(msg({kind: 'file', pending: true, upload: {uri: 'file:///x', name: 'عقد إيجار.pdf', mime: 'application/pdf', size: 1, voice: false}}), 'ايجار')).toBe('file');
  });
  it('never matches deleted messages, notices, voice notes, sticker names or short searches', () => {
    expect(messageMatch(msg({body: 'report', deleted: true}), 'report')).toBeNull();
    expect(messageMatch(msg({kind: 'system', body: 'report'}), 'report')).toBeNull();
    expect(messageMatch(msg({kind: 'voice', file: {name: 'report.m4a', size: 1}}), 'report')).toBeNull();
    expect(messageMatch(msg({kind: 'image', sticker: true, file: {name: 'report.webp', size: 1}}), 'report')).toBeNull();
    expect(searchName(msg({kind: 'image', sticker: true, file: {name: 'a.webp', size: 1}}))).toBe('');
    expect(messageMatch(msg({body: 'report'}), 'r')).toBeNull();
  });
  it('lists a chat’s matches newest first, without the ones not shown', () => {
    const list = [
      msg({id: 'a', body: 'report one', createdAt: '2026-12-01T09:00:00.000Z'}),
      msg({id: 'b', body: 'other', createdAt: '2026-12-01T10:00:00.000Z'}),
      msg({id: 'c', body: 'report two', sender: 'blocked@dm.sa', createdAt: '2026-12-01T11:00:00.000Z'}),
      msg({id: 'd', kind: 'file', file: {name: 'report.pdf', size: 1}, createdAt: '2026-12-01T12:00:00.000Z'}),
    ];
    expect(localHits(list, 'report').map(m => m.id)).toEqual(['d', 'c', 'a']);
    expect(localHits(list, 'report', m => m.sender === 'blocked@dm.sa').map(m => m.id)).toEqual(['d', 'a']);
  });
  it('merges the phone’s and the panel’s matches once each, newest first', () => {
    const at = (h: number) => `2026-12-01T${String(h).padStart(2, '0')}:00:00.000Z`;
    const mine = [{id: 'p', createdAt: at(12), mine: true}, {id: 'q', createdAt: at(9), mine: true}];
    const theirs = [{id: 'q', createdAt: at(9), mine: false}, {id: 'r', createdAt: at(10), mine: false}, {id: 's', createdAt: at(1), mine: false}];
    const merged = mergeHits(mine, theirs);
    expect(merged.map(h => h.id)).toEqual(['p', 'r', 'q', 's']);
    expect(merged.find(h => h.id === 'q')!.mine).toBe(true);
    // Same moment: the panel's order (larger id first).
    expect(mergeHits([{id: 'a', createdAt: at(1)}], [{id: 'b', createdAt: at(1)}]).map(h => h.id)).toEqual(['b', 'a']);
  });
});

describe('stepping through the matches', () => {
  it('goes older with ▲ and newer with ▼, stopping at the ends', () => {
    expect(older(0, 3)).toBe(1);
    expect(older(2, 3)).toBe(2);
    expect(newer(2, 3)).toBe(1);
    expect(newer(0, 3)).toBe(0);
    expect(older(0, 0)).toBe(-1);
    expect(newer(0, 0)).toBe(-1);
  });
  it('stays on the same message when more matches arrive, or keeps its place', () => {
    expect(keepPlace(['n', 'a', 'b'], 'a', 0)).toBe(1);
    expect(keepPlace(['n', 'a', 'b', 'c'], 'b', 1)).toBe(2);
    // It went away (deleted): the match now at its place, or the last one.
    expect(keepPlace(['n', 'b'], 'a', 1)).toBe(1);
    expect(keepPlace(['n'], 'a', 4)).toBe(0);
    expect(keepPlace([], 'a', 1)).toBe(-1);
  });
  it('counts from the newest', () => {
    expect(counter(0, 17)).toBe('1 of 17');
    expect(counter(2, 17)).toBe('3 of 17');
    expect(counter(-1, 0)).toBe('No results');
  });
});

// What is saved on the phone, read a chunk at a time by the chat cache.
const chunks = (...lists: Message[][]): AsyncIterable<Message[]> => ({
  async *[Symbol.asyncIterator]() {
    for (const l of lists) yield l;
  },
});
describe('searching what is saved on the phone', () => {
  const at = (h: number) => `2026-12-01T${String(h).padStart(2, '0')}:00:00.000Z`;
  it('finds matches across chunks, newest first, with the same rules as the memory search', async () => {
    const found = await searchCached(
      chunks(
        [msg({id: 'a', body: 'Report one', createdAt: at(8)}), msg({id: 'gone', body: 'report', deleted: true as any, createdAt: at(9)})],
        [msg({id: 'b', body: 'the REPORT', createdAt: at(11)}), msg({id: 'v', kind: 'voice', body: 'report', createdAt: at(12)}), msg({id: 'n', kind: 'system', body: 'report', createdAt: at(13)})],
        [msg({id: 'c', kind: 'file', file: {name: 'Budget-Report.pdf', size: 1, mime: 'x', url: 'u'} as any, createdAt: at(10)})],
      ),
      'report',
    );
    expect(found.map(m => m.id)).toEqual(['b', 'c', 'a']);
  });
  it('folds Arabic marks, and finds nothing for a short query', async () => {
    const list = [msg({id: 'ar', body: 'وصلت المُدِيرَة'})];
    expect((await searchCached(chunks(list), 'مديره')).map(m => m.id)).toEqual(['ar']);
    expect(await searchCached(chunks(list), 'م')).toEqual([]);
    expect(await searchCached(chunks(list), '  ')).toEqual([]);
  });
  it('stops reading once the limit is found', async () => {
    let read = 0;
    const source: AsyncIterable<Message[]> = {
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < 10; i++) {
          read++;
          yield [msg({id: `m${i}a`, body: 'report', createdAt: at(i + 1)}), msg({id: `m${i}b`, body: 'report', createdAt: at(i + 1)})];
        }
      },
    };
    const found = await searchCached(source, 'report', 5);
    expect(found).toHaveLength(5);
    expect(read).toBe(3);
  });
  it('stops at the next chunk once cancelled', async () => {
    let read = 0;
    const source: AsyncIterable<Message[]> = {
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < 10; i++) {
          read++;
          yield [msg({id: `s${i}`, body: 'report'})];
        }
      },
    };
    let stale = false;
    await searchCached(source, 'report', 50, () => (stale = read >= 2));
    expect(read).toBe(2);
  });
});
