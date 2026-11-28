// 把核验结果渲染成运营人员可读的中文报告（JSON 之外的默认输出）。
// 所有平均时间数字都强制附带适用范围；算不清与反例使用醒目标记。

import { F, parseFraction } from './fraction.mjs';

const VERDICT_TEXT = {
  guarantee: '【已保证】',
  counterexample: '【已证明的反例】',
  unknown: '【长期算不清】',
};

export function renderCompile(compiled, probCheck) {
  const lines = [];
  lines.push('== 编译结果 ==');
  if (compiled.errors.length) {
    lines.push('编译失败：');
    for (const e of compiled.errors) lines.push('  - ' + e);
    return lines.join('\n');
  }
  lines.push(`状态 ${compiled.model.stateOrder.length} 个（终态 ${[...compiled.model.terminals].join('、') || '无'}）`);
  lines.push('参数：');
  for (const [name, r] of compiled.model.params) {
    lines.push(`  - ${name} ∈ [${r.lo}, ${r.hi}]（≈${r.lo.toPercent(3)} ~ ${r.hi.toPercent(3)}）`);
  }
  if (compiled.model.constraints.length) {
    lines.push('联合约束（同一来源参数在一次核验中取同一个值）：');
    for (const c of compiled.model.constraints) {
      lines.push(`  - ${c.expr} ${c.op} 0`);
    }
  }
  if (compiled.poly) {
    lines.push('可行域检查：' + (compiled.poly.feasible() ? '存在可行取值' : '不可行'));
  }
  if (probCheck) {
    if (probCheck.reason === 'too-many-vertices') {
      lines.push('概率归一检查：顶点枚举超限，跳过逐点检查');
    } else if (!probCheck.ok) {
      lines.push('概率检查发现问题：');
      for (const c of probCheck.checks) {
        lines.push(`  - 状态 ${c.state} 在 ${JSON.stringify(point(c.point))}：` +
          (c.problem === 'not-normalized' ? '去向权重和=' + c.sum : '权重越界=' + c.value));
      }
    } else {
      lines.push(`概率归一检查：全部 ${probCheck.vertices.length} 个可行顶点通过`);
    }
  }
  if (compiled.warnings.length) lines.push('警告：', ...compiled.warnings.map((w) => '  - ' + w));
  return lines.join('\n');
}

function point(p) { return Object.fromEntries([...p].map(([k, v]) => [k, v.toString()])); }

export function renderVerify(report) {
  const lines = [];
  lines.push('== 核验报告 ==');
  if (report.reason === 'invalid-probability') {
    lines.push('模型概率不合法，无法核验：');
    for (const e of report.probabilityErrors) {
      lines.push(`  - ${e.state}（${JSON.stringify(e.at)}）：${e.detail}`);
    }
    return lines.join('\n');
  }
  if (!report.exact) {
    lines.push('注意：' + report.note);
  }
  lines.push(`已核验可行参数顶点：${report.verticesChecked} 个`);

  for (const m of report.measures) {
    lines.push('');
    lines.push(`-- 度量：${m.measure.from} → ${m.measure.to}（${m.measure.kind === 'time' ? '时间' : '归还成功'}）--`);
    const er = m.eventualReturn;
    const lr = er.longRun;
    lines.push(`最终归还率可行区间：${frac(er.min)} ~ ${frac(er.max)}` +
      `（≈ ${er.min.toPercent()} ~ ${er.max.toPercent()}）`);
    lines.push(`长期承诺：${VERDICT_TEXT[lr.verdict] ?? lr.verdict}` +
      (lr.threshold ? `（门槛 ${frac(lr.threshold)}${lr.worstCase ? '，最坏值 ' + frac(lr.worstCase) : '，最坏值无法确定'}）` : ''));
    if (lr.note) lines.push('  ' + lr.note);
    if (lr.witness) {
      lines.push('  反例参数点：' + JSON.stringify(lr.witness.params));
      if (lr.witness.loops.length) {
        for (const loop of lr.witness.loops) {
          lines.push('  正概率可进入的循环：' + loop.join(' → ') + ' → …（物品可能滞留于此，无法保证归还）');
        }
      }
    }
    const ut = er.unconditionalTime;
    if (ut.diverges) {
      lines.push(`无条件平均归还时间（${ut.scope}）：发散（存在永不归还的物品，期望为无穷）`);
    } else if (ut.finiteRange) {
      lines.push(`无条件平均归还时间（${ut.scope}）：${frac(ut.finiteRange.min)} ~ ${frac(ut.finiteRange.max)} 步`);
    }
    if (er.conditionalTime) {
      lines.push(`条件平均归还时间（${er.conditionalTime.scope}）：` +
        `${frac(er.conditionalTime.min)} ~ ${frac(er.conditionalTime.max)} 步`);
    }
    if (m.withinHorizon) {
      const wh = m.withinHorizon;
      lines.push('');
      lines.push(`限期 ${wh.H} 步内累计归还率：${frac(wh.minReturned)} ~ ${frac(wh.maxReturned)}` +
        `（≈ ${wh.minReturned.toPercent()} ~ ${wh.maxReturned.toPercent()}）`);
      if (wh.threshold) {
        lines.push(`限期门槛 ${frac(wh.threshold)}：` +
          (wh.meetsThreshold ? '【达标】' : '【未达标】'));
      }
      if (wh.quantity) {
        lines.push(`投放 ${wh.quantity.deployed} 件时，限期内实际能拿回：` +
          `${wh.quantity.min} ~ ${wh.quantity.max} 件（${wh.quantity.note}）`);
      }
      if (wh.conditionalTime) {
        lines.push(`限期条件平均归还时间（${wh.conditionalTime.scope}）：` +
          `${frac(wh.conditionalTime.min)} ~ ${frac(wh.conditionalTime.max)} 步`);
      }
    }
  }

  if (report.structuralNotes.length) {
    lines.push('');
    lines.push('结构性提示（不计入反例）：');
    for (const n of report.structuralNotes) {
      lines.push(`  - 参数点 ${JSON.stringify(n.at)} 下，循环 [${n.members.join(' → ')} → …] ` +
        '只能经零概率边进入（孤立循环），不影响归还保证');
    }
  }
  return lines.join('\n');
}

export function renderCompare(outcome) {
  const lines = [];
  lines.push('== 方案审批比较 ==');
  const L = outcome.limits;
  lines.push(`预算 ${L.budget ?? '不限'}；限期 ${L.horizon ?? '不限'} 步；` +
    `最终归还门槛 ${L.minEventual ?? '不限'}；限期门槛 ${L.minWithin ?? '不限'}`);
  lines.push('');
  for (const cand of outcome.candidates) {
    lines.push(`-- 候选 ${cand.id}（成本 ${cand.cost}）--`);
    if (!cand.appraisal.valid) {
      lines.push('  编译/概率校验无效：' + cand.appraisal.error);
      continue;
    }
    const a = cand.appraisal;
    if (!a.exact) {
      lines.push('  ' + VERDICT_TEXT.unknown + a.reason);
    }
    lines.push(`  长期承诺：${VERDICT_TEXT[a.longRunVerdict] ?? a.longRunVerdict} ` +
      `可保证最低归还率 ${a.guaranteedMinReturn}（≈ ${parse(a.guaranteedMinReturn).toPercent()}）`);
    if (a.longRunWitness) {
      lines.push('    反例点：' + JSON.stringify(a.longRunWitness.params));
      for (const loop of a.longRunWitness.loops ?? []) {
        lines.push('    循环：' + loop.join(' → '));
      }
    }
    if (a.withinHorizon) {
      lines.push(`  限期 ${a.withinHorizon.H} 步可拿回比例下界：${a.withinHorizon.minReturnedRate}` +
        `（门槛 ${a.withinHorizon.threshold ?? '不限'}：${a.withinHorizon.meetsThreshold === null
          ? '未设门槛' : a.withinHorizon.meetsThreshold ? '达标' : '未达标'}）`);
      if (a.withinHorizon.quantity) {
        lines.push(`  投放 ${a.withinHorizon.quantity.deployed} 件可拿回 ${a.withinHorizon.quantity.min} ~ ` +
          `${a.withinHorizon.quantity.max} 件`);
      }
    }
    if (a.unconditionalTime?.diverges) {
      lines.push(`  无条件平均归还时间（${a.unconditionalTime.scope}）：发散`);
    } else if (a.unconditionalTime?.finiteRange) {
      lines.push(`  无条件平均归还时间（${a.unconditionalTime.scope}）：` +
        `${a.unconditionalTime.finiteRange.min} ~ ${a.unconditionalTime.finiteRange.max} 步`);
    }
    if (a.conditionalTime) {
      lines.push(`  条件平均归还时间（${a.conditionalTime.scope}）：${a.conditionalTime.min} ~ ${a.conditionalTime.max} 步`);
    }
    for (const change of cand.changes) lines.push('  措施内容：' + change);
  }

  lines.push('');
  lines.push('排名（按可保证最低归还率、限期下界、成本）：' + outcome.ranking.join(' > '));
  if (outcome.rejected?.length) {
    for (const r of outcome.rejected) {
      lines.push(`无效措施剔除：${r.id}（${r.reason}）`);
    }
  }
  if (outcome.overBudget.length) {
    for (const o of outcome.overBudget) {
      lines.push(`超预算剔除：${o.id}（成本 ${o.cost} > 预算 ${o.budget}）`);
    }
  }
  const d = outcome.decision;
  lines.push('');
  if (d.status === 'selected') {
    lines.push(`审批结论：选用 ${d.selected}，预算剩余 ${d.budgetLeft ?? '不限'}。${d.reason}`);
  } else {
    lines.push('审批结论：【未决，不得视为达标】' + d.reason);
    if (d.bestCandidate) lines.push('当前最强候选：' + d.bestCandidate);
    if (d.tiedCandidates) lines.push('并列候选：' + d.tiedCandidates.join('、'));
    if (d.followUpTests?.length) {
      lines.push('建议补测的去向（只有这类新数据可能改变决定）：');
      for (const t of d.followUpTests) {
        lines.push(`  - ${t.target}：观测 ${t.observe.join('；')}。${t.rationale}`);
      }
    }
  }
  return lines.join('\n');
}

export function renderRecheck(report) {
  const lines = [];
  lines.push('== 试行后复核 ==');
  for (const obs of report.observations) {
    lines.push(`观测 ${obs.id}（来源 ${obs.source ?? '未注明'}，${obs.kind}）：`);
    lines.push('  收紧前 ' + JSON.stringify(obs.rangeBefore));
    lines.push('  收紧后 ' + JSON.stringify(obs.rangeAfter));
  }
  lines.push('');
  lines.push('影响分类：');
  for (const c of report.changes) {
    const label = { 'parameter-range': '适用参数范围', 'site-conclusion': '站点结论', 'measure-choice': '措施选择' }[c.type];
    lines.push('  - [' + label + '] ' + JSON.stringify(c.detail ?? c).slice(0, 300));
  }
  lines.push('');
  lines.push('情景核验：');
  for (const t of report.tests) {
    lines.push(`  - ${t.id}（${JSON.stringify(t.set)}）：${t.status}`);
    if (t.reachAtPoint) lines.push(`      该点归还率 ${t.reachAtPoint}`);
    if (t.witnessLoops?.length) lines.push('      循环：' + t.witnessLoops.map((l) => l.join('→')).join('；'));
    if (t.zeroEntryLoops?.length) lines.push('      零概率孤立循环：' + t.zeroEntryLoops.map((l) => l.join('→')).join('；'));
    if (t.note) lines.push('      说明：' + t.note);
  }
  lines.push('');
  lines.push(renderCompare(report.after.compare));
  return lines.join('\n');
}

function frac(f) { return f instanceof F ? f.toString() : String(f); }
function parse(s) { return parseFraction(s); }
