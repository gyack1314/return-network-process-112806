import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow } from '../src/parser.mjs';
import { Polytope } from '../src/polytope.mjs';
import { parseFraction } from '../src/fraction.mjs';

function polyOf(text) {
  return Polytope.fromModel(parseFlow(text));
}

test('无约束盒子枚举全部角点', () => {
  const poly = polyOf('parameter p in [0,1]\nparameter q in [0,1]\nstate s -> s:1\nterminal t\n');
  const vs = poly.enumerateVertices();
  assert.equal(vs.length, 4);
});

test('半空间约束切掉部分角点', () => {
  const text = `
parameter p in [1/4,1/2]
parameter q in [1/2,1]
constraint p+q<=5/4
state s -> s:1
terminal t`;
  const poly = polyOf(text);
  const vs = poly.enumerateVertices();
  // 被切掉的点：(1/2,1)；约束边界新增 (1/2,3/4)、(1/4,1)
  const keys = vs.map((p) => p.get('p').toString() + ',' + p.get('q').toString()).sort();
  assert.deepEqual(keys, [
    '1/2,1/2', '1/2,3/4', '1/4,1', '1/4,1/2', '1/4,3/4',
  ].sort());
  for (const v of vs) assert.ok(poly.isFeasiblePoint(v));
});

test('矛盾约束判定不可行', () => {
  const poly = polyOf(`
parameter p in [0,1]
constraint p>=2
state s -> s:1
terminal t`);
  assert.equal(poly.feasible(), false);
});

test('观测收紧与原可行域求交，冲突时报错', () => {
  const poly = polyOf('parameter p in [0,1]\nstate s -> s:1\nterminal t');
  const next = poly.intersectRanges({ p: ['1/2', '3/4'] });
  assert.equal(next.box.get('p').lo.toString(), '1/2');
  assert.equal(next.box.get('p').hi.toString(), '3/4');
  assert.throws(() => poly.intersectRanges({ p: ['2', '3'] }));
});

test('超出精确枚举规模时返回 null 而不是伪造结论', () => {
  const lines = [];
  for (let i = 0; i < 11; i++) lines.push(`parameter x${i} in [0,1]`);
  lines.push('state s -> s:1', 'terminal t');
  const poly = polyOf(lines.join('\n'));
  assert.equal(poly.enumerateVertices(), null);
});

test('收紧后仍为可行域（与 inputs/plans 的观测场景一致）', () => {
  const text = `
parameter q in [1/2,1]
constraint q<=3/4
state s -> s:1
terminal t`;
  const poly = polyOf(text);
  const next = poly.intersectRanges({ q: ['1/2', '3/4'] });
  assert.ok(next.feasible());
  assert.ok(parseFraction('3/4').eq(next.box.get('q').hi));
});
