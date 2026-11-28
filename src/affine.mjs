// 仿射表达式：c0 + c1*x1 + ... + ck*xk，系数均为精确分数。
// 同一来源影响多个去向时，它们引用同一个参数符号，
// 取值在一次核验中被绑定到同一个点，无法各自取最有利值。

import { F, parseFraction } from './fraction.mjs';

export class Affine {
  // terms: Map<paramName, F>，constant: F
  constructor(constant, terms = new Map()) {
    this.constant = constant;
    this.terms = terms;
  }

  static constant(v) {
    return new Affine(v instanceof F ? v : parseFraction(v));
  }

  static param(name, coeff = F.one()) {
    const m = new Map();
    m.set(name, coeff);
    return new Affine(F.zero(), m);
  }

  static build(constant, termList) {
    const terms = new Map();
    for (const [name, coeff] of termList) {
      if (coeff.isZero()) continue;
      terms.set(name, (terms.get(name) ?? F.zero()).add(coeff));
    }
    return new Affine(constant, terms);
  }

  add(o) {
    const terms = new Map(this.terms);
    for (const [name, coeff] of o.terms) {
      terms.set(name, (terms.get(name) ?? F.zero()).add(coeff));
    }
    return new Affine(this.constant.add(o.constant), terms);
  }

  sub(o) {
    const terms = new Map(this.terms);
    for (const [name, coeff] of o.terms) {
      terms.set(name, (terms.get(name) ?? F.zero()).sub(coeff));
    }
    return new Affine(this.constant.sub(o.constant), terms);
  }

  mulScalar(f) {
    if (f.isZero()) return new Affine(F.zero());
    const terms = new Map();
    for (const [name, coeff] of this.terms) terms.set(name, coeff.mul(f));
    return new Affine(this.constant.mul(f), terms);
  }

  neg() { return this.mulScalar(F.from(-1, 1)); }

  // 在参数取值点（Map<name, F>）上求值
  evaluate(point) {
    let v = this.constant;
    for (const [name, coeff] of this.terms) {
      const x = point.get(name);
      if (x === undefined) throw new Error('取值缺少参数 ' + name);
      v = v.add(coeff.mul(x));
    }
    return v;
  }

  // 在参数盒子（Map<name, [lo, hi]>）上的精确上下界
  // 线性函数在盒子上的极值在端点取得
  interval(box) {
    let lo = this.constant;
    let hi = this.constant;
    for (const [name, coeff] of this.terms) {
      const range = box.get(name);
      if (!range) throw new Error('盒子缺少参数 ' + name);
      const [a, b] = Array.isArray(range) ? range : [range.lo, range.hi];
      if (coeff.sign() >= 0) {
        lo = lo.add(coeff.mul(a));
        hi = hi.add(coeff.mul(b));
      } else {
        lo = lo.add(coeff.mul(b));
        hi = hi.add(coeff.mul(a));
      }
    }
    return [lo, hi];
  }

  params() { return [...this.terms.keys()]; }

  toString() {
    const parts = [];
    if (!this.constant.isZero() || this.terms.size === 0) parts.push(this.constant.toString());
    for (const [name, coeff] of this.terms) {
      if (coeff.isOne()) parts.push('+' + name);
      else if (coeff.num === -coeff.den) parts.push('-' + name);
      else parts.push((coeff.sign() < 0 ? '' : '+') + coeff.toString() + '*' + name);
    }
    let s = parts.join('');
    if (s.startsWith('+')) s = s.slice(1);
    return s || '0';
  }
}

// 解析仿射表达式。文法（无括号，乘号 * 仅允许 常数*参数）：
//   expr   := term (('+'|'-') term)*
//   term   := fraction '*' NAME | NAME | fraction
export function parseAffine(text) {
  const input = String(text).trim();
  const tokens = tokenize(input);
  let pos = 0;

  function parseTerm() {
    const tok = tokens[pos];
    if (!tok) throw new Error('表达式不完整：' + input);
    if (tok.type === 'number') {
      const f = parseFraction(tok.value);
      pos++;
      if (tokens[pos] && tokens[pos].type === 'star') {
        pos++;
        const nameTok = tokens[pos++];
        if (!nameTok || nameTok.type !== 'name') throw new Error('* 后应为参数名：' + input);
        return Affine.param(nameTok.value, f);
      }
      return Affine.constant(f);
    }
    if (tok.type === 'name') {
      pos++;
      // 支持 NAME / 常数 形式（等价 1/常数 * NAME）
      if (tokens[pos] && tokens[pos].type === 'slash') {
        pos++;
        const denomTok = tokens[pos++];
        if (!denomTok || denomTok.type !== 'number') throw new Error('/ 后应为常数：' + input);
        return Affine.param(tok.value, F.one().div(parseFraction(denomTok.value)));
      }
      // 支持 NAME * 常数 形式
      if (tokens[pos] && tokens[pos].type === 'star') {
        pos++;
        const numTok = tokens[pos++];
        if (!numTok || numTok.type !== 'number') throw new Error('* 后应为常数：' + input);
        return Affine.param(tok.value, parseFraction(numTok.value));
      }
      return Affine.param(tok.value);
    }
    throw new Error('无法解析的项 "' + tok.value + '"：' + input);
  }

  let leadingSign = 1;
  while (tokens[pos] && (tokens[pos].type === 'plus' || tokens[pos].type === 'minus')) {
    if (tokens[pos++].type === 'minus') leadingSign = -leadingSign;
  }
  let expr = parseTerm();
  if (leadingSign === -1) expr = expr.neg();
  while (tokens[pos] && (tokens[pos].type === 'plus' || tokens[pos].type === 'minus')) {
    const op = tokens[pos++].type;
    // 允许连续负号形成负项（如 1-p、-q+1）
    let sign = op === 'plus' ? 1 : -1;
    while (tokens[pos] && (tokens[pos].type === 'plus' || tokens[pos].type === 'minus')) {
      if (tokens[pos++].type === 'minus') sign = -sign;
    }
    const rhs = parseTerm();
    expr = sign === 1 ? expr.add(rhs) : expr.sub(rhs);
  }
  if (pos < tokens.length) throw new Error('表达式尾部无法解析：' + input);
  return expr;
}

function tokenize(input) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t') { i++; continue; }
    if (ch === '+') { tokens.push({ type: 'plus', value: ch }); i++; continue; }
    if (ch === '-') { tokens.push({ type: 'minus', value: ch }); i++; continue; }
    if (ch === '*') { tokens.push({ type: 'star', value: ch }); i++; continue; }
    if (ch === '/') { tokens.push({ type: 'slash', value: ch }); i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      // 分数 1/2 的斜杠两侧都是数字，作为数字 token 的一部分；
      // 形如 b/2 的除法斜杠前一个 token 是参数名，留给上面的分支处理。
      while (j < input.length && /[0-9.]/.test(input[j])) {
        j++;
        if (input[j] === '/' && /[0-9]/.test(input[j + 1] ?? '')) j++;
      }
      tokens.push({ type: 'number', value: input.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < input.length && /[A-Za-z0-9_]/.test(input[j])) j++;
      tokens.push({ type: 'name', value: input.slice(i, j) });
      i = j;
      continue;
    }
    throw new Error('表达式含非法字符 "' + ch + '"：' + input);
  }
  return tokens;
}
