// 精确有理数：BigInt 分子/分母，分母恒正。
// 所有概率、期望与区间端点都用分数运算，避免浮点误差被当成证明结论。

function gcd(a, b) {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b) [a, b] = [b, a % b];
  return a;
}

export class F {
  constructor(num, den = 1n) {
    if (den === 0n) throw new Error('分数分母为零');
    if (den < 0n) {
      num = -num;
      den = -den;
    }
    const g = gcd(num, den);
    this.num = g === 0n ? 0n : num / g;
    this.den = g === 0n ? 1n : den / g;
  }

  static zero() { return ZERO; }
  static one() { return ONE; }
  static from(n, d) { return new F(BigInt(n), BigInt(d)); }

  add(o) { return new F(this.num * o.den + o.num * this.den, this.den * o.den); }
  sub(o) { return new F(this.num * o.den - o.num * this.den, this.den * o.den); }
  mul(o) { return new F(this.num * o.num, this.den * o.den); }
  div(o) {
    if (o.num === 0n) throw new Error('除以零');
    return new F(this.num * o.den, this.den * o.num);
  }
  neg() { return new F(-this.num, this.den); }
  abs() { return new F(this.num < 0n ? -this.num : this.num, this.den); }

  cmp(o) {
    const a = this.num * o.den;
    const b = o.num * this.den;
    return a === b ? 0 : a < b ? -1 : 1;
  }
  eq(o) { return this.cmp(o) === 0; }
  lt(o) { return this.cmp(o) < 0; }
  lte(o) { return this.cmp(o) <= 0; }
  gt(o) { return this.cmp(o) > 0; }
  gte(o) { return this.cmp(o) >= 0; }
  sign() { return this.num === 0n ? 0 : this.num < 0n ? -1 : 1; }

  // 与小整数比较，用于零/一判定
  isZero() { return this.num === 0n; }
  isOne() { return this.num === this.den; }

  toNumber() {
    // 长分母时转 Number 可能丢精度，仅用于展示
    return Number(this.num) / Number(this.den);
  }

  toPercent(digits = 2) {
    return (this.toNumber() * 100).toFixed(digits) + '%';
  }

  toString() {
    if (this.den === 1n) return this.num.toString();
    return this.num + '/' + this.den;
  }
}

const ZERO = new F(0n, 1n);
const ONE = new F(1n, 1n);

// 解析有理数：支持 1/4、0.125、2、-3/5
export function parseFraction(text) {
  const s = String(text).trim();
  if (!s.length) throw new Error('空的有理数');
  if (s.includes('/')) {
    const parts = s.split('/');
    if (parts.length !== 2) throw new Error('分数格式错误：' + s);
    return new F(BigInt(parts[0].trim()), BigInt(parts[1].trim()));
  }
  if (s.includes('.')) {
    const neg = s.startsWith('-');
    const body = neg ? s.slice(1) : s;
    const [intPart, fracPart] = body.split('.');
    const den = 10n ** BigInt(fracPart.length);
    const num = BigInt(intPart || '0') * den + BigInt(fracPart);
    return new F(neg ? -num : num, den);
  }
  return new F(BigInt(s), 1n);
}

export function minF(list) { return list.reduce((a, b) => (a.lte(b) ? a : b)); }
export function maxF(list) { return list.reduce((a, b) => (a.gte(b) ? a : b)); }
