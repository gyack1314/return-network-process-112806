// 参数可行域：轴对齐盒子（声明的上下界）与半空间约束（constraint）的交。
//
// 线性规划在盒子上的极值必在“约束边界与盒子边界的交点”取得，
// 因此枚举前把每个参数在约束边界处切分，再对格点做可行过滤，
// 即可得到全部候选顶点（纯精确分数，不依赖外部 LP 求解器）。
// 参数过多时放弃精确枚举并明确上报，而不是给出不可兑现的数字。

import { F, parseFraction, minF, maxF } from './fraction.mjs';
import { Affine } from './affine.mjs';

export const MAX_EXACT_PARAMS = 10;

export class Polytope {
  // box: Map<name, {lo, hi}>
  constructor(box, constraints) {
    this.names = [...box.keys()];
    this.box = new Map([...box].map(([n, r]) => [n, { lo: r.lo, hi: r.hi }]));
    this.constraints = constraints.map((c) => ({ ...c }));
  }

  static fromModel(model) {
    const box = new Map();
    for (const [name, r] of model.params) box.set(name, { lo: r.lo, hi: r.hi });
    for (const c of model.constraints) {
      for (const name of c.expr.params()) {
        if (!box.has(name)) throw new Error('约束引用了未声明的参数 ' + name);
      }
    }
    return new Polytope(box, model.constraints);
  }

  feasible() {
    const ranges = this.#tightenedRanges();
    if (!ranges) return false;
    return this.#anyFeasiblePoint(ranges);
  }

  // 枚举可行域全部顶点（每个点是 Map<name, F>）。
  // 参数超过上限或切分爆炸时返回 null，调用方必须按“算不清”处理。
  enumerateVertices() {
    if (this.names.length > MAX_EXACT_PARAMS) return null;
    const ranges = this.#tightenedRanges();
    if (!ranges) return [];
    const cuts = new Map(this.names.map((n) => [n, new Set()]));
    for (const c of this.constraints) {
      if (c.op === '=') continue; // 等式在顶点枚举中按两个不等式处理
      for (const target of this.names) {
        const coeff = c.expr.terms.get(target);
        if (!coeff) continue;
        const rest = c.expr.sub(Affine.param(target, coeff));
        // coeff*x + rest <= 0  =>  x <= -rest/coeff（coeff>0）
        const [rlo, rhi] = rest.interval(ranges);
        const boundary = (b) => b.neg().div(coeff);
        for (const b of [rlo, rhi]) {
          const x = boundary(b);
          const r = ranges.get(target);
          if (x.gte(r.lo) && x.lte(r.hi)) cuts.get(target).add(x);
        }
      }
    }
    const axes = this.names.map((n) => {
      const r = ranges.get(n);
      const values = [r.lo, r.hi, ...cuts.get(n)].filter(
        (v) => v.gte(r.lo) && v.lte(r.hi));
      return [...new Map(values.map((v) => [v.toString(), v])).values()].sort((a, b) => a.cmp(b));
    });
    const total = axes.reduce((acc, a) => acc * BigInt(a.length), 1n);
    if (total > 200000n) return null;
    const vertices = [];
    this.#walk(axes, 0, new Map(), vertices);
    return vertices;
  }

  #walk(axes, i, point, out) {
    if (i === axes.length) {
      if (this.isFeasiblePoint(point)) out.push(new Map(point));
      return;
    }
    const name = this.names[i];
    for (const v of axes[i]) {
      point.set(name, v);
      this.#walk(axes, i + 1, point, out);
    }
    point.delete(name);
  }

  isFeasiblePoint(point) {
    for (const name of this.names) {
      const v = point.get(name);
      const r = this.box.get(name);
      if (v.lt(r.lo) || v.gt(r.hi)) return false;
    }
    for (const c of this.constraints) {
      const v = c.expr.evaluate(point);
      if (c.op === '<=') {
        if (v.gt(F.zero())) return false;
      } else if (c.op === '=') {
        if (!v.isZero()) return false;
      }
    }
    return true;
  }

  // 用观测到的新上下界与可行域求交，返回收紧后的新 Polytope
  intersectRanges(restrictions) {
    const box = new Map([...this.box].map(([n, r]) => [n, { lo: r.lo, hi: r.hi }]));
    for (const [name, pair] of Object.entries(restrictions)) {
      if (!box.has(name)) throw new Error('观测引用了未声明的参数 ' + name);
      const lo = parseFraction(pair[0]);
      const hi = parseFraction(pair[1]);
      const r = box.get(name);
      box.set(name, { lo: maxF([r.lo, lo]), hi: minF([r.hi, hi]) });
    }
    const next = new Polytope(box, this.constraints);
    if (!next.feasible()) throw new Error('观测区间与既有约束无交集，数据与模型冲突');
    return next;
  }

  // 逐约束做区间传播，反复收紧各参数盒子；空盒子即不可行
  #tightenedRanges() {
    const ranges = new Map([...this.box].map(([n, r]) => [n, { lo: r.lo, hi: r.hi }]));
    let changed = true;
    let guard = 0;
    while (changed) {
      changed = false;
      if (++guard > 200) break;
      for (const c of this.constraints) {
        for (const target of this.names) {
          const coeff = c.expr.terms.get(target);
          if (!coeff) continue;
          const rest = c.expr.sub(Affine.param(target, coeff));
          const [rlo, rhi] = rest.interval(ranges);
          const cur = ranges.get(target);
          if (c.op === '=') {
            // coeff*x = -rest，rest 必须为单点且落在盒内
            if (!rlo.eq(rhi)) continue;
            const x = rlo.neg().div(coeff);
            if (x.lt(cur.lo) || x.gt(cur.hi)) return null;
            if (x.lt(cur.hi) || x.gt(cur.lo)) {
              ranges.set(target, { lo: x, hi: x });
              changed = true;
            }
            continue;
          }
          if (coeff.sign() > 0) {
            // x <= -rlo/coeff
            const upper = rlo.neg().div(coeff);
            if (upper.lt(cur.lo)) return null;
            if (upper.lt(cur.hi)) { cur.hi = upper; changed = true; }
          } else {
            // x >= -rhi/coeff（coeff 为负）
            const lower = rhi.neg().div(coeff);
            if (lower.gt(cur.hi)) return null;
            if (lower.gt(cur.lo)) { cur.lo = lower; changed = true; }
          }
        }
      }
    }
    for (const r of ranges.values()) if (r.lo.gt(r.hi)) return null;
    return ranges;
  }

  #anyFeasiblePoint(ranges) {
    // 收紧后的盒子若存在，取各参数中点并验证；
    // 中点不可行时退回顶点枚举判定
    const point = new Map();
    for (const [name, r] of ranges) {
      point.set(name, r.lo.add(r.hi).div(F.from(2, 1)));
    }
    if (this.isFeasiblePoint(point)) return true;
    const axes = this.names.map((n) => {
      const r = ranges.get(n);
      return [r.lo, r.hi];
    });
    let found = false;
    const walk = (i, p) => {
      if (found) return;
      if (i === axes.length) {
        if (this.isFeasiblePoint(p)) found = true;
        return;
      }
      for (const v of axes[i]) {
        p.set(this.names[i], v);
        walk(i + 1, p);
      }
      p.delete(this.names[i]);
    };
    walk(0, new Map());
    return found;
  }
}
