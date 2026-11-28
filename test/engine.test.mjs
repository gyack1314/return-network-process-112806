import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseFlow } from '../src/parser.mjs';
import { compileModel, instantiate, validateProbabilities } from '../src/validate.mjs';
import {
  reachProbabilities, expectedHittingTime, finiteHorizon,
  conditionalHitTime, analyzeLoops, findSCCs,
} from '../src/engine.mjs';
import { F, parseFraction } from '../src/fraction.mjs';

async function load(rel = 'inputs/return.flow') {
  const text = await readFile(new URL('../' + rel, import.meta.url), 'utf8');
  return parseFlow(text);
}

function point(obj) {
  return new Map(Object.entries(obj).map(([k, v]) => [k, parseFraction(v)]));
}

test('吸收概率：q=1 时 side/loop 是正概率闭循环，归还率 3/4', async () => {
  const model = await load();
  const trans = instantiate(model, point({ p: '1/4', q: '1' }), new Map());
  const r = reachProbabilities(model.stateOrder, trans, 'recovered');
  assert.equal(r.get('entrance').toString(), '3/4');
  assert.equal(r.get('loop').isZero(), true);
  assert.equal(r.get('side').isZero(), true);
});

test('吸收概率：q<1 时所有点保证归还', async () => {
  const model = await load();
  for (const q of ['1/2', '3/4']) {
    const trans = instantiate(model, point({ p: '1/4', q }), new Map());
    const r = reachProbabilities(model.stateOrder, trans, 'recovered');
    assert.ok(r.get('entrance').isOne());
  }
});

test('期望时间：保证归还点有限，反例点无条件期望发散', async () => {
  const model = await load();
  const good = instantiate(model, point({ p: '1/4', q: '1/2' }), new Map());
  const tauGood = expectedHittingTime(model.stateOrder, good, 'recovered');
  assert.equal(tauGood.values.get('entrance').toString(), '11/4');
  assert.equal(tauGood.divergent.has('entrance'), false);

  const bad = instantiate(model, point({ p: '1/4', q: '1' }), new Map());
  const tauBad = expectedHittingTime(model.stateOrder, bad, 'recovered');
  assert.equal(tauBad.values.get('entrance'), null);
  assert.ok(tauBad.divergent.size > 0);
});

test('限期 DP 与封闭解一致（几何重试链）', async () => {
  const model = await load();
  const trans = instantiate(model, point({ p: '1/4', q: '1/2' }), new Map());
  const fh = finiteHorizon(model.stateOrder, trans, 'entrance', 'recovered', 7);
  // H=7 累计归还率 31/32
  assert.equal(fh.cumulativeCurve[6].toString(), '31/32');
  const cond = conditionalHitTime(fh.hitAt);
  assert.ok(cond.defined);
  assert.equal(cond.scope.toString(), '31/32');
});

test('限期条件期望只覆盖按时归还的质量', () => {
  // 两步：第一步归还 1/2，第二步归还 1/4，其余永不归还
  const hitAt = [parseFraction('1/2'), parseFraction('1/4')];
  const c = conditionalHitTime(hitAt);
  // E[T|T<=2] = (1*1/2 + 2*1/4)/(3/4) = 4/3
  assert.equal(c.value.toString(), '4/3');
  assert.equal(c.scope.toString(), '3/4');
});

test('SCC 只沿正概率边：零概率边不构成循环', async () => {
  const model = await load();
  const trans = instantiate(model, point({ p: '0', q: '1' }), new Map());
  const { comps, isClosed } = findSCCs(model.stateOrder, trans);
  // entrance->loop 的 p=0，entrance 只能到 check；loop/side 闭但 entrance 不可达
  const loops = analyzeLoops(model.stateOrder, trans, 'entrance', 'recovered');
  assert.equal(loops.witnessSccs.length, 0);
  assert.ok(loops.zeroEntrySccs.some((m) => m.includes('loop')));
  const r = reachProbabilities(model.stateOrder, trans, 'recovered');
  assert.ok(r.get('entrance').isOne());
});

test('结构分析区分正概率反例循环与孤立循环', async () => {
  const model = await load();
  const bad = instantiate(model, point({ p: '1/4', q: '1' }), new Map());
  const loops = analyzeLoops(model.stateOrder, bad, 'entrance', 'recovered');
  assert.ok(loops.witnessSccs.some((m) => m.includes('side') && m.includes('loop')));
  assert.equal(loops.zeroEntrySccs.length, 0);
});

test('全部可行顶点通过概率归一校验', async () => {
  const model = await load();
  const compiled = compileModel(model);
  const check = validateProbabilities(compiled);
  assert.ok(check.ok);
  assert.equal(check.vertices.length, 5);
});

test('非归一概率被逐点捕获', () => {
  const model = parseFlow(`
parameter p in [0,1]
state s -> t:p, u:1
state t -> recovered:1
state u -> lost:1
terminal recovered
terminal lost`);
  const compiled = compileModel(model);
  const check = validateProbabilities(compiled);
  assert.equal(check.ok, false);
  assert.equal(check.checks[0].problem, 'not-normalized');
});

test('简单两状态吸收链的精确解', () => {
  // s -> recovered:1/3, s:2/3；r= (1/3)/(1/3)=1, τ = 1/(1/3)=3
  const model = parseFlow('state s -> recovered:1/3, s:2/3\nterminal recovered');
  const trans = instantiate(model, new Map(), new Map());
  const r = reachProbabilities(model.stateOrder, trans, 'recovered');
  const tau = expectedHittingTime(model.stateOrder, trans, 'recovered');
  assert.ok(r.get('s').isOne());
  assert.equal(tau.values.get('s').toString(), '3');
});
