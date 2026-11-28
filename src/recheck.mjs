// 试行后复核：拿到新去向后，用当时的承诺逐项核对。
//
// 观测（observations）按“独立接受的参数界”与原可行域求交，
// 然后重新编译核验，并把变化归入三类：
//   parameter-range  仅适用参数范围变化，承诺结论不变
//   site-conclusion  某起点/度量的三态结论或最坏值发生变化
//   measure-choice   实际选用措施的排名/达标状态发生变化
//
// tests 为情景核验：
//   set 给定点必须落在可行域内并复算（用于固化反例）；
//   asIndependentRule 的点允许落在声明盒子外，按“孤立规则”单独验证
//   其零概率/循环性质，不并入模型结论。

import { parseFraction } from './fraction.mjs';
import { Polytope } from './polytope.mjs';
import { compileModel } from './validate.mjs';
import { instantiate } from './validate.mjs';
import { analyzeLoops, reachProbabilities } from './engine.mjs';
import { verify } from './verify.mjs';
import { evaluateCandidates } from './compare.mjs';

export function recheck(model, plan, previousOutcome = null) {
  const result = {
    observations: [],
    tests: [],
    changes: [],
    before: previousOutcome,
    after: null,
  };

  let working = model;
  let poly = compileModel(model).poly;

  for (const obs of plan.observations ?? []) {
    const before = summarizePoly(poly);
    poly = poly.intersectRanges(obs.restrict);
    const after = summarizePoly(poly);
    result.observations.push({
      id: obs.id,
      source: obs.source ?? null,
      kind: obs.kind ?? 'independent accepted parameter bound',
      restrict: obs.restrict,
      rangeBefore: before,
      rangeAfter: after,
    });
  }

  // 用收紧后的可行域重建模型参数盒子
  if ((plan.observations ?? []).length) {
    working = structuredCloneLite(model);
    for (const [name, r] of poly.box) {
      if (working.params.has(name)) working.params.set(name, { lo: r.lo, hi: r.hi });
    }
  }

  const compiledAfter = compileModel(working);
  if (compiledAfter.errors.length) {
    throw new Error('观测收紧后模型编译失败：' + compiledAfter.errors.join('；'));
  }
  const afterReport = verify(compiledAfter, {
    horizon: plan.limits?.horizon ?? null,
    minEventual: plan.limits?.minEventual ? parseFraction(plan.limits.minEventual) : null,
    minWithin: plan.limits?.minWithin ? parseFraction(plan.limits.minWithin) : null,
  });
  const afterCandidates = evaluateCandidates(working, plan);
  result.after = { verify: afterReport, compare: afterCandidates };

  // 与“当时的承诺”对比
  if (previousOutcome) {
    result.changes = diffOutcomes(previousOutcome, {
      verify: afterReport,
      compare: afterCandidates,
    });
  } else {
    result.changes = [{
      type: 'parameter-range',
      detail: '未提供此前承诺，仅记录观测收紧后的适用参数范围与新结论',
    }];
  }

  // 情景核验
  for (const t of plan.tests ?? []) {
    result.tests.push(runTest(model, working, t));
  }
  return result;
}

function summarizePoly(poly) {
  const out = {};
  for (const [name, r] of poly.box) {
    out[name] = [r.lo.toString(), r.hi.toString()];
  }
  return out;
}

// 模型对象含 Map/Affine，structuredClone 在 Node 22 可用，
// 但为保持显式与可移植，这里走 measures 的克隆路径
import { cloneModel } from './measures.mjs';
function structuredCloneLite(model) { return cloneModel(model); }

function runTest(originalModel, workingModel, test) {
  const point = new Map(Object.entries(test.set).map(([k, v]) => [k, parseFraction(v)]));
  const base = { id: test.id, set: test.set, asIndependentRule: Boolean(test.asIndependentRule) };

  const poly = Polytope.fromModel(originalModel);
  const inOriginal = poly.isFeasiblePoint(point);

  if (test.asIndependentRule && !inOriginal) {
    // 孤立规则：在该点单独实例化，验证只能经零概率边进入的循环
    const modelForTest = cloneModel(originalModel);
    for (const [name, v] of point) {
      if (modelForTest.params.has(name)) modelForTest.params.set(name, { lo: v, hi: v });
    }
    // 孤立规则点可能违反原 constraint，编译仅用于实例化，跳过可行域检查
    const states = modelForTest.stateOrder;
    let trans;
    try {
      trans = instantiate(modelForTest, point, modelForTest.start.profile);
    } catch (error) {
      return { ...base, status: 'invalid', error: error.message };
    }
    const measure = modelForTest.measures[0] ?? null;
    const target = measure ? measure.to : [...modelForTest.terminals][0];
    const start = measure ? measure.from : modelForTest.start.state;
    const loops = analyzeLoops(states, trans, start, target);
    const reach = reachProbabilities(states, trans, target).get(start);
    return {
      ...base,
      status: 'isolated-rule',
      inOriginalFeasibleSet: false,
      reachAtPoint: reach.toString(),
      zeroEntryLoops: loops.zeroEntrySccs.map((m) => [...m]),
      positiveLoops: loops.witnessSccs.map((m) => [...m]),
      note: '该点位于声明可行域之外，仅作为孤立规则核验，不并入模型承诺',
    };
  }

  if (!inOriginal) {
    return { ...base, status: 'infeasible-point',
      note: '给定参数点不在声明可行域内，且未标记 asIndependentRule' };
  }
  const states = workingModel.stateOrder;
  const trans = instantiate(workingModel, point, workingModel.start.profile);
  const measure = workingModel.measures[0] ?? null;
  const target = measure ? measure.to : [...workingModel.terminals][0];
  const start = measure ? measure.from : workingModel.start.state;
  const reach = reachProbabilities(states, trans, target).get(start);
  const loops = analyzeLoops(states, trans, start, target);
  return {
    ...base,
    status: reach.isOne() ? 'guaranteed-at-point' : 'counterexample-at-point',
    inOriginalFeasibleSet: true,
    reachAtPoint: reach.toString(),
    witnessLoops: loops.witnessSccs.map((m) => [...m]),
  };
}

function diffOutcomes(before, after) {
  const changes = [];
  const b0 = before.verify?.measures?.[0];
  const a0 = after.verify?.measures?.[0];
  if (b0 && a0) {
    if (b0.eventualReturn.min.toString() !== a0.eventualReturn.min.toString() ||
        b0.eventualReturn.longRun.verdict !== a0.eventualReturn.longRun.verdict) {
      changes.push({
        type: 'site-conclusion',
        measure: a0.measure,
        from: { verdict: b0.eventualReturn.longRun.verdict,
                minReturn: b0.eventualReturn.min.toString() },
        to: { verdict: a0.eventualReturn.longRun.verdict,
              minReturn: a0.eventualReturn.min.toString() },
      });
    }
    if (b0.withinHorizon && a0.withinHorizon &&
        b0.withinHorizon.minReturned.toString() !== a0.withinHorizon.minReturned.toString()) {
      changes.push({
        type: 'site-conclusion',
        aspect: 'within-horizon',
        from: b0.withinHorizon.minReturned.toString(),
        to: a0.withinHorizon.minReturned.toString(),
      });
    }
  }
  const beforeRank = before.compare?.ranking;
  const afterRank = after.compare?.ranking;
  if (beforeRank && afterRank && JSON.stringify(beforeRank) !== JSON.stringify(afterRank)) {
    changes.push({ type: 'measure-choice', from: beforeRank, to: afterRank });
  }
  const beforeDecision = before.compare?.decision?.status;
  const afterDecision = after.compare?.decision?.status;
  if (beforeDecision && afterDecision && beforeDecision !== afterDecision) {
    changes.push({ type: 'measure-choice', aspect: 'decision',
      from: beforeDecision, to: afterDecision });
  }
  if (!changes.length) {
    changes.push({ type: 'parameter-range',
      detail: '观测只收紧了适用参数范围，站点结论与措施排名均未改变' });
  }
  return changes;
}
