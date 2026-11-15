import type { Handle } from 'mdast-util-from-markdown';
import type { State, Tokenizer } from 'micromark-util-types';
import type remarkParse from 'remark-parse';

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    latexMathText: 'latexMathText';
    latexMathBlock: 'latexMathBlock';
    latexMathLineEnding: 'latexMathLineEnding';
    latexMathData: 'latexMathData';
  }
}

const BACKSLASH = 92;
const OPEN_PAREN = 40;
const CLOSE_PAREN = 41;
const OPEN_BRACKET = 91;
const CLOSE_BRACKET = 93;

function tokenizeMath(block: boolean): Tokenizer {
  const tokenType = block ? 'latexMathBlock' : 'latexMathText';

  return function (effects, ok, nok) {
    const context = this;
    let opening: number;
    let closing: number;
    let bodyStart: number;

    const start: State = (code) => {
      effects.enter(tokenType);
      effects.consume(code);
      return open;
    };

    const open: State = (code) => {
      if (code !== OPEN_BRACKET && (block || code !== OPEN_PAREN)) return nok(code);
      opening = code;
      closing = code === OPEN_BRACKET ? CLOSE_BRACKET : CLOSE_PAREN;
      effects.consume(code);
      bodyStart = context.now().offset;
      return startBody;
    };

    const startBody: State = (code) => {
      if (code === null || (block && context.parser.lazy[context.now().line])) return nok(code);
      if (code < -2) return lineEnding(code);
      effects.enter('latexMathData');
      return body(code);
    };

    const body: State = (code) => {
      if (code === null) return nok(code);
      if (code < -2) {
        effects.exit('latexMathData');
        return lineEnding(code);
      }
      effects.consume(code);
      return code === BACKSLASH ? afterBackslash : body;
    };

    const afterBackslash: State = (code) => {
      if (code === closing) {
        if (context.now().offset === bodyStart + 1) return nok(code);
        effects.consume(code);
        return block ? endOfLine : end;
      }
      if (code === opening) return nok(code);
      if (code === BACKSLASH) {
        effects.consume(code);
        return body;
      }
      return body(code);
    };

    const lineEnding: State = (code) => {
      // Micromark uses a separate token at each Markdown line boundary.
      effects.enter('latexMathLineEnding');
      effects.consume(code);
      effects.exit('latexMathLineEnding');
      return startBody;
    };

    const endOfLine: State = (code) => {
      // Micromark represents tabs and their expanded spaces with -2 and -1.
      if (code === 32 || code === -2 || code === -1) {
        effects.consume(code);
        return endOfLine;
      }
      return code === null || code < -2 ? end(code) : nok(code);
    };

    const end: State = (code) => {
      effects.exit('latexMathData');
      effects.exit(tokenType);
      return ok(code);
    };

    return start;
  };
}

const enterMath: Handle = function (token) {
  const source = this.sliceSerialize(token).trimEnd();
  const value = source.slice(2, -2).trim();
  const className = [source[1] === '[' ? 'math-display' : 'math-inline'];
  const text = { type: 'text' as const, value };

  if (token.type === 'latexMathBlock') {
    this.enter({
      type: 'math',
      meta: null,
      value,
      data: {
        hName: 'pre',
        hChildren: [{ type: 'element', tagName: 'code', properties: { className }, children: [text] }],
      },
    }, token);
  } else {
    this.enter({
      type: 'inlineMath',
      value,
      data: { hName: 'code', hProperties: { className }, hChildren: [text] },
    }, token);
  }
};

const exitMath: Handle = function (token) {
  this.exit(token);
};

export function remarkLatexMath(this: ThisParameterType<typeof remarkParse>): void {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({
    text: { [BACKSLASH]: { tokenize: tokenizeMath(false) } },
    flow: { [BACKSLASH]: { tokenize: tokenizeMath(true) } },
  });
  (data.fromMarkdownExtensions ??= []).push({
    enter: { latexMathText: enterMath, latexMathBlock: enterMath },
    exit: { latexMathText: exitMath, latexMathBlock: exitMath },
  });
}
