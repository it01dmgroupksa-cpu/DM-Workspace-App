// The Durar Assistant answers in Markdown. This splits an answer into the blocks the chat
// draws: paragraphs, headings, lists, tables and rules. Text inside a block keeps
// WhatsApp-style marks (**bold** becomes *bold*), so RichText still handles links,
// numbers and emoji. Everyone else's messages never come through here.

export type Block =
  | {kind: 'text'; text: string}
  | {kind: 'heading'; text: string}
  | {kind: 'list'; ordered: boolean; items: string[]}
  | {kind: 'table'; head: string[]; rows: string[][]; numeric: boolean[]}
  | {kind: 'rule'};

const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const ITEM = /^\s*([-*•]|\d+[.)])\s+/;

// "**Total**" -> "*Total*", the bold RichText knows.
export const whatsappMarks = (text: string) =>
  text.replace(/\*\*([^*\n]+)\*\*/g, '*$1*');

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map(c => whatsappMarks(c.trim()));

// Amounts, counts and percentages: such a column sits right-aligned so digits line up.
export const isNumber = (cell: string) =>
  /^[-+(]?[\d,.]+%?\)?(\s*(SAR|x))?$/i.test(
    cell.replace(/\*/g, '').replace(/\s+(?=[\d)%])/g, ''),
  );

export function hasMarkdown(text: string) {
  const lines = String(text || '').split('\n');
  return lines.some(
    (l, i) =>
      /\*\*[^*\n]+\*\*|^#{1,4}\s/.test(l) ||
      (l.includes('|') && RULE.test(lines[i + 1] || '')),
  );
}

export function blocks(text: string): Block[] {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({kind: 'text', text: whatsappMarks(para.join('\n'))});
    para = [];
  };
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    let match: RegExpMatchArray | null;
    if (line.includes('|') && RULE.test(lines[i + 1] || '')) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim())
        rows.push(cells(lines[i++]));
      // A column is numeric when every filled cell in it is a number.
      const numeric = head.map((_, c) => {
        const filled = rows.map(r => r[c] ?? '').filter(Boolean);
        return filled.length > 0 && filled.every(isNumber);
      });
      out.push({kind: 'table', head, rows, numeric});
    } else if ((match = line.match(/^#{1,4}\s+(.*)/))) {
      flush();
      out.push({kind: 'heading', text: whatsappMarks(match[1])});
      i++;
    } else if (ITEM.test(line)) {
      flush();
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && ITEM.test(lines[i]))
        items.push(whatsappMarks(lines[i++].replace(ITEM, '')));
      out.push({kind: 'list', ordered, items});
    } else if (/^\s*---+\s*$/.test(line)) {
      flush();
      out.push({kind: 'rule'});
      i++;
    } else if (!line.trim()) {
      flush();
      i++;
    } else {
      para.push(line);
      i++;
    }
  }
  flush();
  return out;
}
