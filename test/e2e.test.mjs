import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseFlow } from '../src/parser.mjs';
import { compileModel, validateProbabilities } from '../src/validate.mjs';
import { verify } from '../src/verify.mjs';
import { evaluateCandidates } from '../src/compare.mjs';
import { recheck } from '../src/recheck.mjs';
import { parseFraction } from '../src/fraction.mjs';

const load = (p) => readFile(new URL('../' + p, import.meta.url), 'utf8');

async function compiled(rel = 'inputs/return.flow') {
  return compileModel(parseFlow(await load(rel)));
}

test('verify：跨顶点聚合最坏/最好归还率并给出反例', async () => {
  const c = await compiled();
  const r = verify(c, {
    horizon: 7,
    minEventual: parseFraction('9/10'),
    minWithin: parseFraction('3/4'),
  });
  const m = r.measures[0];
  assert.equal(m.eventualReturn.min.toString(), '3/4');
  assert.equal(m.eventualReturn.max.toString(), '1');
  assert.equal(m.eventualReturn.longRun.verdict, 'counterexample');
  assert.deepEqual(m.eventualReturn.longRun.witness.params, { p: '1/4', q: '1' });
  assert.ok(m.eventualReturn.longRun.witness.loops.flat().includes('side'));
});

test('verify：门槛可达时给出 guarantee', async () => {
  const c = await compiled();
  const r = verify(c, { horizon: 7, minEventual: parseFraction('3/4') });
  assert.equal(r.measures[0].eventualReturn.longRun.verdict, 'guarantee');
});

test('verify：无条件期望发散与条件期望范围同时给出并标注适用范围', async () => {
  const c = await compiled();
  const r = verify(c, { horizon: 7 });
  const er = r.measures[0].eventualReturn;
  assert.equal(er.unconditionalTime.diverges, true);
  assert.equal(er.unconditionalTime.scope.includes('全部物品'), true);
  assert.equal(er.conditionalTime.min.toString(), '2');
  assert.equal(er.conditionalTime.max.toString(), '11/2');
  assert.match(er.conditionalTime.scope, /仅最终归还/);
});

test('verify：限期结论独立成立，即使长期不保证', async () => {
  const c = await compiled();
  const r = verify(c, { horizon: 7, minWithin: parseFraction('3/4') });
  const wh = r.measures[0].withinHorizon;
  assert.equal(wh.meetsThreshold, true);
  assert.equal(wh.minReturned.toString(), '3/4');
  assert.equal(wh.maxReturned.toString(), '31/32');
  assert.match(wh.conditionalTime.scope, /按时归还/);
});

test('verify：零概率孤立循环只作结构提示，不算反例', async () => {
  const model = parseFlow(`
parameter p in [0,1/2]
state entrance -> loop:p, check:1-p
state check -> recovered:1
state loop -> loop:1
terminal recovered`);
  const c = compileModel(model);
  const r = verify(c, {});
  // 最坏点 p=1/2 有正概率进入 loop => 反例；p=0 顶点的 loop 为孤立循环
  assert.equal(r.measures[0].eventualReturn.longRun.verdict, 'counterexample');
  assert.ok(r.structuralNotes.some((n) => n.members.includes('loop')));
});

test('compare：staff 以可保证 100% 归还胜出并消耗预算', async () => {
  const model = parseFlow(await load('inputs/return.flow'));
  const plan = JSON.parse(await load('inputs/plans.json'));
  const out = evaluateCandidates(model, plan);
  assert.deepEqual(out.ranking, ['staff', 'baseline', 'redirect']);
  assert.equal(out.decision.status, 'selected');
  assert.equal(out.decision.selected, 'staff');
  assert.equal(out.decision.budgetLeft, '0');
  const staff = out.candidates.find((c) => c.id === 'staff');
  assert.equal(staff.appraisal.longRunVerdict, 'guarantee');
  assert.equal(staff.appraisal.guaranteedMinReturn, '1');
});

test('compare：超预算候选被剔除', async () => {
  const model = parseFlow(await load('examples/multi-site.flow'));
  const plan = JSON.parse(await load('examples/multi-site.plans.json'));
  const out = evaluateCandidates(model, plan);
  // expensive-overhaul 同时超预算且概率不合法，归入 rejected
  assert.ok(out.rejected.some((o) => o.id === 'expensive-overhaul'));
  assert.ok(out.rejected.some((o) => o.id === 'broken-normalization'));
  assert.ok(out.ranking.includes('collector'));
  assert.equal(out.decision.selected, 'collector');
});

test('compare：并列且预算无法区分时给未决与补测建议', async () => {
  const model = parseFlow(`
parameter q in [1/2,1]
state s -> recovered:1-q, loop:q
state loop -> loop:1
terminal recovered`);
  const plan = {
    limits: { budget: 2, horizon: 4, minEventual: '1/4' },
    actions: [
      { id: 'a1', cost: 1, replace: { q: ['1/2', '3/4'] } },
      { id: 'a2', cost: 1, replace: { q: ['1/2', '3/4'] } },
    ],
  };
  const out = evaluateCandidates(model, plan);
  assert.equal(out.decision.status, 'undecided-tie');
  assert.ok(out.decision.undecided);
  assert.ok(out.decision.followUpTests.length > 0);
});

test('compare：门槛不满足时不得标记达标', async () => {
  const model = parseFlow(`
parameter q in [1/2,1]
state s -> recovered:1-q, loop:q
state loop -> loop:1
terminal recovered`);
  const plan = { limits: { budget: 1, minEventual: '1/2' }, actions: [] };
  const out = evaluateCandidates(model, plan);
  assert.equal(out.decision.status, 'threshold-not-met');
  assert.equal(out.decision.undecided, true);
});

test('recheck：观测收紧参数并把变化归类，tests 区分反例与孤立规则', async () => {
  const model = parseFlow(await load('inputs/return.flow'));
  const plan = JSON.parse(await load('inputs/plans.json'));
  const before = evaluateCandidates(model, plan);
  const out = recheck(model, plan, { verify: verify(compileModel(model), {
    horizon: 7, minEventual: parseFraction('9/10'), minWithin: parseFraction('3/4') }),
    compare: before });
  assert.equal(out.observations[0].rangeAfter.q[1], '3/4');
  assert.ok(out.changes.every((c) => ['parameter-range', 'site-conclusion', 'measure-choice'].includes(c.type)));
  const trap = out.tests.find((t) => t.id === 'trap');
  assert.equal(trap.status, 'counterexample-at-point');
  assert.equal(trap.reachAtPoint, '3/4');
  const zero = out.tests.find((t) => t.id === 'zero-entry');
  assert.equal(zero.status, 'isolated-rule');
  assert.ok(zero.zeroEntryLoops.flat().includes('loop'));
});

test('recheck：冲突观测直接报错而不是悄悄接受', async () => {
  const model = parseFlow(await load('inputs/return.flow'));
  const plan = {
    limits: {},
    observations: [{ id: 'bad', restrict: { q: ['2', '3'] }, source: 'x' }],
    actions: [],
  };
  assert.throws(() => recheck(model, plan), /无交集/);
});

test('措施只能收紧参数区间，越界即无效', async () => {
  const model = parseFlow(await load('inputs/return.flow'));
  const plan = {
    limits: {},
    actions: [{ id: 'wild', cost: 1, replace: { q: ['0', '1'] } }],
  };
  const out = evaluateCandidates(model, plan);
  assert.equal(out.rejected[0].id, 'wild');
});

test('无效模型（概率不归一）在 compile 阶段被拦截', () => {
  const model = parseFlow(`
parameter p in [0,1]
state s -> t:p, u:1
state t -> recovered:1
state u -> recovered:1
terminal recovered`);
  const c = compileModel(model);
  const check = validateProbabilities(c);
  assert.equal(check.ok, false);
  const r = verify(c, {});
  assert.equal(r.reason, 'invalid-probability');
});

test('verify：参数维度过高时三态为 unknown，限期给保守合法区间', async () => {
  const c = compileModel(parseFlow(await load('examples/high-dim.flow')));
  const r = verify(c, { horizon: 5, minEventual: parseFraction('9/10'), minWithin: parseFraction('1/2') });
  assert.equal(r.exact, false);
  assert.equal(r.reason, 'too-many-vertices');
  const m = r.measures[0];
  assert.equal(m.eventualReturn.longRun.verdict, 'unknown');
  const wh = m.withinHorizon;
  assert.equal(wh.conservative, true);
  assert.ok(wh.minReturned.gte(parseFraction('0')));
  assert.ok(wh.maxReturned.lte(parseFraction('1')));
  assert.equal(wh.meetsThreshold, false);
});
