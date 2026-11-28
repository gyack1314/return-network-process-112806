import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'src', 'cli.mjs');
const flow = join(root, 'inputs', 'return.flow');
const plans = join(root, 'inputs', 'plans.json');

test('compile 子命令输出中文编译报告', async () => {
  const { stdout } = await run(process.execPath, [cli, 'compile', flow]);
  assert.match(stdout, /可行域检查：存在可行取值/);
  assert.match(stdout, /概率归一检查：全部 5 个可行顶点通过/);
});

test('verify 子命令区分反例与限期达标', async () => {
  const { stdout } = await run(process.execPath,
    [cli, 'verify', flow, '--horizon', '7', '--min-eventual', '9/10', '--min-within', '3/4']);
  assert.match(stdout, /已证明的反例/);
  assert.match(stdout, /限期门槛 3\/4：【达标】/);
  assert.match(stdout, /条件平均归还时间（仅最终归还/);
});

test('compare 子命令给出措施选择与预算', async () => {
  const { stdout } = await run(process.execPath, [cli, 'compare', flow, plans]);
  assert.match(stdout, /选用 staff/);
  assert.match(stdout, /预算剩余 0/);
});

test('recheck 子命令区分反例点与零概率孤立规则', async () => {
  const { stdout } = await run(process.execPath, [cli, 'recheck', flow, plans]);
  assert.match(stdout, /counterexample-at-point|反例/);
  assert.match(stdout, /isolated-rule|孤立/);
});

test('--json 输出可解析且分数为字符串', async () => {
  const { stdout } = await run(process.execPath, [cli, 'verify', flow, '--horizon', '7', '--json']);
  const j = JSON.parse(stdout);
  assert.equal(typeof j.measures[0].eventualReturn.min, 'string');
  assert.equal(j.measures[0].eventualReturn.min, '3/4');
});

test('编译错误以退出码 1 上报并附行号', async () => {
  const bad = join(root, 'examples', '..', 'test', 'fixtures', 'bad.flow');
  await assert.rejects(run(process.execPath, [cli, 'compile', bad]), /第 2 行/);
});

test('缺少文件参数返回非零退出码', async () => {
  await assert.rejects(run(process.execPath, [cli, 'compare', flow]));
});
