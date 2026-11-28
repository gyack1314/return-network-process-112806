import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow } from '../src/parser.mjs';

const FLOW = `
parameter p in [1/4,1/2]
parameter q in [1/2,1]
constraint p+q<=5/4
attribute batch in [a,b]
state s -> t:p, u:1-p if batch=a
state s -> t:1 if batch=b
state t -> recovered:1
state u -> u:1
terminal recovered
start s where batch=a
measure success from s to recovered
`;

test('解析完整声明并保留行结构', () => {
  const m = parseFlow(FLOW);
  assert.deepEqual([...m.params.keys()], ['p', 'q']);
  assert.equal(m.params.get('p').lo.toString(), '1/4');
  assert.equal(m.constraints[0].op, '<=');
  assert.deepEqual(m.attributes.get('batch'), ['a', 'b']);
  assert.equal(m.states.get('s').blocks.length, 2);
  assert.deepEqual([...m.terminals], ['recovered']);
  assert.equal(m.start.state, 's');
  assert.equal(m.start.profile.get('batch'), 'a');
  assert.equal(m.measures[0].kind, 'success');
});

test('注释与空行被忽略', () => {
  const m = parseFlow('# 注释\n\nparameter p in [0,1]\nstate s -> s:1\nterminal t\n');
  assert.equal(m.params.size, 1);
});

test('错误带行号', () => {
  assert.throws(() => parseFlow('state s -> t:1\nparameter p in [1,0]'), /第 2 行/);
  assert.throws(() => parseFlow('bogus x'), /第 1 行/);
  assert.throws(() => parseFlow('constraint p+q'), /第 1 行/);
});

test('支持连字符状态名', () => {
  const m = parseFlow('state booth-a -> booth-a:1\nterminal lost\nmeasure success from booth-a to lost');
  assert.ok(m.states.has('booth-a'));
});
