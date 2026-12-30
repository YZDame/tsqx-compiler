// Based on vEnhance/tsqx v2.0.0 (MIT, see THIRD_PARTY_NOTICES.md).
export interface LiteralSpan {
  line: number; // one-based
  start: number; // zero-based UTF-16, inclusive
  end: number; // exclusive
  text: string;
}

type Expr = { text: string; prec: number; head?: boolean; group?: boolean };
const atom = (text: string): Expr => ({ text, prec: 6 });
const wrap = (x: Expr, min = 6) => x.prec < min ? '(' + x.text + ')' : x.text;

function call(name: string, args: Expr[]): Expr {
  const [p, a, b] = args;
  const arity = new Map([['foot', 3], ['refl', 3], ['second', 3], ['reflpoint', 2],
    ['IP', 2], ['OP', 2], ['CP', 2], ['CR', 2]]).get(name);
  if (arity && args.length !== arity) {
    throw new SyntaxError(name + ' takes ' + arity + ' arguments');
  }
  switch (name) {
    case 'foot':
    case 'refl':
      return { text: (name === 'foot' ? 'projection' : 'reflect') + '(' + a.text + ', ' + b.text + ')*' + wrap(p), prec: 3 };
    case 'second': return { text: '-' + wrap(a) + '+2*(projection(' + a.text + ', ' + b.text + ')*' + wrap(p) + ')', prec: 2 };
    case 'reflpoint': return { text: '-' + wrap(p) + '+2*' + wrap(a), prec: 2 };
    case 'IP':
    case 'OP': return atom('plain.intersectionpoints(' + p.text + ', ' + a.text + ')[' + (name === 'IP' ? 0 : 1) + ']');
    case 'CP': return atom('circle(' + p.text + ', abs(' + a.text + '-' + wrap(p) + '))');
    case 'CR': return atom('circle(' + p.text + ', ' + a.text + ')');
  }
  const values = args.map(x => x.text);
  const op = new Map([['plus', '+'], ['minus', '-'], ['mult', '*'], ['divide', '/']]).get(name);
  if (op && !args.length) {
    throw new SyntaxError(name + ' needs an argument');
  }
  return atom(op ? '(' + args.map(x => wrap(x)).join(op) + ')' : name + '(' + values.join(', ') + ')');
}

export function parseV2(text: string, draw: boolean, line: number, offset: number, spans: LiteralSpan[]) {
  const tokens = Array.from(text.matchAll(/"[^"]*"|--|\.\.|\^\^|\d+(?:\.\d*)?|\.\d+|[A-Za-z_][\w'&]*(?:\.[A-Za-z_][\w'&]*)*|\S/g), m => {
    const start = m.index!;
    const end = start + m[0].length;
    if (/^(?:\d|\.\d)/.test(m[0])) {
      spans.push({ line, start: offset + start, end: offset + end, text: m[0] });
    }
    return { value: m[0], before: /\s/.test(text[start - 1] ?? ''), after: end === text.length || /\s/.test(text[end]) };
  });
  let i = 0;
  const peek = (): string => tokens[i]?.value ?? '';
  function expect(value: string) {
    if (peek() !== value) {
      throw new SyntaxError('Expected ' + value);
    }
    i++;
  }
  function pen(depth: number) {
    if (!draw || depth || peek() !== '/') {
      return false;
    }
    if (tokens[i].before !== tokens[i].after) {
      throw new SyntaxError('Use spaces on both sides of a pen slash');
    }
    return tokens[i].before;
  }
  function list(depth: number): Expr[] {
    expect('(');
    const items: Expr[] = [];
    if (peek() !== ')') {
      items.push(expr(depth + 1));
      while (peek() === ',') {
        i++;
        items.push(expr(depth + 1));
      }
    }
    expect(')');
    return items;
  }
  function primary(depth: number): Expr {
    const raw = peek();
    if (raw === '-') {
      i++;
      return { text: '-' + wrap(primary(depth), 5), prec: 5 };
    }
    let node: Expr;
    if (raw === '(') {
      const items = list(depth);
      if (!items.length) {
        throw new SyntaxError('Empty brackets');
      }
      node = items.length === 1 ? { text: items[0].text, prec: items[0].prec, group: true }
        : atom('(' + items.map(x => x.text).join(', ') + ')');
    } else if (/^[A-Za-z_]/.test(raw)) {
      i++;
      const name = raw.replaceAll("'", '_prime').replaceAll('&', '_asterisk');
      node = peek() === '(' && !tokens[i].before ? call(name, list(depth)) : { ...atom(name), head: true };
    } else if (/^(?:\d|\.\d|")/.test(raw)) {
      i++;
      node = atom(raw);
    } else {
      throw new SyntaxError('Expected operand, got ' + raw);
    }
    while (peek() === '[') {
      i++;
      node = atom(wrap(node) + '[' + expr(depth + 1).text + ']');
      expect(']');
    }
    return node;
  }
  const levels = new Map([['--', 1], ['..', 1], ['^^', 1], ['+', 2], ['-', 2], ['*', 4], ['/', 4]]);
  function operand(depth: number, min = 1): Expr {
    let node = primary(depth);
    while ((levels.get(peek()) ?? 0) >= min && !pen(depth)) {
      const { value: op, before, after } = tokens[i];
      if (op === '-' && before && !after) {
        break;
      }
      i++;
      const prec = levels.get(op)!;
      const right = operand(depth, prec + 1);
      const leftMin = prec === 4 ? 3 : prec;
      const rightMin = prec + Number(op === '-' || op === '/');
      node = { text: wrap(node, node.group && node.prec !== 3 ? 6 : leftMin) + op +
        wrap(right, right.group && right.prec !== 3 ? 6 : rightMin), prec };
    }
    return node;
  }
  function more(depth: number) {
    return !!peek() && ![')', ',', ']'].includes(peek()) && !pen(depth);
  }
  function expr(depth: number): Expr {
    const first = operand(depth);
    const args: Expr[] = [];
    while (more(depth)) {
      args.push(operand(depth));
    }
    if (!args.length) {
      return first;
    }
    if (first.head) {
      return call(first.text, args);
    }
    if (first.group) {
      return { text: [first, ...args].map(x => wrap(x, 3)).join('*'), prec: 3 };
    }
    throw new SyntaxError('Expected function or transform');
  }
  const expression = expr(0).text;
  const pens: string[][] = [];
  while (pen(0)) {
    i++;
    const values: string[] = [];
    while (more(0)) {
      values.push(operand(0).text);
    }
    pens.push(values);
  }
  if (peek() || pens.length > 2) {
    throw new SyntaxError('Unexpected token or extra pen group');
  }
  const outline = pens.pop()?.join('+') ?? '';
  const fill = pens.pop()?.map(p => /^(?:\d+\.?\d*|\.\d+)$/.test(p) ? 'opacity(' + p + ')' : p).join('+') ?? '';
  return { expression, fill, outline };
}
