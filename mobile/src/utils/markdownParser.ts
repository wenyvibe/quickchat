export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'strike'; children: InlineNode[] }
  | { type: 'link'; label: InlineNode[]; url: string }
  | { type: 'math'; tex: string }
  | { type: 'image'; alt: string; url: string };

export interface ListItemNode {
  ordered: boolean;
  index: number;
  depth: number;
  checked?: boolean;
  inlines: InlineNode[];
  children?: MarkdownBlockNode[];
}

export type MarkdownBlockNode =
  | { type: 'heading'; level: number; inlines: InlineNode[] }
  | { type: 'paragraph'; inlines: InlineNode[] }
  | { type: 'code'; language: string; code: string }
  | { type: 'math_block'; tex: string }
  | { type: 'list'; items: ListItemNode[] }
  | { type: 'blockquote'; blocks: MarkdownBlockNode[] }
  | { type: 'table'; headers: InlineNode[][]; rows: InlineNode[][][]; aligns: Array<'left' | 'center' | 'right'> }
  | { type: 'hr' }
  | { type: 'image'; alt: string; url: string };

/** Strip internal Quick-Chat hidden metadata comments from visible markdown */
export function stripHiddenMetadata(raw: string): string {
  return raw
    .replace(/<!--\s*attachments:[\s\S]*?-->/g, '')
    .replace(/<!--\s*image-descriptions:[\s\S]*?-->/g, '')
    .replace(/<!--\s*skill-context:[\s\S]*?-->/g, '')
    .replace(/<!--\s*(?:attachments|image-descriptions|skill-context):[\s\S]*$/g, '')
    .trim();
}

/** Parse inline Markdown recursively: code, math, links, images, bold, italic, strike, bare URLs */
export function parseInline(input: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;
  let textBuf = '';

  const flushText = () => {
    if (textBuf) {
      nodes.push({ type: 'text', text: textBuf });
      textBuf = '';
    }
  };

  while (i < input.length) {
    const rest = input.slice(i);

    // Escaped markdown punctuation
    if (input[i] === '\\' && i + 1 < input.length && /[\\`*_{}[\]()#+\-.!~$|]/.test(input[i + 1])) {
      textBuf += input[i + 1];
      i += 2;
      continue;
    }

    // Inline code: `...` or ``...``
    if (input[i] === '`') {
      const tickMatch = rest.match(/^(`+)/);
      if (tickMatch) {
        const delim = tickMatch[1];
        const endIdx = input.indexOf(delim, i + delim.length);
        if (endIdx !== -1) {
          flushText();
          const codeText = input.slice(i + delim.length, endIdx).replace(/^ (.*) $/, '$1');
          nodes.push({ type: 'code', text: codeText });
          i = endIdx + delim.length;
          continue;
        }
      }
    }

    // Inline LaTeX math: \(...\)
    if (rest.startsWith('\\(')) {
      const endIdx = input.indexOf('\\)', i + 2);
      if (endIdx !== -1) {
        flushText();
        nodes.push({ type: 'math', tex: input.slice(i + 2, endIdx) });
        i = endIdx + 2;
        continue;
      }
    }

    // Inline LaTeX math: $...$ (single dollar, not starting/ending with space, not currency like $100)
    if (input[i] === '$' && input[i + 1] !== '$' && input[i + 1] !== ' ') {
      const mathMatch = rest.match(/^\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/);
      if (mathMatch) {
        flushText();
        nodes.push({ type: 'math', tex: mathMatch[1] });
        i += mathMatch[0].length;
        continue;
      }
    }

    // Inline image: ![alt](url)
    if (input[i] === '!' && input[i + 1] === '[') {
      const imgMatch = rest.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/);
      if (imgMatch) {
        flushText();
        nodes.push({ type: 'image', alt: imgMatch[1], url: imgMatch[2] });
        i += imgMatch[0].length;
        continue;
      }
    }

    // Markdown link: [label](url)
    if (input[i] === '[') {
      const linkMatch = rest.match(/^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/);
      if (linkMatch) {
        flushText();
        nodes.push({
          type: 'link',
          label: parseInline(linkMatch[1]),
          url: linkMatch[2],
        });
        i += linkMatch[0].length;
        continue;
      }
    }

    // Bold + Italic: ***...***
    if (rest.startsWith('***')) {
      const endIdx = input.indexOf('***', i + 3);
      if (endIdx !== -1 && endIdx > i + 3) {
        flushText();
        nodes.push({
          type: 'strong',
          children: [{ type: 'em', children: parseInline(input.slice(i + 3, endIdx)) }],
        });
        i = endIdx + 3;
        continue;
      }
    }

    // Bold: **...** or __...__
    if (rest.startsWith('**') || rest.startsWith('__')) {
      const delim = rest.slice(0, 2);
      const endIdx = input.indexOf(delim, i + 2);
      if (endIdx !== -1 && endIdx > i + 2) {
        flushText();
        nodes.push({ type: 'strong', children: parseInline(input.slice(i + 2, endIdx)) });
        i = endIdx + 2;
        continue;
      }
    }

    // Strikethrough: ~~...~~
    if (rest.startsWith('~~')) {
      const endIdx = input.indexOf('~~', i + 2);
      if (endIdx !== -1 && endIdx > i + 2) {
        flushText();
        nodes.push({ type: 'strike', children: parseInline(input.slice(i + 2, endIdx)) });
        i = endIdx + 2;
        continue;
      }
    }

    // Italic: *...* (avoid matching mid-word multiplication or lone asterisk followed by space)
    if (input[i] === '*' && input[i + 1] !== '*' && input[i + 1] !== ' ') {
      const endIdx = findClosingSingleStar(input, i + 1);
      if (endIdx !== -1) {
        flushText();
        nodes.push({ type: 'em', children: parseInline(input.slice(i + 1, endIdx)) });
        i = endIdx + 1;
        continue;
      }
    }

    // Bare HTTP(S) URL
    if (rest.startsWith('http://') || rest.startsWith('https://')) {
      const urlMatch = rest.match(/^https?:\/\/[^\s<>()[\]"'`,;]+/);
      if (urlMatch) {
        const cleanUrl = urlMatch[0].replace(/[.)!,?:;]+$/, '');
        flushText();
        nodes.push({
          type: 'link',
          label: [{ type: 'text', text: cleanUrl }],
          url: cleanUrl,
        });
        i += cleanUrl.length;
        continue;
      }
    }

    textBuf += input[i];
    i++;
  }

  flushText();
  return nodes;
}

function findClosingSingleStar(str: string, start: number): number {
  for (let idx = start; idx < str.length; idx++) {
    if (str[idx] === '\\') {
      idx++;
      continue;
    }
    if (str[idx] === '*' && str[idx - 1] !== ' ' && str[idx + 1] !== '*') {
      return idx;
    }
    if (str[idx] === '\n') return -1;
  }
  return -1;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return false;
  if (cells.length === 1 && !trimmed.startsWith('|')) return false;
  return cells.every((c) => /^:?-{1,}:?$/.test(c.trim()));
}

function parseTableCell(raw: string): InlineNode[] {
  const normalized = raw.replace(/<br\s*\/?>/gi, '\n');
  return parseInline(normalized);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAligns(sepLine: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(sepLine).map((cell) => {
    const c = cell.trim();
    if (c.startsWith(':') && c.endsWith(':')) return 'center';
    if (c.endsWith(':')) return 'right';
    return 'left';
  });
}

const LIST_LINE_RE = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/;
const HR_RE = /^\s*(?:[-*_]\s*){3,}$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const STANDALONE_IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/;

/**
 * Pure-TS block Markdown parser optimized for LLM streaming & clean native typography.
 */
export function parseMarkdown(rawInput: string): MarkdownBlockNode[] {
  const cleaned = stripHiddenMetadata(rawInput).replace(/\r\n?/g, '\n');
  if (!cleaned) return [];

  const lines = cleaned.split('\n');
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block: ```lang or ~~~lang (also tolerates unclosed fence while streaming)
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})\s*([^\s`~]*)/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const language = (fenceMatch[2] || '').toLowerCase();
      const closeRe = new RegExp(`^\\s*${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // Block display math: $$...$$ or \[...\]
    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const isDollar = trimmed.startsWith('$$');
      const endToken = isDollar ? '$$' : '\\]';
      const innerFirst = trimmed.slice(2).trim();
      if (innerFirst.endsWith(endToken) && innerFirst.length > endToken.length) {
        blocks.push({ type: 'math_block', tex: innerFirst.slice(0, -endToken.length).trim() });
        i++;
        continue;
      }
      const mathLines: string[] = [];
      if (innerFirst) mathLines.push(innerFirst);
      i++;
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (cur === endToken) {
          i++;
          break;
        }
        if (cur.endsWith(endToken)) {
          mathLines.push(cur.slice(0, -endToken.length));
          i++;
          break;
        }
        mathLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'math_block', tex: mathLines.join('\n').trim() });
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        inlines: parseInline(headingMatch[2]),
      });
      i++;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Standalone image line
    const imgMatch = trimmed.match(STANDALONE_IMAGE_RE);
    if (imgMatch) {
      blocks.push({ type: 'image', alt: imgMatch[1], url: imgMatch[2] });
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseMarkdown(quoteLines.join('\n')),
      });
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const rawHeaders = splitTableRow(line);
      const rawAligns = parseTableAligns(lines[i + 1]);
      i += 2;
      const rawRows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rawRows.push(splitTableRow(lines[i]));
        i++;
      }
      const colCount = Math.max(
        rawHeaders.length,
        rawAligns.length,
        ...rawRows.map((r) => r.length),
      );
      const headerCells: InlineNode[][] = Array.from({ length: colCount }, (_, c) =>
        parseTableCell(rawHeaders[c] ?? ''),
      );
      const aligns: Array<'left' | 'center' | 'right'> = Array.from(
        { length: colCount },
        (_, c) => rawAligns[c] ?? 'left',
      );
      const rows: InlineNode[][][] = rawRows.map((r) =>
        Array.from({ length: colCount }, (_, c) => parseTableCell(r[c] ?? '')),
      );
      blocks.push({ type: 'table', headers: headerCells, rows, aligns });
      continue;
    }

    // Ordered or Unordered list
    if (LIST_LINE_RE.test(line)) {
      const items: ListItemNode[] = [];
      while (i < lines.length) {
        const l = lines[i];
        const m = l.match(LIST_LINE_RE);
        if (m) {
          const indentSpaces = m[1].replace(/\t/g, '  ').length;
          const depth = Math.min(3, Math.floor(indentSpaces / 2));
          const ordered = Boolean(m[3]);
          const index = ordered ? parseInt(m[3], 10) : 0;
          let content = m[4];
          let checked: boolean | undefined;

          if (!ordered) {
            const taskMatch = content.match(/^\[([ xX])\]\s+(.*)$/);
            if (taskMatch) {
              checked = taskMatch[1].toLowerCase() === 'x';
              content = taskMatch[2];
            }
          }

          // Collect wrapped continuation lines belonging to this list item
          const contLines = [content];
          i++;
          while (i < lines.length) {
            const nextLine = lines[i];
            const nextTrimmed = nextLine.trim();
            if (!nextTrimmed) {
              // Blank line: check if the list continues right after
              if (i + 1 < lines.length && LIST_LINE_RE.test(lines[i + 1])) {
                i++;
              }
              break;
            }
            if (
              LIST_LINE_RE.test(nextLine) ||
              HEADING_RE.test(nextTrimmed) ||
              /^\s*(`{3,}|~{3,})/.test(nextLine) ||
              nextTrimmed.startsWith('>') ||
              HR_RE.test(nextTrimmed)
            ) {
              break;
            }
            // Continuation line indented under the list item
            if (/^\s{2,}/.test(nextLine)) {
              contLines.push(nextTrimmed);
              i++;
            } else {
              break;
            }
          }

          items.push({
            ordered,
            index,
            depth,
            checked,
            inlines: parseInline(contLines.join(' ')),
          });
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // Regular paragraph: gather until blank line or block starter
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const nextLine = lines[i];
      const nextTrimmed = nextLine.trim();
      if (!nextTrimmed) break;
      if (
        HEADING_RE.test(nextTrimmed) ||
        /^\s*(`{3,}|~{3,})/.test(nextLine) ||
        nextTrimmed.startsWith('$$') ||
        nextTrimmed.startsWith('\\[') ||
        nextTrimmed.startsWith('>') ||
        HR_RE.test(nextTrimmed) ||
        STANDALONE_IMAGE_RE.test(nextTrimmed) ||
        LIST_LINE_RE.test(nextLine) ||
        (nextLine.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(nextTrimmed);
      i++;
    }
    blocks.push({
      type: 'paragraph',
      inlines: parseInline(paraLines.join('\n')),
    });
  }

  return blocks;
}
