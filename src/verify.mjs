// 方案核验：对可行域每个参数顶点实例化并计算，再做最坏/最好聚合。
//
// 三态结论（绝不把“算不清”包装成达标）：
//   guarantee     每个可行参数点都满足门槛——可兑现的承诺
//   counterexample 存在可行参数点不满足门槛，并给出该点与循环陷阱作为反例
//   unknown       顶点枚举超限或数值无法完成，仅保留可确定的限期结论
//
// 平均归还时间始终标注适用范围：
//   无条件期望（含永不归还者，可能发散）/ 条件期望（仅最终归还的物品）。

import { F, minF, maxF } from './fraction.mjs';
import { validateProbabilities, instantiate, selectBlock as selectBlockLocal } from './validate.mjs';
import {
  reachProbabilities,
  expectedHittingTime,
  finiteHorizon,
  conditionalHitTime,
  analyzeLoops,
  findSCCs,
  gaussianSolve,
} from './engine.mjs';

export function pointToObject(point) {
  return Object.fromEntries([...point].map(([k, v]) => [k, v.toString()]));
}

export function verify(compiled, { horizon = null, minEventual = null, minWithin = null } = {}) {
  const { model, poly, profile } = compiled;
  const probCheck = validateProbabilities(compiled);
  const base = {
    feasible: true,
    exact: true,
    reason: null,
    verticesChecked: 0,
    measures: [],
    structuralNotes: [],
  };

  if (probCheck.reason === 'too-many-vertices' || probCheck.vertices === null) {
    return conservativeReport(compiled, { horizon, minEventual, minWithin, base });
  }
  if (!probCheck.ok) {
    return { ...base, reason: 'invalid-probability', probabilityErrors: probCheck.checks.map((c) => ({
      state: c.state, problem: c.problem, at: pointToObject(c.point),
      detail: c.problem === 'not-normalized' ? '权重和=' + c.sum.toString() : c.value.toString(),
    })) };
  }

  const vertices = probCheck.vertices;
  base.verticesChecked = vertices.length;
  const measureDefs = model.measures.length
    ? model.measures
    : [{ kind: 'success', from: model.start.state, to: [...model.terminals][0], line: null }];

  // 跨顶点的零概率孤立循环（每个顶点单独记，避免误导）
  const allZeroEntry = [];

  for (const measure of measureDefs) {
    const perVertex = [];
    for (const point of vertices) {
      const trans = instantiate(model, point, profile);
      const states = model.stateOrder;
      const reach = reachProbabilities(states, trans, measure.to);
      const r0 = reach.get(measure.from);
      const hit = expectedHittingTime(states, trans, measure.to);
      const tau0 = hit.values.get(measure.from);
      const loops = analyzeLoops(states, trans, measure.from, measure.to);
      loops.zeroEntrySccs.forEach((members) => {
        allZeroEntry.push({ at: pointToObject(point), measure: measure.to, members });
      });

      const record = {
        point: new Map(point),
        reach: r0,
        unconditionalTime: tau0, // null 表示发散（无穷）
        witnessSccs: loops.witnessSccs,
      };

      if (horizon !== null) {
        const fh = finiteHorizon(states, trans, measure.from, measure.to, horizon);
        const cond = conditionalHitTime(fh.hitAt);
        record.horizon = {
          H: horizon,
          cumulative: fh.cumulativeCurve[fh.cumulativeCurve.length - 1],
          curve: fh.cumulativeCurve,
          hitAt: fh.hitAt,
          conditionalTime: cond,
          finalDist: fh.finalDist,
        };
      }

      // 仅在该点保证归还时，条件期望才有“全部物品”之外的明确意义；
      // 不保证归还时仍可计算，但标注为“在该点最终归还者”的条件量。
      if (r0.isOne()) {
        // r=1 时条件期望=无条件期望（全部物品最终都归还）
        record.conditionalTimeGuaranteed = tau0;
      } else {
        // 用截断到足够长步数不可行（无界），改用吸收链解析：
        // E[T | 归还] = E[T·1_归还]/r。对瞬态线性方程求 E[T·1_hit]。
        record.conditionalTimeGuaranteed = null;
        record.conditionalTimePartial =
          partialConditionalTime(states, trans, measure.from, measure.to, r0, reach);
      }
      perVertex.push(record);
    }

    const result = buildMeasureResult(measure, perVertex, { minEventual, minWithin, horizon });
    base.measures.push(result);
  }

  base.structuralNotes = dedupeNotes(allZeroEntry);
  return base;
}

// 解析地计算 E[T·1_{最终归还}]，再除以 r 得“仅最终归还物品”的条件期望。
// q(s)=E_s[T·1_hit]；q(target)=0；闭非归还 SCC 成员 q=0；
// 瞬态 q(s)=r(s)+Σ p(s,t)q(t)（第一步始终消耗 1，仅在最终归还路径上计）。
function partialConditionalTime(states, trans, start, target, rStart, reach) {
  const { comps, isClosed } = findSCCs(states, trans);
  const fixed = new Set();
  comps.forEach((members, ci) => {
    if (!isClosed[ci] || members.includes(target)) return;
    for (const s of members) fixed.add(s);
  });
  fixed.add(target);
  const vars = states.filter((s) => !fixed.has(s));
  const pos = new Map(vars.map((s, i) => [s, i]));
  const n = vars.length;
  const A = Array.from({ length: n }, () => Array.from({ length: n + 1 }, () => F.zero()));
  for (const s of vars) {
    const i = pos.get(s);
    A[i][i] = F.one();
    A[i][n] = reach.get(s); // 1 * r(s)
    for (const { to, prob } of trans.get(s)) {
      if (fixed.has(to)) continue;
      A[i][pos.get(to)] = A[i][pos.get(to)].sub(prob);
    }
  }
  const sol = gaussianSolve(A);
  if (sol === null) return null;
  const qStart = sol[pos.get(start)];
  if (rStart.isZero()) return null;
  return qStart.div(rStart);
}

function buildMeasureResult(measure, perVertex, { minEventual, minWithin, horizon }) {
  const reaches = perVertex.map((r) => r.reach);
  const minReach = minF(reaches);
  const maxReach = maxF(reaches);

  // 长期归还三态
  let longRun;
  const worst = perVertex.find((r) => r.reach.eq(minReach));
  if (minEventual !== null) {
    if (minReach.gte(minEventual)) {
      longRun = { verdict: 'guarantee', threshold: minEventual, worstCase: minReach };
    } else {
      longRun = {
        verdict: 'counterexample',
        threshold: minEventual,
        worstCase: minReach,
        witness: {
          params: pointToObject(worst.point),
          loops: worst.witnessSccs.map((members) => [...members]),
        },
      };
    }
  } else {
    longRun = { verdict: minReach.isOne() ? 'guarantee' : 'counterexample',
      threshold: F.one(), worstCase: minReach,
      witness: minReach.isOne() ? null : {
        params: pointToObject(worst.point),
        loops: worst.witnessSccs.map((members) => [...members]),
      } };
  }

  // 期望时间聚合
  const finiteTau = perVertex.filter((r) => r.unconditionalTime !== null);
  const diverges = perVertex.length - finiteTau.length > 0;
  const tauRange = finiteTau.length
    ? { min: minF(finiteTau.map((r) => r.unconditionalTime)),
        max: maxF(finiteTau.map((r) => r.unconditionalTime)) }
    : null;

  const conditionalValues = [];
  for (const r of perVertex) {
    if (r.conditionalTimeGuaranteed !== null) conditionalValues.push(r.conditionalTimeGuaranteed);
    else if (r.conditionalTimePartial !== null) conditionalValues.push(r.conditionalTimePartial);
  }
  const conditionalRange = conditionalValues.length
    ? { min: minF(conditionalValues), max: maxF(conditionalValues),
        scope: '仅最终归还到 ' + measure.to + ' 的物品' }
    : null;

  const result = {
    measure: { kind: measure.kind, from: measure.from, to: measure.to },
    eventualReturn: {
      min: minReach,
      max: maxReach,
      longRun,
      unconditionalTime: {
        scope: '全部物品（含永不归还者）',
        diverges,
        finiteRange: tauRange,
      },
      conditionalTime: conditionalRange,
    },
  };

  if (horizon !== null) {
    const horizonMins = perVertex.map((r) => r.horizon.cumulative);
    const minWithinH = minF(horizonMins);
    const maxWithinH = maxF(horizonMins);
    const condTimes = perVertex
      .map((r) => r.horizon.conditionalTime)
      .filter((c) => c.defined)
      .map((c) => c.value);
    result.withinHorizon = {
      H: horizon,
      minReturned: minWithinH,
      maxReturned: maxWithinH,
      meetsThreshold: minWithin === null ? null : minWithinH.gte(minWithin),
      threshold: minWithin,
      conditionalTime: condTimes.length ? {
        min: minF(condTimes),
        max: maxF(condTimes),
        scope: `仅 ${horizon} 步内按时归还的物品`,
      } : null,
      worstCurve: pickWorstCurve(perVertex),
    };
  }
  return result;
}

function pickWorstCurve(perVertex) {
  let worst = perVertex[0];
  for (const r of perVertex.slice(1)) {
    const a = r.horizon.cumulative;
    const b = worst.horizon.cumulative;
    if (a.lt(b)) worst = r;
  }
  return {
    params: pointToObject(worst.point),
    curve: worst.horizon.curve.map((f) => f.toString()),
  };
}

function dedupeNotes(notes) {
  const seen = new Set();
  const out = [];
  for (const n of notes) {
    const key = JSON.stringify(n);
    if (!seen.has(key)) { seen.add(key); out.push(n); }
  }
  return out;
}

// ---------- 顶点枚举超限时的保守区间分析 ----------
// 每个状态上的质量分布用 [下界,上界] 表示（F 对）。
// 转移：next[t] = Σ_s dist[s] * p(s,t)，p(s,t) 是参数的仿射函数，
// 其在声明盒子上的上下界由 Affine.interval 精确给出；
// 质量与概率独立取端点，得到每步可证明的分布区间（可能偏保守，绝不虚高）。
function conservativeReport(compiled, { horizon, minEventual, minWithin, base }) {
  const { model, poly, profile } = compiled;
  const box = new Map([...poly.box].map(([n, r]) => [n, [r.lo, r.hi]]));
  const measureDefs = model.measures.length
    ? model.measures
    : [{ kind: 'success', from: model.start.state, to: [...model.terminals][0] }];

  const measures = measureDefs.map((measure) => {
    const eventualReturn = {
      min: F.zero(), max: F.one(),
      longRun: {
        verdict: 'unknown',
        threshold: minEventual,
        note: '参数维度过高，无法枚举全部可行点；不能保证达到门槛，也未找到反例',
      },
      unconditionalTime: { scope: '全部物品（含永不归还者）', diverges: null, finiteRange: null },
      conditionalTime: null,
    };
    const out = { measure: { kind: measure.kind, from: measure.from, to: measure.to }, eventualReturn };

    if (horizon !== null) {
      const curve = intervalHorizon(model, box, profile, measure.from, measure.to, horizon);
      const minReturned = curve[curve.length - 1].lo;
      const maxReturned = curve[curve.length - 1].hi;
      out.withinHorizon = {
        H: horizon,
        minReturned,
        maxReturned,
        meetsThreshold: minWithin === null ? null : minReturned.gte(minWithin),
        threshold: minWithin,
        conservative: true,
        note: '区间为参数盒子上的可证明上下界；枚举超限，长期承诺仍为 unknown',
        worstCurve: { params: null, curve: curve.map((c) => c.lo.toString()) },
      };
    }
    return out;
  });

  return {
    ...base,
    exact: false,
    reason: 'too-many-vertices',
    note: '参数维度/切分超过精确枚举上限，长期承诺判定为 unknown；限期数字为盒子上的保守可证明区间',
    measures,
    structuralNotes: [],
  };
}

function intervalHorizon(model, box, profile, start, target, H) {
  // 自环/回访会让同一参数在路径上重复出现（多项式不再是多线性），
  // 因此改用状态质量的标量区间传播：每步用仿射权重的盒子上下界，
  // 并把每个状态的累计区间裁剪到 [0,1]，保证输出始终是合法概率区间。
  // 这是可靠的外包络（可能偏宽），报告中明确标注保守。
  const states = model.stateOrder;
  const zero = () => new Map(states.map((s) => [s, F.zero()]));
  let lo = zero();
  let hi = zero();
  lo.set(start, F.one());
  hi.set(start, F.one());
  const curve = [];
  const clamp01 = (f) => (f.lt(F.zero()) ? F.zero() : f.gt(F.one()) ? F.one() : f);
  for (let h = 1; h <= H; h++) {
    const nlo = zero();
    const nhi = zero();
    for (const s of states) {
      if (model.terminals.has(s)) {
        nlo.set(s, nlo.get(s).add(lo.get(s)));
        nhi.set(s, nhi.get(s).add(hi.get(s)));
        continue;
      }
      const block = selectBlockLocal(model.states.get(s), profile);
      for (const edge of block.edges) {
        const [plo, phi] = edge.weight.interval(box);
        nlo.set(edge.to, nlo.get(edge.to).add(lo.get(s).mul(plo)));
        nhi.set(edge.to, nhi.get(edge.to).add(hi.get(s).mul(phi)));
      }
    }
    lo = new Map([...nlo].map(([k, v]) => [k, clamp01(v)]));
    hi = new Map([...nhi].map(([k, v]) => [k, clamp01(v)]));
    curve.push({ lo: lo.get(target), hi: hi.get(target) });
  }
  return curve;
}
