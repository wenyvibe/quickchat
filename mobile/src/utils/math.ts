const GREEK_AND_SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  infty: '∞', partial: '∂', nabla: '∇', pm: '±', mp: '∓',
  times: '×', div: '÷', cdot: '·', cdots: '⋯', ldots: '…', dots: '…',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈',
  equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅',
  forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐',
  leftrightarrow: '↔', Leftrightarrow: '⇔', mapsto: '↦',
  sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮',
  degree: '°', angle: '∠', perp: '⊥', parallel: '∥',
  mathbbR: 'ℝ', mathbbN: 'ℕ', mathbbZ: 'ℤ', mathbbQ: 'ℚ', mathbbC: 'ℂ',
};

const SUPERSCRIPTS: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶',
  '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽',
  ')': '⁾', n: 'ⁿ', i: 'ⁱ', x: 'ˣ', T: 'ᵀ',
};

const SUBSCRIPTS: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆',
  '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '=': '₌', '(': '₍',
  ')': '₎', a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ',
  m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ',
  v: 'ᵥ', x: 'ₓ',
};

function mapScript(str: string, table: Record<string, string>, fallbackPrefix: string): string {
  const chars = [...str];
  if (chars.every((c) => table[c] !== undefined)) {
    return chars.map((c) => table[c]).join('');
  }
  return str.length > 1 ? `${fallbackPrefix}(${str})` : `${fallbackPrefix}${str}`;
}

/**
 * Formats LaTeX expressions into clean, readable Unicode typography suitable for
 * crisp native rendering without WebView layout jank.
 */
export function formatLatexToUnicode(input: string): string {
  let out = input.trim();

  // Strip sizing & spacing commands
  out = out.replace(/\\(left|right|big|Big|bigg|Bigg)\b/g, '');
  out = out.replace(/\\[,;:!]/g, ' ');
  out = out.replace(/\\quad\b/g, '  ').replace(/\\qquad\b/g, '    ');

  // \mathbb{R}, \text{...}, \mathrm{...}, \mathbf{...}
  out = out.replace(/\\mathbb\{([RNZQC])\}/g, (_, ch: string) => GREEK_AND_SYMBOLS[`mathbb${ch}`] ?? ch);
  out = out.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g, '$1');

  // \frac{a}{b} (iterate up to 3 levels for nested fractions)
  for (let i = 0; i < 3; i++) {
    const next = out.replace(/\\d?frac\{([^{}]+)\}\{([^{}]+)\}/g, (_, num: string, den: string) => {
      const n = num.length > 1 && /[+\-\s]/.test(num) ? `(${num})` : num;
      const d = den.length > 1 && /[+\-\s]/.test(den) ? `(${den})` : den;
      return `${n}/${d}`;
    });
    if (next === out) break;
    out = next;
  }

  // \sqrt[n]{x} and \sqrt{x}
  out = out.replace(/\\sqrt\[([^\]]+)\]\{([^{}]+)\}/g, (_, n: string, x: string) => `${mapScript(n, SUPERSCRIPTS, '^')}√(${x})`);
  out = out.replace(/\\sqrt\{([^{}]+)\}/g, (_, x: string) => (x.length <= 2 ? `√${x}` : `√(${x})`));

  // Symbols & Greek letters
  out = out.replace(/\\([a-zA-Z]+)\b/g, (match, cmd: string) => {
    if (GREEK_AND_SYMBOLS[cmd]) return GREEK_AND_SYMBOLS[cmd];
    if (['sin', 'cos', 'tan', 'log', 'ln', 'exp', 'lim', 'max', 'min', 'arg', 'det', 'mod'].includes(cmd)) {
      return cmd;
    }
    return match;
  });

  // Escaped braces & percent
  out = out.replace(/\\([{}%_$#&])/g, '$1');

  // Superscripts & subscripts
  out = out.replace(/\^\{([^{}]+)\}/g, (_, s: string) => mapScript(s, SUPERSCRIPTS, '^'));
  out = out.replace(/\^([0-9a-zA-Z+-])/g, (_, s: string) => mapScript(s, SUPERSCRIPTS, '^'));
  out = out.replace(/_\{([^{}]+)\}/g, (_, s: string) => mapScript(s, SUBSCRIPTS, '_'));
  out = out.replace(/_([0-9a-zA-Z+-])/g, (_, s: string) => mapScript(s, SUBSCRIPTS, '_'));

  // Remove remaining plain grouping braces
  out = out.replace(/[{}]/g, '');
  return out.replace(/\s{2,}/g, ' ').trim();
}
