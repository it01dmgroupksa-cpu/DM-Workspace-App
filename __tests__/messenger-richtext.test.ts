import {describe, expect, it} from '@jest/globals';
import {pieces} from '../src/messenger/mentions';
import {dialNumber, whatsappNumber} from '../src/messenger/phones';
import {isRtl, rich, runsRtl} from '../src/messenger/richtext';

const phones = (text: string) =>
  pieces(text, []).filter(p => p.kind === 'phone').map(p => p.text);

describe('phone numbers in a message', () => {
  it('finds the numbers people write here', () => {
    expect(phones('call +966 55 123 4567 now')).toEqual(['+966 55 123 4567']);
    expect(phones('+966551234567')).toEqual(['+966551234567']);
    expect(phones('my number 0551234567.')).toEqual(['0551234567']);
    expect(phones('055 123 4567 or 055-123-4567')).toEqual([
      '055 123 4567',
      '055-123-4567',
    ]);
    expect(phones('966551234567')).toEqual(['966551234567']);
    expect(phones('office 011 234 5678 ext 3')).toEqual(['011 234 5678']);
    expect(phones('UAE +971 50 123 4567, UK 0044 20 7946 0958')).toEqual([
      '+971 50 123 4567',
      '0044 20 7946 0958',
    ]);
    expect(phones('call 920000890 or 800 124 4444')).toEqual([
      '920000890',
      '800 124 4444',
    ]);
    expect(phones('Tel:0551234567')).toEqual(['0551234567']);
    expect(phones('رقمي ٠٥٥١٢٣٤٥٦٧ شكرا')).toEqual(['٠٥٥١٢٣٤٥٦٧']);
    expect(phones('(0551234567)')).toEqual(['0551234567']);
  });

  it('leaves dates, times, amounts and references alone', () => {
    expect(phones('meeting 05-12-2024 10:30')).toEqual([]);
    expect(phones('on 2024-05-12 at 09:15')).toEqual([]);
    expect(phones('total 1,050,123.50 SAR')).toEqual([]);
    expect(phones('SAR 0.5512345678')).toEqual([]);
    expect(phones('INV-0551234567 and SINV-2024-00123')).toEqual([]);
    expect(phones('#0551234567')).toEqual([]);
    expect(phones('Invoice no. 0551234567')).toEqual([]);
    expect(phones('PO: 0551234567')).toEqual([]);
    expect(phones('order 0551234567')).toEqual([]);
    expect(phones('فاتورة رقم 0551234567')).toEqual([]);
    expect(phones('ID 1012345678, iqama 2412345678')).toEqual([]);
    expect(phones('abc0551234567')).toEqual([]);
    expect(phones('05512345678')).toEqual([]); // one digit too many
    expect(phones('0551234567-12')).toEqual([]);
    expect(phones('IBAN SA44 2000 0001 2345 6789 1234')).toEqual([]);
    expect(phones('https://erp.example/0551234567')).toEqual([]);
  });

  it('dials and messages the number the right way', () => {
    expect(dialNumber('055 123 4567')).toBe('0551234567');
    expect(dialNumber('+966 55 123 4567')).toBe('+966551234567');
    expect(dialNumber('00971 50 123 4567')).toBe('+971501234567');
    expect(dialNumber('966551234567')).toBe('+966551234567');
    expect(dialNumber('٠٥٥١٢٣٤٥٦٧')).toBe('0551234567');
    expect(whatsappNumber('055-123-4567')).toBe('966551234567');
    expect(whatsappNumber('+971 50 123 4567')).toBe('971501234567');
    expect(whatsappNumber('011 234 5678')).toBe('966112345678');
    expect(whatsappNumber('920000890')).toBeNull();
  });
});

describe('email addresses in a message', () => {
  it('marks them, apart from mentions and links', () => {
    expect(pieces('mail sara.ali@dm-group.com.sa, thanks', ['Sara'])).toEqual([
      {text: 'mail ', kind: 'text'},
      {text: 'sara.ali@dm-group.com.sa', kind: 'email'},
      {text: ', thanks', kind: 'text'},
    ]);
    expect(pieces('@Sara see a@b.co', ['Sara']).map(p => p.kind)).toEqual([
      'mention',
      'text',
      'email',
    ]);
    expect(pieces('https://x.example/?to=a@b.co', []).map(p => p.kind)).toEqual(['link']);
  });
});

describe('WhatsApp formatting', () => {
  it('styles words between the marks and hides the marks', () => {
    expect(rich('a *bold* word', [])).toEqual([
      {text: 'a ', kind: 'text'},
      {text: 'bold', kind: 'text', bold: true},
      {text: ' word', kind: 'text'},
    ]);
    expect(rich('_italic_ ~gone~ `code`', [])).toEqual([
      {text: 'italic', kind: 'text', italic: true},
      {text: ' ', kind: 'text'},
      {text: 'gone', kind: 'text', strike: true},
      {text: ' ', kind: 'text'},
      {text: 'code', kind: 'text', mono: true},
    ]);
    expect(rich('*_both_*', [])).toEqual([
      {text: 'both', kind: 'text', bold: true, italic: true},
    ]);
    expect(rich('*مرحبا بك*، أهلا', [])).toEqual([
      {text: 'مرحبا بك', kind: 'text', bold: true},
      {text: '، أهلا', kind: 'text'},
    ]);
    expect(rich('price *1,500 SAR*.', [])[1]).toEqual({
      text: '1,500 SAR',
      kind: 'text',
      bold: true,
    });
  });

  it("shows Markdown's **bold** as bold, as pasted from ChatGPT or Word", () => {
    expect(rich('**word** and **two words**', [])).toEqual([
      {text: 'word', kind: 'text', bold: true},
      {text: ' and ', kind: 'text'},
      {text: 'two words', kind: 'text', bold: true},
    ]);
    expect(rich('Please **check:** today', [])).toEqual([
      {text: 'Please ', kind: 'text'},
      {text: 'check:', kind: 'text', bold: true},
      {text: ' today', kind: 'text'},
    ]);
    expect(rich('**_both_**', [])).toEqual([
      {text: 'both', kind: 'text', bold: true, italic: true},
    ]);
    expect(rich('**عاجل** الآن', [])).toEqual([
      {text: 'عاجل', kind: 'text', bold: true},
      {text: ' الآن', kind: 'text'},
    ]);
    const asTyped = (text: string) =>
      expect(rich(text, [])).toEqual([{text, kind: 'text'}]);
    asTyped('2**3**4');
    asTyped('x**y**');
    asTyped('** not bold **');
    asTyped('**not\nbold**');
  });

  it('leaves marks that are not formatting as typed', () => {
    const asTyped = (text: string) =>
      expect(rich(text, [])).toEqual([{text, kind: 'text'}]);
    asTyped('2*3*4 = 24');
    asTyped('snake_case_name');
    asTyped('* not bold *');
    asTyped('*not\nbold*');
    asTyped('** and __');
    asTyped('a*b* c');
    asTyped('*bold*er');
    asTyped('~5 SAR');
  });

  it('works with links, numbers and mentions, which keep their own marks', () => {
    expect(rich('*see https://erp.example/a_b_c*', [])).toEqual([
      {text: 'see ', kind: 'text', bold: true},
      {text: 'https://erp.example/a_b_c', kind: 'link', bold: true},
    ]);
    expect(rich('https://erp.example/_x_ ok', [])[0]).toEqual({
      text: 'https://erp.example/_x_',
      kind: 'link',
    });
    expect(rich('*https://erp.example/a*', [])).toEqual([
      {text: 'https://erp.example/a', kind: 'link', bold: true},
    ]);
    expect(rich('_call 0551234567_', [])).toEqual([
      {text: 'call ', kind: 'text', italic: true},
      {text: '0551234567', kind: 'phone', italic: true},
    ]);
    expect(rich('*@Sara Ali* please', ['Sara Ali'])).toEqual([
      {text: '@Sara Ali', kind: 'mention', bold: true},
      {text: ' please', kind: 'text'},
    ]);
    expect(rich('`*not bold*`', [])).toEqual([
      {text: '*not bold*', kind: 'text', mono: true},
    ]);
  });

  it('shows ``` blocks as code, line breaks and all', () => {
    expect(rich('Run:\n```\nnpm i\n*x* = 1\n```\ndone', [])).toEqual([
      {text: 'Run:\n', kind: 'text'},
      {text: 'npm i\n*x* = 1', kind: 'code'},
      {text: '\ndone', kind: 'text'},
    ]);
    expect(rich('``` ```', [])).toEqual([{text: '``` ```', kind: 'text'}]);
  });
});

describe('which way a message reads', () => {
  it('goes by the first letter', () => {
    expect(isRtl('مرحبا Ahmed')).toBe(true);
    expect(isRtl('Hello مرحبا')).toBe(false);
    expect(isRtl('123 - ٤٥ شكرا')).toBe(true);
    expect(isRtl('👍 ok')).toBe(false);
    expect(isRtl('שלום')).toBe(true);
    expect(isRtl('سلام دوست من')).toBe(true);
    expect(isRtl('')).toBe(false);
  });
  it('looks past names and links at the start', () => {
    expect(runsRtl(rich('@Sara Ali تم الإرسال', ['Sara Ali']))).toBe(true);
    expect(runsRtl(rich('https://erp.example ok', []))).toBe(false);
    expect(runsRtl(rich('@منى أحمد', ['منى أحمد']))).toBe(true);
  });
});

describe('emoji in formatted text', () => {
  const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  it('never splits an emoji between runs (half of one shows as "?")', () => {
    for (const text of [
      '*bold 👍* _🫂 hug_ ~❤️~ `👨‍👩‍👧`',
      '👍*x*👍 0501234567🇸🇦 a@b.co😂',
      '*😀* _😀_ ~😀~',
    ]) {
      const runs = rich(text, []);
      for (const run of runs) expect(lone.test(run.text)).toBe(false);
    }
  });
});
