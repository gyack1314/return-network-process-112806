// 马尔可夫链核验引擎（精确分数）。
//
// 对每一个可行参数顶点：
//   1. Tarjan 求强连通分量，区分吸收态、非归吸收闭 SCC（循环陷阱）、瞬态；
//   2. 线性方程求到达目标状态的吸收概率（归还保证）；
//   3. 求（无条件）期望到达步数；在保证归还时另给“仅限最终归还物品”的条件期望；
//   4. 限期 DP 求 H 步内累计归还/损失概率与限期条件平均步数。
//
// 另做结构分析：只能经零概率边进入的孤立循环单独标注，不计入反例。

import { F } from './fraction.mjs';

// ---------- Tarjan 强连通分量 ----------

export function findSCCs(states, trans) {
  const indexOf = new Map(states.map((s, i) => [s, i]));
  let n = states.length;
  let timer = 0;
  const idx = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const stack = [];
  const comps = [];

  // 强连通分量只沿严格正概率边建立：零概率边在实现中不会发生，
  // 不能把两个状态判成同一循环或同一闭包。
  const strong = (v) => {
    idx[v] = low[v] = timer++;
    stack.push(v);
    onStack[v] = 1;
    for (const { to, prob } of trans.get(states[v]) ?? []) {
      if (!indexOf.has(to) || prob.isZero()) continue;
      const w = indexOf.get(to);
      if (idx[w] === -1) {
        strong(w);
        low[v] = Math.min(low[v], low[w]);
      } else if (onStack[w]) {
        low[v] = Math.min(low[v], idx[w]);
      }
    }
    if (low[v] === idx[v]) {
      const members = [];
      let w;
      do {
        w = stack.pop();
        onStack[w] = 0;
        members.push(states[w]);
      } while (w !== v);
      comps.push(members);
    }
  };
  for (let i = 0; i < n; i++) if (idx[i] === -1) strong(i);

  // SCC 间边与闭包判定
  const compOf = new Map();
  comps.forEach((members, ci) => members.forEach((s) => compOf.set(s, ci)));
  const outgoing = comps.map(() => new Set());
  for (const s of states) {
    for (const { to, prob } of trans.get(s) ?? []) {
      if (prob.isZero()) continue;
      const a = compOf.get(s);
      const b = compOf.get(to);
      if (a !== b && b !== undefined) outgoing[a].add(b);
    }
  }
  const isClosed = comps.map((_, ci) => outgoing[ci].size === 0);
  return { comps, compOf, isClosed, outgoing };
}

// ---------- 精确高斯消元（部分选主元） ----------

// 在参数点上判断某条边是否严格为正
function positiveEdges(trans) {
  const edges = new Set();
  for (const [s, list] of trans) {
    for (const { to, prob } of list) {
      if (prob.sign() > 0) edges.add(s + '->' + to);
    }
  }
  return edges;
}

// matrix: n×(n+1) 增广矩阵，元素为 F；就地求解，返回 F[] 或 null（奇异）
// 每列在剩余行中选非零主元并交换，避免行序导致的假奇异。
export function gaussianSolve(matrix) {
  const n = matrix.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    while (pivot < n && matrix[pivot][col].isZero()) pivot++;
    if (pivot === n) return null; // 该列无主元，矩阵真正奇异
    if (pivot !== col) [matrix[pivot], matrix[col]] = [matrix[col], matrix[pivot]];
    const piv = matrix[col][col];
    for (let j = col; j <= n; j++) matrix[col][j] = matrix[col][j].div(piv);
    for (let i = 0; i < n; i++) {
      if (i === col) continue;
      const factor = matrix[i][col];
      if (factor.isZero()) continue;
      for (let j = col; j <= n; j++) {
        matrix[i][j] = matrix[i][j].sub(factor.mul(matrix[col][j]));
      }
    }
  }
  return matrix.map((row) => row[n]);
}

// ---------- 到达目标状态的吸收概率 ----------

// r(target)=1；不含 target 的闭 SCC 成员 r=0（无法离开且到不了 target）。
// 求解按 SCC 的逆拓扑逐块进行：每个分量的方程只引用自身或已解分量，
// 对角块 (I-Q_C) 对瞬态分量必然非奇异，精确分数高斯消元即可。
export function reachProbabilities(states, trans, target) {
  const { comps, isClosed, outgoing } = findSCCs(states, trans);
  const value = new Map();
  const solved = new Set();

  // Tarjan 输出为逆拓扑：被依赖的（闭）分量在前，直接顺序处理
  comps.forEach((members, ci) => {
    if (isClosed[ci] && !members.includes(target)) {
      for (const s of members) { value.set(s, F.zero()); solved.add(s); }
      return;
    }
    if (members.includes(target)) {
      value.set(target, F.one());
      solved.add(target);
    }
    const vars = members.filter((s) => s !== target);
    if (!vars.length) return;
    const pos = new Map(vars.map((s, i) => [s, i]));
    const n = vars.length;
    const A = Array.from({ length: n }, () => Array.from({ length: n + 1 }, () => F.zero()));
    for (const s of vars) {
      const i = pos.get(s);
      A[i][i] = F.one();
      for (const { to, prob } of trans.get(s)) {
        if (to === target) { A[i][n] = A[i][n].add(prob); continue; }
        if (solved.has(to)) {
          A[i][n] = A[i][n].add(prob.mul(value.get(to)));
        } else if (pos.has(to)) {
          A[i][pos.get(to)] = A[i][pos.get(to)].sub(prob);
        }
      }
    }
    const sol = gaussianSolve(A);
    if (sol === null) throw new Error('吸收概率方程组奇异（分量 ' + members.join(',') + '）');
    vars.forEach((s, i) => { value.set(s, sol[i]); solved.add(s); });
  });
  return value;
}

// ---------- 期望到达步数（无条件，含永不归还的发散情形） ----------

// τ(target)=0；不含 target 的闭 SCC 成员 τ=∞（标记 divergent）；
// 含 target 的闭 SCC 逐状态求解（仅经零概率边与 target 相连的状态发散）。
// 瞬态分量按 Tarjan 逆拓扑逐块解 τ(s)=1+Σ p(s,t)τ(t)。
export function expectedHittingTime(states, trans, target) {
  const { comps, isClosed } = findSCCs(states, trans);
  const values = new Map();
  const divergent = new Set();
  const solved = new Set();

  comps.forEach((members, ci) => {
    if (isClosed[ci] && !members.includes(target)) {
      for (const s of members) { divergent.add(s); values.set(s, null); solved.add(s); }
      return;
    }
    if (members.includes(target)) {
      values.set(target, F.zero());
      solved.add(target);
    }
    const vars = members.filter((s) => s !== target);
    if (!vars.length) return;
    const pos = new Map(vars.map((s, i) => [s, i]));
    const n = vars.length;
    const A = Array.from({ length: n }, () => Array.from({ length: n + 1 }, () => F.zero()));
    for (const s of vars) {
      const i = pos.get(s);
      A[i][i] = F.one();
      A[i][n] = F.one();
      for (const { to, prob } of trans.get(s)) {
        if (to === target) continue; // τ(target)=0
        if (solved.has(to)) {
          const v = values.get(to);
          if (v !== null) A[i][n] = A[i][n].add(prob.mul(v));
        } else if (pos.has(to)) {
          A[i][pos.get(to)] = A[i][pos.get(to)].sub(prob);
        }
      }
    }
    const sol = gaussianSolve(A);
    if (sol === null) {
      // 含 target 的闭 SCC 中：到不了 target 的成员方程无解（发散）。
      // 用正概率可达判定这些成员，其余成员剔除发散行后重解。
      const trapped = new Set();
      for (const s of vars) {
        const canReach = positiveReach(states, trans, new Set([target]));
        if (!canReach.has(s)) trapped.add(s);
      }
      for (const s of trapped) { divergent.add(s); values.set(s, null); solved.add(s); }
      const rest = vars.filter((s) => !trapped.has(s));
      if (rest.length) {
        const sol2 = solveTauBlock(rest, target, values, solved, trans);
        rest.forEach((s, i) => { values.set(s, sol2[i]); solved.add(s); });
      }
    } else {
      vars.forEach((s, i) => { values.set(s, sol[i]); solved.add(s); });
    }
  });

  // 瞬态若以正概率进入发散 SCC，其期望也为无穷
  const reach = positiveReach(states, trans, divergent);
  for (const s of states) {
    if (!divergent.has(s) && reach.has(s) && values.has(s)) {
      values.set(s, null);
      divergent.add(s);
    }
  }
  return { values, divergent };
}

function solveTauBlock(vars, target, values, solved, trans) {
  const pos = new Map(vars.map((s, i) => [s, i]));
  const n = vars.length;
  const A = Array.from({ length: n }, () => Array.from({ length: n + 1 }, () => F.zero()));
  for (const s of vars) {
    const i = pos.get(s);
    A[i][i] = F.one();
    A[i][n] = F.one();
    for (const { to, prob } of trans.get(s)) {
      if (to === target) continue;
      if (solved.has(to)) {
        const v = values.get(to);
        if (v !== null) A[i][n] = A[i][n].add(prob.mul(v));
      } else if (pos.has(to)) {
        A[i][pos.get(to)] = A[i][pos.get(to)].sub(prob);
      }
    }
  }
  const sol = gaussianSolve(A);
  if (sol === null) throw new Error('期望步数方程组奇异');
  return sol;
}

function positiveReach(states, trans, targets) {
  const edges = positiveEdges(trans);
  const seen = new Set();
  const queue = [...targets];
  for (const t of targets) seen.add(t);
  const reverse = new Map(states.map((s) => [s, []]));
  for (const [s, list] of trans) {
    for (const { to, prob } of list) {
      if (prob.sign() > 0) reverse.get(to)?.push(s);
    }
  }
  while (queue.length) {
    const u = queue.shift();
    for (const v of reverse.get(u) ?? []) {
      if (!seen.has(v)) { seen.add(v); queue.push(v); }
    }
  }
  return seen;
}

// ---------- 限期动态规划 ----------

// H 步内（含第 1..H 步）到达 target 的累计概率，以及每步分布。
// 命中 target 后质量留在 target；其他吸收态（如 lost）各自停留。
export function finiteHorizon(states, trans, start, target, H) {
  let dist = new Map(states.map((s) => [s, F.zero()]));
  dist.set(start, F.one());
  const hitAt = []; // hitAt[h-1] = 第 h 步首次到达 target 的概率
  let cumulative = F.zero();
  const cumulativeCurve = [];
  for (let h = 1; h <= H; h++) {
    const next = new Map(states.map((s) => [s, F.zero()]));
    for (const s of states) {
      const mass = dist.get(s);
      if (mass.isZero()) continue;
      const outs = trans.get(s);
      if (!outs.length) {
        next.set(s, (next.get(s) ?? F.zero()).add(mass)); // 吸收态停留
        continue;
      }
      for (const { to, prob } of outs) {
        next.set(to, next.get(to).add(mass.mul(prob)));
      }
    }
    dist = next;
    const hit = dist.get(target).sub(cumulative);
    hitAt.push(hit);
    cumulative = dist.get(target);
    cumulativeCurve.push(cumulative);
  }
  return { hitAt, cumulativeCurve, finalDist: dist };
}

// 限期内“仅限最终按时归还物品”的条件平均归还步数
export function conditionalHitTime(hitAt) {
  let totalMass = F.zero();
  let weighted = F.zero();
  hitAt.forEach((p, i) => {
    totalMass = totalMass.add(p);
    weighted = weighted.add(p.mul(F.from(i + 1, 1)));
  });
  if (totalMass.isZero()) return { defined: false, value: null, scope: totalMass };
  return { defined: true, value: weighted.div(totalMass), scope: totalMass };
}

// ---------- 结构分析：循环与零概率孤立循环 ----------

// 返回 { closedSccs, zeroEntrySccs, witnessSccs }
// witnessSccs: 从 start 可经严格正概率边到达的非归还闭 SCC
// zeroEntrySccs: 只能经零概率边到达的非归还闭 SCC（孤立循环）
export function analyzeLoops(states, trans, start, target) {
  const { comps, isClosed, compOf } = findSCCs(states, trans);
  const edges = positiveEdges(trans);
  const nonReturnClosed = comps
    .map((members, ci) => ({ members, ci }))
    .filter(({ members, ci }) => isClosed[ci] && !members.includes(target));

  // 仅沿正概率边的可达集
  const reachable = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const s = queue.shift();
    for (const { to, prob } of trans.get(s) ?? []) {
      if (prob.sign() > 0 && edges.has(s + '->' + to) && !reachable.has(to)) {
        reachable.add(to);
        queue.push(to);
      }
    }
  }

  const witnessSccs = [];
  const zeroEntrySccs = [];
  for (const { members } of nonReturnClosed) {
    const anyReachable = members.some((s) => reachable.has(s));
    const cyclic = members.length > 1 ||
      (trans.get(members[0]) ?? []).some((e) => e.to === members[0] && e.prob.sign() > 0);
    if (!cyclic) continue; // 非归还吸收单点（如 lost）不算“循环”
    if (anyReachable) witnessSccs.push(members);
    else zeroEntrySccs.push(members);
  }
  return { witnessSccs, zeroEntrySccs, compOf };
}
