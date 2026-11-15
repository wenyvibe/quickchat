import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import ts from 'typescript';
import katex from 'katex';

async function importMarkdownUtils() {
  const source = await readFile(new URL('../src/utils/markdown.ts', import.meta.url), 'utf8');
  const transformed = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  }).outputText;

  const dir = join(tmpdir(), 'quick-chat-tests');
  await mkdir(dir, { recursive: true });
  const modulePath = join(dir, `markdown-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  await writeFile(modulePath, transformed);
  return import(`file:///${modulePath.replaceAll('\\', '/')}`);
}

async function buildMarkdownRenderer() {
  const buildRoot = fileURLToPath(new URL('.transpiled/', import.meta.url));
  await mkdir(buildRoot, { recursive: true });
  const buildDir = await mkdtemp(join(buildRoot, 'markdown-'));
  const sources = ['utils/remark-latex-math.ts', 'components/chat/markdown-blocks.tsx'];

  for (const path of sources) {
    const source = await readFile(new URL('../src/' + path, import.meta.url), 'utf8');
    const output = ts.transpileModule(source, {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    const outputPath = join(buildDir, path.replace(/\.tsx?$/, '.js'));
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, output);
  }

  return pathToFileURL(join(buildDir, 'components/chat/markdown-blocks.js')).href;
}

function assertKatexClean(markdown) {
  const inlineMath = [...markdown.matchAll(/\$([^$\n]+)\$/g)].map((match) => match[1]);
  assert.ok(inlineMath.length > 0, 'expected inline math in normalized markdown');

  for (const expression of inlineMath) {
    assert.doesNotThrow(() => katex.renderToString(expression));
    assert.ok(!expression.includes('$'), 'math expression should not contain delimiter characters');
  }
}

function assertMarkdownRendersWithoutKatexError(markdown) {
  const html = renderToStaticMarkup(
    React.createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkGfm, remarkMath, remarkBreaks],
        rehypePlugins: [rehypeKatex],
      },
      markdown
    )
  );

  assert.ok(!html.includes('katex-error'), 'markdown should render without KaTeX errors');
}

test('normalizeMarkdownMath repairs single-line math opened with double dollar and closed with single dollar', async () => {
  const { normalizeMarkdownMath } = await importMarkdownUtils();

  const input = [
    "- $$\\text{SELECT}(B' \\rightarrow \\varepsilon) = \\text{FOLLOW}(B') = \\{a, \\}$",
    '- $$\\{a\\} \\cap \\{\\} = \\emptyset$',
  ].join('\n');

  const normalized = normalizeMarkdownMath(input);

  assert.equal(normalized, [
    "- $\\text{SELECT}(B' \\rightarrow \\varepsilon) = \\text{FOLLOW}(B') = \\{a, \\}$",
    '- $\\{a\\} \\cap \\{\\} = \\emptyset$',
  ].join('\n'));
  assertKatexClean(normalized);
});

test('normalizeMarkdownMath repairs single-line math closed with double dollar', async () => {
  const { normalizeMarkdownMath } = await importMarkdownUtils();

  const input = [
    "- $\\text{SELECT}(S'\\rightarrow \\varepsilon) = \\text{FOLLOW}(S') = \\{\\}$$",
    '- $\\{a\\} \\cap \\{\\} = \\emptyset$$(no conflict)',
  ].join('\n');

  const normalized = normalizeMarkdownMath(input);

  assert.equal(normalized, [
    "- $\\text{SELECT}(S'\\rightarrow \\varepsilon) = \\text{FOLLOW}(S') = \\{\\}$",
    '- $\\{a\\} \\cap \\{\\} = \\emptyset$(no conflict)',
  ].join('\n'));
  assertKatexClean(normalized);
});

test('normalizeMarkdownMath preserves valid single-line double-dollar math', async () => {
  const { normalizeMarkdownMath } = await importMarkdownUtils();

  const input = [
    "- $$\\text{SELECT}(S'\\rightarrow aB) = \\text{FIRST}(aB) = \\{a\\}$$",
    '- $$\\{a\\} \\cap \\{\\} = \\emptyset$$(no conflict)',
  ].join('\n');

  const normalized = normalizeMarkdownMath(input);

  assert.equal(normalized, input);
  assertKatexClean(normalized);
});

test('normalizeMarkdownMath keeps escaped dollar signs inside math from closing the delimiter', async () => {
  const { normalizeMarkdownMath } = await importMarkdownUtils();

  const input = [
    "- $\\text{SELECT}(S' \\rightarrow \\varepsilon) = \\text{FOLLOW}(S') = \\{\\$\\}$",
    '- $\\{a\\} \\cap \\{\\$\\} = \\emptyset$(no conflict)',
    '| $B$ | $\\{a, \\$\\}$ |',
  ].join('\n');

  const normalized = normalizeMarkdownMath(input);

  assert.equal(normalized, [
    "- $\\text{SELECT}(S' \\rightarrow \\varepsilon) = \\text{FOLLOW}(S') = \\{\\char\"24\\}$",
    '- $\\{a\\} \\cap \\{\\char\"24\\} = \\emptyset$(no conflict)',
    '| $B$ | $\\{a, \\char\"24\\}$ |',
  ].join('\n'));
  assertKatexClean(normalized);
  assertMarkdownRendersWithoutKatexError(normalized);
});

test('chat renders LaTeX delimiters in both complete and streamed messages', async () => {
  const { normalizeStreamingMarkdown } = await importMarkdownUtils();
  const { MarkdownBlock, splitMarkdownBlocks } = await import(await buildMarkdownRenderer());
  const input = normalizeStreamingMarkdown([
    String.raw`设原始权重为 \(W_0\in\mathbb{R}^{d\times k}\)，LoRA 冻结 \(W_0\)。`,
    '',
    String.raw`\[`,
    String.raw`W=W_0+\Delta W,\qquad`,
    '',
    String.raw`\Delta W=BA,`,
    String.raw`\]`,
    '',
    '其中',
    '',
    String.raw`\[`,
    String.raw`B\in\mathbb{R}^{d\times r},\qquad`,
    String.raw`A\in\mathbb{R}^{r\times k},`,
    String.raw`\]`,
    '',
    '因此',
    String.raw`\[\operatorname{rank}(\Delta W)\le r.\]`,
  ].join('\n'));
  const render = (content) => renderToStaticMarkup(React.createElement(MarkdownBlock, { content }));
  const blocks = splitMarkdownBlocks(input);

  assert.equal(blocks.length, 5);
  assert.match(blocks[1], /\\qquad\n\n\\Delta W/);
  for (const html of [render(input), blocks.map(render).join('')]) {
    assert.equal((html.match(/class="katex"/g) ?? []).length, 5);
    assert.equal((html.match(/class="katex-display"/g) ?? []).length, 3);
    assert.doesNotMatch(html, /katex-error/);
  }
});

test('LaTeX syntax preserves code and escapes alongside existing dollar math', async () => {
  const { MarkdownBlock } = await import(await buildMarkdownRenderer());
  const input = [
    '`' + String.raw`\(x\)` + '`',
    '',
    '~~~latex',
    String.raw`\[z\]`,
    '~~~',
    '',
    '    ' + String.raw`\(y\)`,
    '',
    String.raw`\\(literal\\) and $a^2$.`,
    '',
    '$$',
    'b^2',
    '$$',
    '',
    String.raw`> \[`,
    '> c^2',
    String.raw`> \]`,
    '',
    String.raw`\[`,
    '',
    '- List after an unfinished formula',
  ].join('\n');
  const html = renderToStaticMarkup(React.createElement(MarkdownBlock, { content: input }));

  assert.equal((html.match(/class="katex"/g) ?? []).length, 3);
  assert.equal((html.match(/class="katex-display"/g) ?? []).length, 2);
  assert.ok(html.includes(String.raw`<code>\(x\)</code>`));
  assert.ok(html.includes(String.raw`\[z\]`));
  assert.ok(html.includes(String.raw`\(y\)`));
  assert.ok(html.includes(String.raw`\(literal\)`));
  assert.match(html, /<li>List after an unfinished formula<\/li>/);
  assert.doesNotMatch(html, /katex-error/);
});

test('multiline LaTeX renders with the parser assertions enabled in Vite dev mode', async () => {
  const rendererUrl = await buildMarkdownRenderer();
  const input = [
    String.raw`行内 \(a`,
    String.raw`+b\)。`,
    '',
    String.raw`> \[`,
    String.raw`> x^2`,
    '>',
    String.raw`> +y^2`,
    String.raw`> \]` + '\t',
  ].join('\r\n');
  const html = execFileSync(process.execPath, [
    '--conditions=development',
    '--input-type=module',
    '--eval',
    `import React from 'react';
     import { renderToStaticMarkup } from 'react-dom/server';
     const { MarkdownBlock } = await import(process.argv[1]);
     process.stdout.write(renderToStaticMarkup(
       React.createElement(MarkdownBlock, { content: process.argv[2] })
     ));`,
    rendererUrl,
    input,
  ], { cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 5000 });

  assert.equal((html.match(/class="katex"/g) ?? []).length, 2);
  assert.match(html, /class="katex-display"/);
  assert.doesNotMatch(html, /katex-error/);
});
