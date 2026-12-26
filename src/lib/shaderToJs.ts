// Mirrors the shader builtins exposed in ColorAdjuster (shared by GLSL and WGSL)
// Evaluated via a strict recursive-descent parser — ZERO eval / new Function!
const shaderBuiltins: Record<string, (...args: number[]) => number> = {
  abs: Math.abs,
  sqrt: Math.sqrt,
  min: Math.min,
  max: Math.max,
  log: Math.log,
  log2: Math.log2,
  exp: Math.exp,
  exp2: (x: number) => 2 ** x,
  pow: Math.pow,
  floor: Math.floor,
  ceil: Math.ceil,
  fract: (x: number) => x - Math.floor(x),
  round: Math.round,
  clamp: (x: number, a: number, b: number) => Math.min(Math.max(x, a), b),
  // WGSL scalar casts
  f32: Number,
  i32: Math.trunc,
  u32: (x: number) => Math.max(0, Math.trunc(x)),
};

const toCleanExpr = (src: string) =>
  src
    .trim()
    .replace(/;+$/, '')
    .replace(/(\d)[fu]\b/g, '$1');

type Token =
  | { type: 'num'; value: number }
  | { type: 'id'; value: string }
  | { type: 'op'; value: string }
  | { type: 'lp' }
  | { type: 'rp' }
  | { type: 'comma' };

function tokenize(src: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '(') { tokens.push({ type: 'lp' }); i++; continue; }
    if (ch === ')') { tokens.push({ type: 'rp' }); i++; continue; }
    if (ch === ',') { tokens.push({ type: 'comma' }); i++; continue; }
    if (ch === '*' && src[i + 1] === '*') { tokens.push({ type: 'op', value: '**' }); i += 2; continue; }
    if ('+-*/%'.includes(ch)) { tokens.push({ type: 'op', value: ch }); i++; continue; }
    if (/[0-9.]/.test(ch)) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) return null;
      const num = Number(m[0]);
      if (!Number.isFinite(num)) return null;
      tokens.push({ type: 'num', value: num });
      i += m[0].length;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const m = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(src.slice(i));
      if (!m) return null;
      const id = m[0];
      if (id !== 'x' && !(id in shaderBuiltins)) return null;
      tokens.push({ type: 'id', value: id });
      i += id.length;
      continue;
    }
    // Reject any unknown character (brackets, quotes, semicolons, assignment, property access)
    return null;
  }
  return tokens.length > 0 && tokens.length <= 256 ? tokens : null;
}

type AstNode = (x: number) => number;

function parseTokens(tokens: Token[]): AstNode | null {
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpr(): AstNode | null {
    let left = parseTerm();
    if (!left) return null;
    while (peek()?.type === 'op' && ((peek() as { value: string }).value === '+' || (peek() as { value: string }).value === '-')) {
      const op = (consume() as { value: string }).value;
      const right = parseTerm();
      if (!right) return null;
      const l: AstNode = left;
      const r: AstNode = right;
      left = op === '+' ? (x: number) => l(x) + r(x) : (x: number) => l(x) - r(x);
    }
    return left;
  }

  function parseTerm(): AstNode | null {
    let left = parsePower();
    if (!left) return null;
    while (peek()?.type === 'op' && '*/%'.includes((peek() as { value: string }).value)) {
      const op = (consume() as { value: string }).value;
      const right = parsePower();
      if (!right) return null;
      const l: AstNode = left;
      const r: AstNode = right;
      left =
        op === '*' ? (x: number) => l(x) * r(x)
        : op === '/' ? (x: number) => l(x) / r(x)
        : (x: number) => l(x) % r(x);
    }
    return left;
  }

  function parsePower(): AstNode | null {
    const base = parseUnary();
    if (!base) return null;
    if (peek()?.type === 'op' && (peek() as { value: string }).value === '**') {
      consume();
      const exp = parsePower();
      if (!exp) return null;
      return (x) => base(x) ** exp(x);
    }
    return base;
  }

  function parseUnary(): AstNode | null {
    if (peek()?.type === 'op' && (peek() as { value: string }).value === '+') {
      consume();
      return parseUnary();
    }
    if (peek()?.type === 'op' && (peek() as { value: string }).value === '-') {
      consume();
      const v = parseUnary();
      return v ? (x) => -v(x) : null;
    }
    return parsePrimary();
  }

  function parsePrimary(): AstNode | null {
    const tok = peek();
    if (!tok) return null;
    if (tok.type === 'num') {
      consume();
      const val = tok.value;
      return () => val;
    }
    if (tok.type === 'lp') {
      consume();
      const inner = parseExpr();
      if (!inner || peek()?.type !== 'rp') return null;
      consume();
      return inner;
    }
    if (tok.type === 'id') {
      consume();
      if (tok.value === 'x') return (x) => x;
      const fn = shaderBuiltins[tok.value];
      if (!fn || peek()?.type !== 'lp') return null;
      consume();
      const args: AstNode[] = [];
      if (peek()?.type !== 'rp') {
        while (true) {
          const arg = parseExpr();
          if (!arg) return null;
          args.push(arg);
          if (args.length > 4) return null;
          if (peek()?.type === 'comma') { consume(); continue; }
          break;
        }
      }
      if (peek()?.type !== 'rp') return null;
      consume();
      return (x) => fn(...args.map((a) => a(x)));
    }
    return null;
  }

  const root = parseExpr();
  if (!root || pos !== tokens.length) return null;
  return root;
}

export function transformedRange(f: (x: number) => number, min: number, max: number, samples = 128) {
  let lo = Infinity;
  let hi = -Infinity;
  const test = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  };
  for (let i = 0; i < samples; i++) test(f(min + ((max - min) * i) / (samples - 1)));
  if (min < 0 && max > 0) test(f(0));
  return lo > hi ? undefined : { minVal: lo, maxVal: hi };
}

export function compileShaderExpression(src: string | undefined): (x: number) => number {
  if (!src) return (x) => x;
  const clean = toCleanExpr(src);
  if (!clean || clean.length > 512) return (x) => x;
  const tokens = tokenize(clean);
  if (!tokens) return (x) => x;
  const ast = parseTokens(tokens);
  return ast ?? ((x) => x);
}
