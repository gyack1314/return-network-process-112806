// 现场措施（每场活动只能选一种）作用于模型的深拷贝：
//   replace: 收紧同一来源参数的可行区间（改变该参数约束下的全部相关分支）
//   change:  改写指定状态某条去向的权重（同一参数约束下的一组分支联动）
// 改写后重新编译，概率不合法的措施直接判无效，不进入审批比较。

import { parseFraction } from './fraction.mjs';
import { parseAffine } from './affine.mjs';
import { compileModel } from './validate.mjs';

export function cloneModel(model) {
  return {
    params: new Map([...model.params].map(([n, r]) => [n, { lo: r.lo, hi: r.hi }])),
    constraints: model.constraints.map((c) => ({ op: c.op, expr: c.expr })),
    attributes: new Map([...model.attributes].map(([n, vs]) => [n, [...vs]])),
    states: new Map(model.states.values().map((s) => [s.name, {
      name: s.name,
      line: s.line,
      blocks: s.blocks.map((b) => ({
        guard: b.guard ? { ...b.guard } : null,
        edges: b.edges.map((e) => ({ to: e.to, weight: e.weight })),
      })),
    }])),
    stateOrder: [...model.stateOrder],
    terminals: new Set(model.terminals),
    start: model.start
      ? { state: model.start.state, profile: new Map(model.start.profile) }
      : null,
    measures: model.measures.map((m) => ({ ...m })),
  };
}

export function applyAction(model, action) {
  const patched = cloneModel(model);
  const changes = [];

  if (action.replace) {
    for (const [name, pair] of Object.entries(action.replace)) {
      if (!patched.params.has(name)) {
        throw new Error(`措施 ${action.id} 的 replace 引用了未声明参数 ${name}`);
      }
      const lo = parseFraction(pair[0]);
      const hi = parseFraction(pair[1]);
      const cur = patched.params.get(name);
      if (lo.lt(cur.lo) || hi.gt(cur.hi)) {
        throw new Error(`措施 ${action.id} 对 ${name} 的区间超出原声明范围（措施只能收紧）`);
      }
      cur.lo = lo;
      cur.hi = hi;
      changes.push(`参数 ${name} 收紧到 [${lo}, ${hi}]`);
    }
  }

  if (action.change) {
    for (const [stateName, spec] of Object.entries(action.change)) {
      // 两种写法：直接 {目标:权重}，或 { guard: {属性:取值}, edges: {目标:权重} }
      const guard = spec.guard ?? null;
      const edgeMap = spec.edges ?? spec;
      const state = patched.states.get(stateName);
      if (!state) throw new Error(`措施 ${action.id} 的 change 引用了未声明状态 ${stateName}`);
      if (patched.terminals.has(stateName)) {
        throw new Error(`措施 ${action.id} 不能改写终态 ${stateName}`);
      }
      const targetBlocks = state.blocks.filter((b) => {
        if (!guard) return true;
        const [attr, value] = Object.entries(guard)[0];
        return b.guard && b.guard.attr === attr && b.guard.value === value;
      });
      if (!targetBlocks.length) {
        throw new Error(`措施 ${action.id} 在状态 ${stateName} 找不到条件块 ${JSON.stringify(guard)}`);
      }
      for (const block of targetBlocks) {
        for (const [to, weightText] of Object.entries(edgeMap)) {
          const edge = block.edges.find((e) => e.to === to);
          if (weightText === null) {
            block.edges = block.edges.filter((e) => e.to !== to);
            continue;
          }
          if (!edge) {
            // 允许引入新去向，但目标状态必须已声明
            if (!patched.states.has(to)) {
              throw new Error(`措施 ${action.id} 引入了未声明状态 ${to}`);
            }
            block.edges.push({ to, weight: parseAffine(weightText) });
          } else {
            edge.weight = parseAffine(weightText);
          }
        }
      }
      changes.push(`状态 ${stateName}${guard ? '（' + Object.entries(guard).map(([k, v]) => k + '=' + v).join(',') + '）' : ''} ` +
        `的去向权重改写：${Object.entries(edgeMap).map(([t, w]) => t + '=' + w).join(', ')}`);
    }
  }

  return { model: patched, changes };
}

// 编译一个候选方案，返回 { id, cost, compiled, changes, valid, error }
export function buildCandidate(baseModel, action) {
  try {
    const { model, changes } = applyAction(baseModel, action);
    const compiled = compileModel(model);
    if (compiled.errors.length) {
      return { id: action.id, cost: BigInt(action.cost), valid: false,
        error: compiled.errors.join('；'), changes };
    }
    return { id: action.id, cost: BigInt(action.cost), valid: true, compiled, changes, model };
  } catch (error) {
    return { id: action.id, cost: BigInt(action.cost), valid: false, error: error.message, changes: [] };
  }
}

// 基线（不采取任何措施）
export function buildBaseline(model) {
  const compiled = compileModel(cloneModel(model));
  return { id: 'baseline', cost: 0n, valid: compiled.errors.length === 0,
    compiled, error: compiled.errors.join('；'), changes: ['不采取措施'], model: compiled.model };
}
