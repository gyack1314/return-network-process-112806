// 编译校验与参数点实例化。
// 校验：状态引用、终态、条件移动的属性划分、起点画像、概率归一。
// 实例化：给定参数取值点与物品画像，展开为具体的有限马尔可夫链。

import { F } from './fraction.mjs';
import { Polytope } from './polytope.mjs';

export class CompileError extends Error {}

export function compileModel(model) {
  const errors = [];
  const warnings = [];
  const fail = (m) => errors.push(m);

  // 1. 状态与终态
  for (const name of model.stateOrder) {
    const state = model.states.get(name);
    const isTerminal = model.terminals.has(name);
    if (isTerminal && state.blocks.length) fail(`终态 ${name} 不能声明去向`);
    if (!isTerminal && !state.blocks.length) fail(`非终态 ${name} 缺少去向声明`);
  }
  for (const t of model.terminals) {
    if (!model.states.has(t)) fail(`终态 ${t} 未声明`);
  }

  // 2. 去向引用与参数引用
  const declaredParams = new Set(model.params.keys());
  for (const state of model.states.values()) {
    for (const block of state.blocks) {
      for (const edge of block.edges) {
        if (!model.states.has(edge.to)) fail(`${state.name} 的去向 ${edge.to} 未声明`);
        for (const p of edge.weight.params()) {
          if (!declaredParams.has(p)) fail(`${state.name} 的去向权重引用了未声明参数 ${p}`);
        }
      }
    }
  }

  // 3. 条件移动必须构成属性取值的完整划分
  for (const state of model.states.values()) {
    if (model.terminals.has(state.name)) continue;
    const guarded = state.blocks.filter((b) => b.guard);
    if (guarded.length && guarded.length !== state.blocks.length) {
      fail(`状态 ${state.name} 混用了条件移动与无条件移动`);
    }
    if (guarded.length) {
      const attrs = new Set(guarded.map((b) => b.guard.attr));
      if (attrs.size > 1) fail(`状态 ${state.name} 的条件引用了多个属性，暂不支持`);
      const attr = guarded[0].guard.attr;
      if (!model.attributes.has(attr)) fail(`状态 ${state.name} 引用了未声明属性 ${attr}`);
      const domain = model.attributes.get(attr);
      const values = guarded.map((b) => b.guard.value);
      for (const v of values) {
        if (!domain.includes(v)) fail(`状态 ${state.name} 的条件值 ${v} 不在属性 ${attr} 定义域内`);
      }
      if (new Set(values).size !== values.length) fail(`状态 ${state.name} 的条件值重复`);
      if (values.length !== domain.length) {
        fail(`状态 ${state.name} 的条件移动未覆盖属性 ${attr} 的全部取值（${domain.join(', ')}）`);
      }
    }
  }

  // 4. 起点
  if (!model.start) {
    const first = model.stateOrder.find((n) => !model.terminals.has(n));
    if (!first) fail('模型没有非终态起点');
    else model.start = { state: first, profile: new Map() };
  } else {
    if (!model.states.has(model.start.state)) fail(`起点 ${model.start.state} 未声明`);
  }
  if (model.start) {
    for (const [attr, value] of model.start.profile) {
      if (!model.attributes.has(attr)) fail(`起点引用了未声明属性 ${attr}`);
      else if (!model.attributes.get(attr).includes(value)) fail(`起点的 ${attr}=${value} 不在定义域内`);
    }
  }

  // 5. 度量
  for (const m of model.measures) {
    if (!model.states.has(m.from)) fail(`measure 的起点 ${m.from} 未声明`);
    if (!model.states.has(m.to)) fail(`measure 的终点 ${m.to} 未声明`);
  }

  // 6. 可行域
  let poly = null;
  let vertices = null;
  if (!errors.length) {
    poly = Polytope.fromModel(model);
    if (!poly.feasible()) fail('参数约束无可行取值（声明的上下界与 constraint 冲突）');
  }

  return { model, errors, warnings, poly, vertices, profile: model.start?.profile ?? new Map() };
}

// 枚举可行顶点并在每个顶点上验证概率合法性
export function validateProbabilities(compiled) {
  const { model, poly } = compiled;
  const vertices = poly.enumerateVertices();
  if (vertices === null) {
    return { ok: false, reason: 'too-many-vertices', checks: [] };
  }
  const checks = [];
  for (const point of vertices) {
    for (const state of model.states.values()) {
      if (model.terminals.has(state.name)) continue;
      const block = selectBlock(state, compiled.profile);
      let sum = F.zero();
      for (const edge of block.edges) {
        const p = edge.weight.evaluate(point);
        if (p.lt(F.zero()) || p.gt(F.one())) {
          checks.push({ point, state: state.name, edge: edge.to, problem: 'out-of-range', value: p });
        }
        sum = sum.add(p);
      }
      if (!sum.isOne()) {
        checks.push({ point, state: state.name, problem: 'not-normalized', sum });
      }
    }
  }
  return { ok: checks.length === 0, reason: checks.length ? 'invalid-probability' : null, checks, vertices };
}

export function selectBlock(state, profile) {
  if (!state.blocks[0].guard) return state.blocks[0];
  const attr = state.blocks[0].guard.attr;
  const value = profile.get(attr);
  const block = state.blocks.find((b) => b.guard.value === value);
  if (!block) throw new CompileError(`物品画像缺少属性 ${attr}，无法在状态 ${state.name} 选择移动`);
  return block;
}

// 在具体参数点上实例化马尔可夫链
// 返回 trans: Map<state, Array<{to, prob: F}>>
export function instantiate(model, point, profile) {
  const trans = new Map();
  for (const name of model.stateOrder) {
    const state = model.states.get(name);
    if (model.terminals.has(name)) {
      trans.set(name, []);
      continue;
    }
    const block = selectBlock(state, profile);
    trans.set(name, block.edges.map((e) => ({ to: e.to, prob: e.weight.evaluate(point) })));
  }
  return trans;
}
