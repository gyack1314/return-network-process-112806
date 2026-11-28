import { test } from 'node:test';
import assert from 'node:assert/strict';
import { F, parseFraction } from '../src/fraction.mjs';

test('分数四则运算保持精确', () => {
  const a = parseFraction('1/4');
  const b = parseFraction('2/3');
  assert.equal(a.add(b).toString(), '11/12');
  assert.equal(b.sub(a).toString(), '5/12');
  assert.equal(a.mul(b).toString(), '1/6');
  assert.equal(b.div(a).toString(), '8/3');
});

test('分数自动约分与符号归一', () => {
  assert.equal(parseFraction('4/8').toString(), '1/2');
  assert.equal(new F(3n, -6n).toString(), '-1/2');
  assert.equal(parseFraction('0.125').toString(), '1/8');
});

test('比较与零一判定', () => {
  assert.ok(parseFraction('1/3').lt(parseFraction('1/2')));
  assert.ok(F.one().isOne());
  assert.ok(F.zero().isZero());
  assert.throws(() => new F(1n, 0n));
});

test('BigInt 长运算不产生浮点误差', () => {
  const x = parseFraction('1/100000000000000000000');
  const y = parseFraction('1/100000000000000000000');
  assert.equal(x.add(y).toString(), '1/50000000000000000000');
});
