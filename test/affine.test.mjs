import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAffine } from '../src/affine.mjs';
import { parseFraction } from '../src/fraction.mjs';

const box = new Map([
  ['p', [parseFraction('1/4'), parseFraction('1/2')]],
  ['q', [parseFraction('1/2'), parseFraction('1')]],
]);

test('解析常数、参数与线性组合', () => {
  assert.equal(parseAffine('1-p').toString(), '1-p');
  assert.equal(parseAffine('1/2*p + 1/2').toString(), '1/2+1/2*p');
  assert.equal(parseAffine('q/2').toString(), '1/2*q');
  assert.equal(parseAffine('p*3 - 2*q').toString(), '3*p-2*q');
});

test('同一参数在表达式中合并系数', () => {
  const e = parseAffine('p + 1/2*p');
  assert.equal(e.toString(), '3/2*p');
});

test('盒子上的上下界在端点取得', () => {
  const e = parseAffine('1-p');
  const [lo, hi] = e.interval(box);
  assert.equal(lo.toString(), '1/2');
  assert.equal(hi.toString(), '3/4');
  const neg = parseAffine('-q+1');
  const [lo2, hi2] = neg.interval(box);
  assert.equal(lo2.toString(), '0');
  assert.equal(hi2.toString(), '1/2');
});

test('求值绑定同一个参数点', () => {
  const point = new Map([['p', parseFraction('1/3')], ['q', parseFraction('2/3')]]);
  assert.equal(parseAffine('p+q').evaluate(point).toString(), '1');
  assert.equal(parseAffine('1-p-q').evaluate(point).isZero(), true);
});

test('非法表达式报错', () => {
  assert.throws(() => parseAffine('p +'));
  assert.throws(() => parseAffine('p @ q'));
});
