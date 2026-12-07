export type TokenType =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'comment'
  | 'number'
  | 'function'
  | 'punctuation';

export interface CodeToken {
  type: TokenType;
  value: string;
}

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'default', 'try', 'catch', 'finally', 'throw',
  'new', 'class', 'extends', 'implements', 'interface', 'type', 'enum', 'namespace',
  'import', 'export', 'from', 'as', 'async', 'await', 'yield', 'typeof', 'instanceof',
  'in', 'of', 'void', 'null', 'undefined', 'true', 'false', 'this', 'super', 'static',
  'public', 'private', 'protected', 'readonly', 'abstract', 'override',
  'def', 'lambda', 'pass', 'with', 'raise', 'None', 'True', 'False', 'and', 'or', 'not', 'is', 'elif',
  'fn', 'pub', 'mut', 'struct', 'impl', 'trait', 'match', 'use', 'mod', 'crate', 'where', 'loop',
  'func', 'package', 'chan', 'go', 'defer', 'select', 'range', 'map', 'make',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE',
  'CREATE', 'TABLE', 'INDEX', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'ORDER', 'BY',
  'GROUP', 'LIMIT', 'OFFSET', 'AND', 'OR', 'NOT', 'NULL', 'AS', 'DISTINCT', 'DESC', 'ASC',
  'select', 'from', 'where', 'insert', 'into', 'values', 'update', 'set', 'delete',
  'create', 'table', 'join', 'order', 'by', 'group', 'limit',
]);

const TOKEN_REGEX =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|--[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|\b[A-Za-z_$][\w$]*\b(?=\s*\()|\b[A-Za-z_$][\w$]*\b|[{}()[\].,:;?+\-*/%=<>!&|^~]+)/g;

export function tokenizeCodeLine(line: string, language: string): CodeToken[] {
  const isHashComment = ['python', 'py', 'bash', 'sh', 'zsh', 'yaml', 'yml', 'toml', 'ruby', 'rb', 'dockerfile', 'shell'].includes(language);
  const isSqlComment = language === 'sql';

  const tokens: CodeToken[] = [];
  let lastIndex = 0;
  TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = TOKEN_REGEX.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'plain', value: line.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    let type: TokenType = 'plain';

    if (
      raw.startsWith('//') ||
      raw.startsWith('/*') ||
      (isHashComment && raw.startsWith('#')) ||
      (isSqlComment && raw.startsWith('--'))
    ) {
      type = 'comment';
    } else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith('`')) {
      type = 'string';
    } else if (/^\d/.test(raw)) {
      type = 'number';
    } else if (/^[A-Za-z_$]/.test(raw)) {
      if (KEYWORDS.has(raw)) {
        type = 'keyword';
      } else if (line[match.index + raw.length] === '(') {
        type = 'function';
      } else {
        type = 'plain';
      }
    } else if (/^[{}()[\].,:;?+\-*/%=<>!&|^~]+$/.test(raw)) {
      type = 'punctuation';
    }

    tokens.push({ type, value: raw });
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ type: 'plain', value: line.slice(lastIndex) });
  }

  return tokens;
}
