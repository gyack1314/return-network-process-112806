#!/usr/bin/env node
// 方案核验入口。
//
// 用法：
//   node src/cli.mjs compile  <flow 文件> [--json]
//   node src/cli.mjs verify   <flow 文件> [--horizon N] [--min-eventual a/b] [--min-within a/b] [--json]
//   node src/cli.mjs compare  <flow 文件> <plans.json> [--json]
//   node src/cli.mjs recheck  <flow 文件> <plans.json> [--previous result.json] [--json]
//
// 所有文件路径均由参数传入，不依赖当前工作目录；进程以退出码区分
// 0=正常（含“已证明反例/未决”这类业务结论），1=用法或编译错误。

import { readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { parseFlow } from './parser.mjs';
import { compileModel, validateProbabilities } from './validate.mjs';
import { verify } from './verify.mjs';
import { evaluateCandidates } from './compare.mjs';
import { recheck } from './recheck.mjs';
import { parseFraction, F } from './fraction.mjs';
import { renderCompile, renderVerify, renderCompare, renderRecheck } from './report.mjs';

function parseArgs(argv) {
  const positional = [];
  const flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags.set(key, 'true');
      else { flags.set(key, next); i++; }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function loadFlow(path) {
  const text = await readFile(resolve(path), 'utf8');
  let model;
  try {
    model = parseFlow(text);
  } catch (error) {
    throw new Error(`${basename(path)} 解析失败：${error.message}`);
  }
  const compiled = compileModel(model);
  return { model, compiled, source: basename(path) };
}

function serializeReport(value) {
  return JSON.stringify(value, (key, v) => {
    if (typeof v === 'bigint') return v.toString();
    if (v instanceof Map) return Object.fromEntries(v);
    if (v instanceof F) return v.toString();
    return v;
  }, 2);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [command, flowPath, planPath] = positional;
  const asJson = flags.has('json');

  if (!command || flags.has('help')) {
    printUsage();
    process.exit(command ? 0 : 1);
  }

  const { model, compiled } = await loadFlow(flowPath);
  if (compiled.errors.length) {
    console.error('编译失败：\n - ' + compiled.errors.join('\n - '));
    process.exit(1);
  }
  const probCheck = validateProbabilities(compiled);

  if (command === 'compile') {
    if (asJson) {
      console.log(serializeReport({
        ok: probCheck.ok || probCheck.reason === 'too-many-vertices',
        reason: probCheck.reason,
        states: model.stateOrder,
        terminals: [...model.terminals],
        parameters: Object.fromEntries([...model.params].map(([n, r]) => [n, [r.lo.toString(), r.hi.toString()]])),
        verticesChecked: probCheck.vertices?.length ?? null,
      }));
    } else {
      console.log(renderCompile(compiled, probCheck));
    }
    if (!probCheck.ok && probCheck.reason !== 'too-many-vertices') process.exit(1);
    return;
  }

  if (command === 'verify') {
    const options = {
      horizon: flags.has('horizon') ? Number(flags.get('horizon')) : null,
      minEventual: flags.has('min-eventual') ? parseFraction(flags.get('min-eventual')) : null,
      minWithin: flags.has('min-within') ? parseFraction(flags.get('min-within')) : null,
    };
    const report = verify(compiled, options);
    if (asJson) console.log(serializeReport(report));
    else console.log(renderVerify(report));
    return;
  }

  if (command === 'compare' || command === 'recheck') {
    if (!planPath) {
      console.error(`用法：node src/cli.mjs ${command} <flow 文件> <plans.json>`);
      process.exit(1);
    }
    const plan = JSON.parse(await readFile(resolve(planPath), 'utf8'));
    if (command === 'compare') {
      const outcome = evaluateCandidates(model, plan);
      if (asJson) console.log(serializeReport(outcome));
      else console.log(renderCompare(outcome));
      return;
    }
    let previous = null;
    if (flags.has('previous')) {
      previous = JSON.parse(await readFile(resolve(flags.get('previous')), 'utf8'));
    }
    const report = recheck(model, plan, previous);
    if (asJson) {
      console.log(serializeReport(report));
      if (flags.has('save')) await writeFile(resolve(flags.get('save')), serializeReport(report));
    } else {
      console.log(renderRecheck(report));
    }
    return;
  }

  console.error('未知子命令 ' + command);
  printUsage();
  process.exit(1);
}

function printUsage() {
  console.error(`周转归还过程声明语言与方案核验入口

用法：
  node src/cli.mjs compile  <flow 文件> [--json]
  node src/cli.mjs verify   <flow 文件> [--horizon N] [--min-eventual a/b] [--min-within a/b] [--json]
  node src/cli.mjs compare  <flow 文件> <plans.json> [--json]
  node src/cli.mjs recheck  <flow 文件> <plans.json> [--previous result.json] [--json] [--save out.json]`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
