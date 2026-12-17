const LATEX_SYMBOL_MAP: Readonly<Record<string, string>> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'ϕ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  times: '×',
  cdot: '·',
  div: '÷',
  pm: '±',
  mp: '∓',
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  neq: '≠',
  ne: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  simeq: '≃',
  cong: '≅',
  propto: '∝',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  sum: '∑',
  prod: '∏',
  int: '∫',
  oint: '∮',
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  varnothing: '∅',
  forall: '∀',
  exists: '∃',
  nexists: '∄',
  neg: '¬',
  land: '∧',
  lor: '∨',
  oplus: '⊕',
  otimes: '⊗',
  perp: '⊥',
  parallel: '∥',
  angle: '∠',
  degree: '°',
  circ: '∘',
  bullet: '•',
  star: '⋆',
  rightarrow: '→',
  to: '→',
  leftarrow: '←',
  gets: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  implies: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  iff: '⇔',
  mapsto: '↦',
  uparrow: '↑',
  downarrow: '↓',
  dots: '…',
  ldots: '…',
  cdots: '⋯',
  vdots: '⋮',
  ell: 'ℓ',
  hbar: 'ℏ',
  Re: 'ℜ',
  Im: 'ℑ',
  aleph: 'ℵ'
};

const SUPERSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
  T: 'ᵀ'
};

const SUBSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  h: 'ₕ',
  i: 'ᵢ',
  j: 'ⱼ',
  k: 'ₖ',
  l: 'ₗ',
  m: 'ₘ',
  n: 'ₙ',
  o: 'ₒ',
  p: 'ₚ',
  r: 'ᵣ',
  s: 'ₛ',
  t: 'ₜ',
  u: 'ᵤ',
  v: 'ᵥ',
  x: 'ₓ'
};

function convertScriptChars(
  raw: string,
  table: Readonly<Record<string, string>>,
  prefix: '^' | '_'
): string {
  const clean = raw.trim();
  if (!clean) return '';
  let mapped = '';
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === undefined) continue;
    const sub = table[ch];
    if (!sub) {
      return clean.length === 1 ? `${prefix}${clean}` : `${prefix}(${clean})`;
    }
    mapped += sub;
  }
  return mapped;
}

/**
 * Converts common LaTeX inline/display formulas into Unicode mathematical typography.
 */
export function prettifyLatexMath(expr: string): string {
  let out = expr.trim();
  if (!out) return '';

  out = out
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)\b/g, '')
    .replace(/\\(?:,|;|:|!|quad|qquad)\b/g, ' ')
    .replace(/\\(?:text|mathrm|mathbf|mathit|mathsf|mathtt|operatorname)\{([^{}]*)\}/g, '$1');

  for (let pass = 0; pass < 2; pass += 1) {
    out = out.replace(/\\(?:d|t)?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_m, num: string, den: string) => {
      const n = num.trim();
      const d = den.trim();
      const nWrap = /[+\-\s]/.test(n) && n.length > 1 ? `(${n})` : n;
      const dWrap = /[+\-*/\s]/.test(d) && d.length > 1 ? `(${d})` : d;
      return `${nWrap}/${dWrap}`;
    });
  }

  out = out.replace(/\\sqrt\[([^\]]+)\]\{([^{}]*)\}/g, (_m, deg: string, body: string) => {
    const sup = convertScriptChars(deg, SUPERSCRIPT_MAP, '^');
    const b = body.trim();
    return b.length <= 2 ? `${sup}√${b}` : `${sup}√(${b})`;
  });
  out = out.replace(/\\sqrt\{([^{}]*)\}/g, (_m, body: string) => {
    const b = body.trim();
    return b.length <= 2 && !/[+\-\s]/.test(b) ? `√${b}` : `√(${b})`;
  });

  out = out.replace(/\\([A-Za-z]+)/g, (full, cmd: string) => LATEX_SYMBOL_MAP[cmd] ?? full);
  out = out.replace(/\\([{}%_#$&])/g, '$1');

  out = out.replace(/\^\{([^{}]*)\}/g, (_m, inner: string) =>
    convertScriptChars(inner, SUPERSCRIPT_MAP, '^')
  );
  out = out.replace(/\^([0-9+\-niT])/g, (_m, ch: string) =>
    convertScriptChars(ch, SUPERSCRIPT_MAP, '^')
  );
  out = out.replace(/_\{([^{}]*)\}/g, (_m, inner: string) =>
    convertScriptChars(inner, SUBSCRIPT_MAP, '_')
  );
  out = out.replace(/_([0-9+\-aehijklmnoprstuvx])/g, (_m, ch: string) =>
    convertScriptChars(ch, SUBSCRIPT_MAP, '_')
  );

  out = out.replace(/[{}]/g, '');
  return out.replace(/[ \t]+/g, ' ').trim();
}
