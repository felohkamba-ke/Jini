// A small calculator that never uses eval().
// Supports + - * / % (remainder) ^ (power), parentheses, sqrt() abs() round() floor() ceil(), pi.

const FUNCS = { sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil };

function tokenize(src) {
  const tokens = [];
  const re = /\s*(?:(\d+\.?\d*|\.\d+)|([a-z]+)|([-+*/%^()]))/gy;
  let pos = 0;
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) {
      if (/^\s*$/.test(src.slice(pos))) break;
      throw new Error(`Unexpected character "${src.slice(pos).trim()[0]}"`);
    }
    pos = re.lastIndex;
    if (m[1] !== undefined) tokens.push({ t: 'num', v: parseFloat(m[1]) });
    else if (m[2] !== undefined) tokens.push({ t: 'id', v: m[2] });
    else tokens.push({ t: 'op', v: m[3] });
  }
  return tokens;
}

export function calc(expression) {
  const src = String(expression)
    .toLowerCase()
    .replace(/,/g, '')
    .replace(/×/g, '*')
    .replace(/÷/g, '/');
  if (src.length > 200) throw new Error('Expression is too long.');
  const tokens = tokenize(src);
  if (!tokens.length) throw new Error('Nothing to calculate.');
  let i = 0;
  const peek = () => tokens[i];
  const eat = (v) => {
    const tk = tokens[i];
    if (!tk || tk.t !== 'op' || tk.v !== v) throw new Error(`Expected "${v}"`);
    i++;
  };

  function expr() {
    let left = term();
    while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
      const op = tokens[i++].v;
      const right = term();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }
  function term() {
    let left = unary();
    while (peek() && peek().t === 'op' && ['*', '/', '%'].includes(peek().v)) {
      const op = tokens[i++].v;
      const right = unary();
      if ((op === '/' || op === '%') && right === 0) throw new Error('Division by zero.');
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  }
  function unary() {
    const tk = peek();
    if (tk && tk.t === 'op' && (tk.v === '-' || tk.v === '+')) {
      i++;
      const v = unary();
      return tk.v === '-' ? -v : v;
    }
    return power();
  }
  function power() {
    const base = atom();
    if (peek() && peek().t === 'op' && peek().v === '^') {
      i++;
      return Math.pow(base, unary());
    }
    return base;
  }
  function atom() {
    const tk = tokens[i++];
    if (!tk) throw new Error('The expression ends too early.');
    if (tk.t === 'num') return tk.v;
    if (tk.t === 'id') {
      if (tk.v === 'pi') return Math.PI;
      if (FUNCS[tk.v]) {
        eat('(');
        const v = expr();
        eat(')');
        return FUNCS[tk.v](v);
      }
      throw new Error(`Unknown word "${tk.v}".`);
    }
    if (tk.v === '(') {
      const v = expr();
      eat(')');
      return v;
    }
    throw new Error(`Unexpected "${tk.v}".`);
  }

  const result = expr();
  if (i < tokens.length) throw new Error(`Unexpected "${tokens[i].v}".`);
  if (!Number.isFinite(result)) throw new Error('The result is not a finite number.');
  return result;
}
