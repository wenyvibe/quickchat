import type { InlineNode } from './markdownParser';
import { formatLatexToUnicode } from './math';

export interface TableLayoutInput {
  headers: InlineNode[][];
  rows: InlineNode[][][];
  availableWidth: number;
  compact?: boolean;
}

export interface TableLayoutResult {
  colCount: number;
  colWidths: number[];
  totalWidth: number;
  needsScroll: boolean;
}

interface MeasureState {
  curLineWidth: number;
  maxLineWidth: number;
  curWordWidth: number;
  maxWordWidth: number;
}

function measureTextSegment(
  text: string,
  fontSize: number,
  scale: number,
  state: MeasureState,
): void {
  for (const ch of text) {
    if (ch === '\n') {
      if (state.curLineWidth > state.maxLineWidth) {
        state.maxLineWidth = state.curLineWidth;
      }
      state.curLineWidth = 0;
      state.curWordWidth = 0;
      continue;
    }

    const code = ch.codePointAt(0) ?? 0;
    let width: number;
    let breaksWord = false;

    if (code >= 0x2e80) {
      // CJK ideographs, kana, hangul, full-width punctuation, emoji
      width = fontSize * 1.04 * scale;
      breaksWord = true;
    } else if (ch === ' ' || ch === '\t') {
      width = fontSize * 0.32 * scale;
      breaksWord = true;
    } else if ('/-'.includes(ch)) {
      width = fontSize * 0.42 * scale;
      breaksWord = true;
    } else if ("ilI1.,:;'!|()[]{}".includes(ch)) {
      width = fontSize * 0.38 * scale;
    } else if (
      (code >= 65 && code <= 90) ||
      '@#%&'.includes(ch)
    ) {
      // Uppercase ASCII & wider symbols
      width = fontSize * 0.68 * scale;
    } else {
      width = fontSize * 0.58 * scale;
    }

    state.curLineWidth += width;
    if (state.curLineWidth > state.maxLineWidth) {
      state.maxLineWidth = state.curLineWidth;
    }

    if (breaksWord) {
      state.curWordWidth = 0;
    } else {
      state.curWordWidth += width;
      if (state.curWordWidth > state.maxWordWidth) {
        state.maxWordWidth = state.curWordWidth;
      }
    }
  }
}

function measureInlineList(
  nodes: InlineNode[],
  fontSize: number,
  scale: number,
  state: MeasureState,
): void {
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        measureTextSegment(node.text, fontSize, scale, state);
        break;
      case 'strong':
        measureInlineList(node.children, fontSize, scale * 1.06, state);
        break;
      case 'em':
      case 'strike':
        measureInlineList(node.children, fontSize, scale, state);
        break;
      case 'link':
        measureInlineList(node.label, fontSize, scale, state);
        break;
      case 'code': {
        const codeFontSize = Math.max(11.5, fontSize - 1.5);
        const tokenWidth = node.text.length * codeFontSize * 0.64 * scale + 10;
        state.curLineWidth += tokenWidth;
        if (state.curLineWidth > state.maxLineWidth) {
          state.maxLineWidth = state.curLineWidth;
        }
        if (node.text.length <= 20 && !node.text.includes('\n')) {
          if (tokenWidth > state.maxWordWidth) {
            state.maxWordWidth = tokenWidth;
          }
        }
        state.curWordWidth = 0;
        break;
      }
      case 'math':
        measureTextSegment(formatLatexToUnicode(node.tex), fontSize, scale * 1.04, state);
        break;
      case 'image':
        measureTextSegment(node.alt || '[图片]', fontSize, scale, state);
        break;
    }
  }
}

function measureCell(
  nodes: InlineNode[] | undefined,
  fontSize: number,
  isHeader: boolean,
): { lineWidth: number; wordWidth: number } {
  if (!nodes || nodes.length === 0) {
    return { lineWidth: 0, wordWidth: 0 };
  }
  const state: MeasureState = {
    curLineWidth: 0,
    maxLineWidth: 0,
    curWordWidth: 0,
    maxWordWidth: 0,
  };
  measureInlineList(nodes, fontSize, isHeader ? 1.06 : 1, state);
  return {
    lineWidth: state.maxLineWidth,
    wordWidth: state.maxWordWidth,
  };
}

function finalizeFitWidths(rawWidths: number[], targetWidth: number): number[] {
  const n = rawWidths.length;
  if (n === 0) return [];
  const rounded = rawWidths.map((w) => Math.max(1, Math.round(w)));
  let sumPrev = 0;
  for (let i = 0; i < n - 1; i++) {
    sumPrev += rounded[i];
  }
  rounded[n - 1] = Math.max(1, targetWidth - sumPrev);
  return rounded;
}

/**
 * Computes deterministic, content-aware column widths so every header cell and body cell
 * in the same column share an exact width (guaranteeing vertical alignment across rows).
 *
 * - Compact/2-column tables fit cleanly inside `availableWidth` without horizontal scrolling.
 * - Multi-column / wide tables allocate comfortable readable column widths and scroll
 *   horizontally instead of squashing text into unreadable narrow slivers.
 */
export function computeTableLayout({
  headers,
  rows,
  availableWidth,
  compact = false,
}: TableLayoutInput): TableLayoutResult {
  const colCount = Math.max(headers.length, ...rows.map((r) => r.length), 0);
  if (colCount === 0) {
    return { colCount: 0, colWidths: [], totalWidth: 0, needsScroll: false };
  }

  const safeAvail = Math.max(160, availableWidth);
  if (colCount === 1) {
    return {
      colCount: 1,
      colWidths: [safeAvail],
      totalWidth: safeAvail,
      needsScroll: false,
    };
  }

  const fontSize = compact ? 12.5 : 13.5;
  const cellPadX = compact ? 20 : 24;
  const safetyBuffer = 6;
  const minFloor = compact ? 52 : 58;
  const headerCap = compact ? 112 : 128;
  const wordCap = compact ? 136 : 156;
  const proseMin = colCount <= 2 ? (compact ? 104 : 118) : (compact ? 94 : 108);
  const maxCap = colCount <= 2 ? (compact ? 220 : 260) : (compact ? 196 : 228);

  const headerWidths: number[] = [];
  const naturalMaxWidths: number[] = [];
  const p75Widths: number[] = [];
  const minComfortWidths: number[] = [];
  const idealWidths: number[] = [];

  for (let c = 0; c < colCount; c++) {
    const headerMeasure = measureCell(headers[c], fontSize, true);
    const headerSingleW = headerMeasure.lineWidth + cellPadX + safetyBuffer;
    let maxWordW = headerMeasure.wordWidth;

    const allLineWidths: number[] = [headerSingleW];
    for (let r = 0; r < rows.length; r++) {
      const m = measureCell(rows[r]?.[c], fontSize, false);
      allLineWidths.push(m.lineWidth + cellPadX + safetyBuffer);
      if (m.wordWidth > maxWordW) {
        maxWordW = m.wordWidth;
      }
    }

    const naturalMaxW = Math.max(...allLineWidths);
    const sorted = [...allLineWidths].sort((a, b) => a - b);
    const p75W = sorted[Math.floor((sorted.length - 1) * 0.75)] ?? naturalMaxW;

    const headerMinW = Math.min(headerSingleW, headerCap);
    const wordMinW = Math.min(maxWordW + cellPadX + safetyBuffer, wordCap);
    const rawMin = Math.max(
      minFloor,
      headerMinW,
      wordMinW,
      Math.min(naturalMaxW, proseMin),
    );
    const minComfortW = Math.min(rawMin, Math.max(naturalMaxW, minFloor, wordMinW));
    const idealW = Math.max(minComfortW, Math.min(naturalMaxW, maxCap));

    headerWidths.push(headerSingleW);
    naturalMaxWidths.push(naturalMaxW);
    p75Widths.push(p75W);
    minComfortWidths.push(minComfortW);
    idealWidths.push(idealW);
  }

  const sumMin = minComfortWidths.reduce((acc, w) => acc + w, 0);
  const sumIdeal = idealWidths.reduce((acc, w) => acc + w, 0);

  // Mode 1: All columns fit comfortably at ideal single-line widths — stretch gently to fill 100%
  if (sumIdeal <= safeAvail) {
    const extra = safeAvail - sumIdeal;
    const weights = naturalMaxWidths.map((w) => Math.max(w, 60));
    const totalWeight = weights.reduce((acc, w) => acc + w, 0);
    const raw = idealWidths.map((w, idx) => w + (extra * weights[idx]) / totalWeight);
    const colWidths = finalizeFitWidths(raw, safeAvail);
    return {
      colCount,
      colWidths,
      totalWidth: safeAvail,
      needsScroll: false,
    };
  }

  // Mode 2: Fits cleanly within viewport via balanced text wrapping — zero horizontal scrolling
  if (sumMin <= safeAvail) {
    const budget = safeAvail - sumMin;
    const weights = naturalMaxWidths.map((nat, idx) => Math.max(0, nat - minComfortWidths[idx]));
    const totalWeight = weights.reduce((acc, w) => acc + w, 0);
    const raw = minComfortWidths.map((minW, idx) =>
      totalWeight > 0
        ? minW + (budget * weights[idx]) / totalWeight
        : minW + budget / colCount,
    );
    const colWidths = finalizeFitWidths(raw, safeAvail);
    return {
      colCount,
      colWidths,
      totalWidth: safeAvail,
      needsScroll: false,
    };
  }

  // Mode 3: Wide / multi-column table — allocate comfortable scrollable widths
  const scrollTargetThreshold = compact ? 150 : 170;
  const scrollWidths = minComfortWidths.map((minW, idx) => {
    const nat = naturalMaxWidths[idx];
    const target =
      nat <= scrollTargetThreshold
        ? nat
        : Math.max(
            scrollTargetThreshold,
            Math.min(Math.max(p75Widths[idx] * 1.15, nat * 0.72, headerWidths[idx] + 4), maxCap),
          );
    return Math.round(Math.max(minW, target));
  });

  const totalWidth = scrollWidths.reduce((acc, w) => acc + w, 0);
  return {
    colCount,
    colWidths: scrollWidths,
    totalWidth,
    needsScroll: totalWidth > safeAvail + 1,
  };
}
