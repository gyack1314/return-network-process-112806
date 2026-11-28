// 审批比较：同一预算下同时比较各候选措施能兑现的承诺。
//
// 每个候选输出三类数字，并严格区分“已保证/反例/算不清”：
//   1. 可保证的最低最终归还率（跨全部可行参数点的下界）
//   2. 限期 H 步内实际能拿回的数量下界（比例 × 投放量）
//   3. 措施预算
// 预算内仍无法分出高下时，给出“补测哪类去向才可能改变决定”，
// 未决项一律不得标记为达标。

import { F, parseFraction } from './fraction.mjs';
import { verify, pointToObject } from './verify.mjs';
import { buildBaseline, buildCandidate } from './measures.mjs';

export function parseLimits(raw) {
  const limits = raw ?? {};
  return {
    budget: limits.budget === undefined ? null : BigInt(limits.budget),
    horizon: limits.horizon === undefined ? null : Number(limits.horizon),
    minEventual: limits.minEventual === undefined ? null : parseFraction(limits.minEventual),
    minWithin: limits.minWithin === undefined ? null : parseFraction(limits.minWithin),
    quantity: limits.quantity === undefined ? null : Number(limits.quantity),
  };
}

export function evaluateCandidates(model, plan) {
  const limits = parseLimits(plan.limits);
  const candidates = [buildBaseline(model)];
  for (const action of plan.actions ?? []) {
    candidates.push(buildCandidate(model, action));
  }

  const evaluated = candidates.map((cand) => {
    if (!cand.valid) {
      return { ...cand, appraisal: { valid: false, error: cand.error } };
    }
    const report = verify(cand.compiled, {
      horizon: limits.horizon,
      minEventual: limits.minEventual,
      minWithin: limits.minWithin,
    });
    if (report.reason === 'invalid-probability') {
      return { ...cand, report, appraisal: {
        valid: false,
        error: '措施改写后概率不合法：' + report.probabilityErrors
          .map((e) => `${e.state} ${e.detail}`).join('；'),
      } };
    }
    const measure = report.measures[0];
    const appraisal = appraise(report, measure, limits, cand);
    return { ...cand, report, appraisal };
  });

  const withinBudget = evaluated.filter((c) => c.appraisal.valid &&
    (limits.budget === null || c.cost <= limits.budget));
  const overBudget = evaluated.filter((c) => c.appraisal.valid &&
    limits.budget !== null && c.cost > limits.budget)
    .map((c) => ({ id: c.id, cost: c.cost.toString(), budget: limits.budget.toString() }));
  const rejected = evaluated.filter((c) => !c.appraisal.valid)
    .map((c) => ({ id: c.id, reason: c.appraisal.error }));

  const ranking = rankCandidates(withinBudget);
  const decision = decide(withinBudget, ranking, limits);
  return { limits: serializableLimits(limits), candidates: evaluated, ranking, decision, overBudget, rejected };
}

function appraise(report, measure, limits, cand) {
  if (!measure) return { valid: true, exact: report.exact };
  const lr = measure.eventualReturn.longRun;
  const out = {
    valid: true,
    exact: report.exact,
    reason: report.reason,
    cost: cand.cost.toString(),
    guaranteedMinReturn: measure.eventualReturn.min.toString(),
    bestCaseReturn: measure.eventualReturn.max.toString(),
    longRunVerdict: lr.verdict,
    longRunWitness: lr.witness,
    unconditionalTime: summarizeTime(measure.eventualReturn.unconditionalTime),
    conditionalTime: measure.eventualReturn.conditionalTime
      ? {
          min: measure.eventualReturn.conditionalTime.min.toString(),
          max: measure.eventualReturn.conditionalTime.max.toString(),
          scope: measure.eventualReturn.conditionalTime.scope,
        }
      : null,
    structuralNotes: report.structuralNotes,
  };
  if (measure.withinHorizon) {
    const wh = measure.withinHorizon;
    out.withinHorizon = {
      H: wh.H,
      minReturnedRate: wh.minReturned.toString(),
      maxReturnedRate: wh.maxReturned.toString(),
      threshold: wh.threshold ? wh.threshold.toString() : null,
      meetsThreshold: wh.meetsThreshold,
      quantity: limits.quantity !== null ? {
        min: Math.floor(wh.minReturned.toNumber() * limits.quantity),
        max: Math.floor(wh.maxReturned.toNumber() * limits.quantity),
        deployed: limits.quantity,
        note: '数量=比例×投放量后向下取整；比例本身为精确分数',
      } : null,
      conditionalTime: wh.conditionalTime
        ? { min: wh.conditionalTime.min.toString(), max: wh.conditionalTime.max.toString(),
            scope: wh.conditionalTime.scope }
        : null,
    };
  }
  return out;
}

function summarizeTime(t) {
  return {
    scope: t.scope,
    diverges: t.diverges,
    finiteRange: t.finiteRange
      ? { min: t.finiteRange.min.toString(), max: t.finiteRange.max.toString() }
      : null,
  };
}

// 按“可保证的最低归还率”优先、限期下界次之、成本最后的字典序排名
function rankCandidates(candidates) {
  const key = (c) => {
    const a = c.appraisal;
    const reach = parseFraction(a.guaranteedMinReturn);
    const within = a.withinHorizon ? parseFraction(a.withinHorizon.minReturnedRate) : F.zero();
    return { reach, within, cost: c.cost, c };
  };
  return candidates
    .map(key)
    .sort((x, y) => {
      const c1 = y.reach.cmp(x.reach);
      if (c1) return c1;
      const c2 = y.within.cmp(x.within);
      if (c2) return c2;
      return x.cost < y.cost ? -1 : x.cost > y.cost ? 1 : 0;
    })
    .map((k) => k.c.id);
}

function decide(candidates, ranking, limits) {
  if (!ranking.length) {
    return { status: 'no-feasible-candidate',
      reason: '预算内没有编译通过的候选措施', undecided: true };
  }
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const top = byId.get(ranking[0]);
  const seconds = candidates.filter((c) => c.id !== top.id);

  // 门槛达标判定：任一项算不清都不能算达标
  const passes = (c) => {
    const a = c.appraisal;
    if (!a.exact) return { ok: false, why: '长期量算不清（' + a.reason + '）' };
    if (a.longRunVerdict !== 'guarantee') {
      return { ok: false, why: '存在已证明的反例，最低归还率 ' + a.guaranteedMinReturn };
    }
    if (limits.minEventual !== null &&
        parseFraction(a.guaranteedMinReturn).lt(limits.minEventual)) {
      return { ok: false, why: '最低归还率低于门槛 ' + limits.minEventual };
    }
    if (a.withinHorizon && a.withinHorizon.meetsThreshold === false) {
      return { ok: false, why: `限期 ${a.withinHorizon.H} 步内可拿回比例下界 ` +
        a.withinHorizon.minReturnedRate + ' 低于门槛 ' + a.withinHorizon.threshold };
    }
    return { ok: true };
  };

  const topPass = passes(top);
  const tied = seconds.filter((c) => {
    const a = c.appraisal;
    const t = top.appraisal;
    return parseFraction(a.guaranteedMinReturn).eq(parseFraction(t.guaranteedMinReturn)) &&
      (!a.withinHorizon || parseFraction(a.withinHorizon.minReturnedRate)
        .eq(parseFraction(t.withinHorizon.minReturnedRate)));
  });

  const budgetLeft = limits.budget === null ? null : limits.budget - top.cost;

  if (!topPass.ok) {
    return {
      status: 'threshold-not-met',
      undecided: true,
      bestCandidate: top.id,
      reason: topPass.why,
      followUpTests: suggestTests(top),
    };
  }

  if (tied.length) {
    return {
      status: 'undecided-tie',
      undecided: true,
      tiedCandidates: [top.id, ...tied.map((c) => c.id)],
      budgetLeft: budgetLeft === null ? null : budgetLeft.toString(),
      reason: '预算内候选的可保证承诺相同，现有参数区间无法分出高下',
      followUpTests: suggestTests(top, tied),
    };
  }

  return {
    status: 'selected',
    undecided: false,
    selected: top.id,
    budgetLeft: budgetLeft === null ? null : budgetLeft.toString(),
    reason: '在全部可行参数点上给出不弱于其他候选的可保证承诺，且成本不高于对方',
  };
}

// 补测建议：找出对“最低归还率顶点”影响最大的参数及其出现的状态去向。
// 没有反例（并列达标）时，退化为列出全部共享参数，因为任何收紧都可能打破并列。
export function suggestTests(primary, others = []) {
  const group = [primary, ...others];
  const paramStates = new Map();
  const noteLoop = new Set();
  for (const cand of group) {
    const witness = cand.appraisal.longRunWitness;
    let params = witness ? Object.keys(witness.params) : [];
    if (!params.length) params = [...cand.model.params.keys()];
    // 从模型中反查这些参数出现在哪些状态的哪些去向
    for (const state of cand.model.states.values()) {
      if (cand.model.terminals.has(state.name)) continue;
      for (const block of state.blocks) {
        for (const edge of block.edges) {
          const used = edge.weight.params();
          for (const p of params) {
            if (used.includes(p)) {
              if (!paramStates.has(p)) paramStates.set(p, new Set());
              paramStates.get(p).add(`${state.name} -> ${edge.to}`);
            }
          }
        }
      }
    }
    if (witness?.loops) {
      for (const loop of witness.loops) noteLoop.add('循环 ' + loop.join(' → ') + ' 上各状态的实际去向');
    }
  }
  const out = [...paramStates.entries()].map(([param, where]) => ({
    target: '参数 ' + param,
    observe: [...where],
    rationale: '收紧该参数区间会同时改变共享它的全部分支，可能移动最坏顶点从而改变排名',
  }));
  for (const text of noteLoop) {
    out.push({ target: '循环内去向', observe: [text],
      rationale: '只有证伪该循环的持续概率，才可能消除反例' });
  }
  return out;
}

function serializableLimits(limits) {
  return {
    budget: limits.budget === null ? null : limits.budget.toString(),
    horizon: limits.horizon,
    minEventual: limits.minEventual ? limits.minEventual.toString() : null,
    minWithin: limits.minWithin ? limits.minWithin.toString() : null,
    quantity: limits.quantity,
  };
}

export { pointToObject };
