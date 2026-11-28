// 归还过程声明语言（.flow）解析器。
//
// 语法（每行一条声明，# 开头为注释）：
//   parameter NAME in [lo,hi]
//   constraint EXPR <= EXPR        （亦支持 >=、=）
//   attribute NAME in [v1,v2,...]
//   state NAME -> to1:weight1, to2:weight2 [if attr=value]
//   terminal NAME
//   start NAME [where attr=value, ...]
//   measure success|time from NAME to NAME
//
// weight 与约束右端均为仿射表达式（见 affine.mjs）。
// 同一状态可写多个带 if 的分块，表示按物品属性互斥的条件移动。

import { parseAffine } from './affine.mjs';
import { parseFraction } from './fraction.mjs';

export function parseFlow(text) {
  const model = {
    params: new Map(),
    constraints: [],
    attributes: new Map(),
    states: new Map(),
    stateOrder: [],
    terminals: new Set(),
    start: null,
    measures: [],
  };

  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i].replace(/#.*$/, '').trim();
    if (!raw) continue;
    try {
      parseLine(raw, model, lineNo);
    } catch (error) {
      throw new Error(`第 ${lineNo} 行：${error.message}`);
    }
  }
  return model;
}

function parseLine(line, model, lineNo) {
  const head = line.split(/\s+/, 1)[0];
  switch (head) {
    case 'parameter': return parseParameter(line, model);
    case 'constraint': return parseConstraint(line, model);
    case 'attribute': return parseAttribute(line, model);
    case 'state': return parseState(line, model, lineNo);
    case 'terminal': return parseTerminal(line, model, lineNo);
    case 'start': return parseStart(line, model);
    case 'measure': return parseMeasure(line, model, lineNo);
    default:
      throw new Error('未知声明 "' + head + '"');
  }
}

function parseParameter(line, model) {
  const m = line.match(/^parameter\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s*\[\s*([^,]+?)\s*,\s*(.+?)\s*\]$/);
  if (!m) throw new Error('parameter 声明格式应为 parameter 名称 in [下界,上界]');
  const [, name, loText, hiText] = m;
  if (model.params.has(name)) throw new Error('参数 ' + name + ' 重复声明');
  const lo = parseFraction(loText);
  const hi = parseFraction(hiText);
  if (lo.gt(hi)) throw new Error('参数 ' + name + ' 的下界大于上界');
  model.params.set(name, { lo, hi });
}

function parseConstraint(line, model) {
  const rest = line.slice('constraint'.length).trim();
  const ops = ['<=', '>=', '='];
  let op = null;
  let index = -1;
  for (const candidate of ops) {
    const at = rest.indexOf(candidate);
    if (at >= 0 && (index < 0 || at < index)) { op = candidate; index = at; }
  }
  if (!op) throw new Error('constraint 需要含 <=、>= 或 =');
  const lhsText = rest.slice(0, index).trim();
  const rhsText = rest.slice(index + op.length).trim();
  // 归一化为 lhs-rhs <= 0 / = 0
  const diff = parseAffine(lhsText).sub(parseAffine(rhsText));
  if (op === '>=') {
    model.constraints.push({ op: '<=', expr: diff.neg() });
  } else {
    model.constraints.push({ op, expr: diff });
  }
}

function parseAttribute(line, model) {
  const m = line.match(/^attribute\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s*\[\s*(.+?)\s*\]$/);
  if (!m) throw new Error('attribute 声明格式应为 attribute 名称 in [值1,值2,...]');
  const [, name, listText] = m;
  if (model.attributes.has(name)) throw new Error('属性 ' + name + ' 重复声明');
  const values = listText.split(',').map((v) => v.trim()).filter(Boolean);
  if (values.length < 2) throw new Error('属性 ' + name + ' 至少需要两个取值');
  if (new Set(values).size !== values.length) throw new Error('属性 ' + name + ' 取值重复');
  model.attributes.set(name, values);
}

function parseState(line, model, lineNo) {
  let rest = line.slice('state'.length).trim();
  let guard = null;
  const ifAt = rest.indexOf(' if ');
  if (ifAt >= 0) {
    const guardText = rest.slice(ifAt + 4).trim();
    rest = rest.slice(0, ifAt).trim();
    const gm = guardText.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)$/);
    if (!gm) throw new Error('条件应为 if 属性=取值');
    guard = { attr: gm[1], value: gm[2] };
  }
  const arrow = rest.indexOf('->');
  if (arrow < 0) throw new Error('state 声明需要 ->');
  const name = rest.slice(0, arrow).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) throw new Error('非法状态名 ' + name);
  const edgeText = rest.slice(arrow + 2).trim();
  const edges = edgeText.split(',').map((part) => {
    const colon = part.indexOf(':');
    if (colon < 0) throw new Error('去向应为 目标:权重');
    const to = part.slice(0, colon).trim();
    const weightText = part.slice(colon + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(to)) throw new Error('非法目标状态名 ' + to);
    return { to, weight: parseAffine(weightText) };
  });
  if (!edges.length) throw new Error('状态 ' + name + ' 没有去向');
  let state = model.states.get(name);
  if (!state) {
    state = { name, line: lineNo, blocks: [] };
    model.states.set(name, state);
    model.stateOrder.push(name);
  }
  state.blocks.push({ guard, edges });
}

function parseTerminal(line, model, lineNo) {
  const name = line.slice('terminal'.length).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) throw new Error('非法状态名 ' + name);
  if (model.terminals.has(name)) throw new Error('终态 ' + name + ' 重复声明');
  model.terminals.add(name);
  if (!model.states.has(name)) {
    model.states.set(name, { name, line: lineNo, blocks: [] });
    model.stateOrder.push(name);
  }
}

function parseStart(line, model) {
  const rest = line.slice('start'.length).trim();
  const whereAt = rest.indexOf(' where ');
  let stateName = rest;
  const profile = new Map();
  if (whereAt >= 0) {
    stateName = rest.slice(0, whereAt).trim();
    const clauses = rest.slice(whereAt + 7).split(',');
    for (const clause of clauses) {
      const m = clause.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)$/);
      if (!m) throw new Error('start 条件应为 属性=取值');
      profile.set(m[1], m[2]);
    }
  }
  model.start = { state: stateName, profile };
}

function parseMeasure(line, model, lineNo) {
  const m = line.match(/^measure\s+(success|time)\s+from\s+([A-Za-z_][A-Za-z0-9_-]*)\s+to\s+([A-Za-z_][A-Za-z0-9_-]*)\s*$/);
  if (!m) throw new Error('measure 声明应为 measure success|time from 状态 to 状态');
  model.measures.push({ kind: m[1], from: m[2], to: m[3], line: lineNo });
}
