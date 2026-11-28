# 周转归还过程的声明语言与方案核验

为运营方比较“在不同展点设置周转物回收柜后，物品能否顺利回到仓库”而构建。
全部概率、期望与区间都用 **BigInt 精确分数** 计算，不使用浮点近似；
有限轮模拟的高回收率不会被当作长期归还保证。

## 要解决的问题

- 同一来源的参数同时制约多个转移分支：一次核验中参数绑定到同一个值，
  各分支不能分别取对自己最有利的取值（`constraint` 与参数盒子共同确定可行域）。
- 模型允许存在已知不会终止的区域，也允许只有零概率才会进入的孤立循环；
  二者在结论中严格区分。
- 从指定起点不能保证归还时，结论必须区分三态：
  - **guarantee（已保证）**：每个可行参数点都满足门槛；
  - **counterexample（已证明的反例）**：存在可行点不满足，并给出参数点与循环陷阱；
  - **unknown（算不清）**：精确枚举超限时明确上报，只保留可证明的保守区间，绝不伪装成达标。
- 平均归还时间若只对“最终归还的物品”有定义，数字旁强制附带适用范围。
- 每场活动只能选一种措施；审批同时比较可保证最低归还率、限期内可拿回数量与预算；
  预算内无法分出高下时给出补测建议，未决项不得标记为达标。

## 目录

```
src/
  fraction.mjs   精确有理数（BigInt 分子/分母）
  affine.mjs     参数的仿射表达式、解析与盒子上下界
  parser.mjs     .flow 声明语言解析（带行号报错）
  polytope.mjs   可行域：盒子 × 半空间约束，顶点枚举与观测收紧
  validate.mjs   编译校验、条件移动划分、参数点实例化为马尔可夫链
  engine.mjs     Tarjan SCC（仅正概率边）、精确高斯消元、吸收概率、
                 期望步数、限期 DP、循环结构识别
  verify.mjs     跨可行顶点聚合 + 三态结论 + unknown 保守区间
  measures.mjs   措施补丁（参数收紧 / 分支改写 / 边移除）
  compare.mjs    审批比较、排名、预算与补测建议
  recheck.mjs    试行后复核：观测收紧、影响三分类、情景核验
  report.mjs     中文报告渲染
  cli.mjs        命令行入口
examples/        多站点条件移动、高维 unknown 两个示例模型
test/            53 个测试（单元 + 端到端 + CLI）
```

## 声明语言（.flow）

每行一条声明，`#` 开头为注释，概率可写 `1/4`、`0.125`、`2` 等有理数。

```
parameter NAME in [lo, hi]              # 参数及声明上下界
constraint EXPR <= EXPR                 # 联合约束（支持 <=、>=、=）
attribute NAME in [v1, v2, ...]         # 物品属性（用于条件移动）
state NAME -> to1:w1, to2:w2            # 条件移动：同一状态写多个带 if 的分块
state NAME -> to1:w1, to2:w2 if attr=v
terminal NAME                           # 吸收态（仓库 recovered / 损失 lost 等）
start NAME [where attr=v, ...]          # 指定起点与物品画像
measure success|time from A to B        # 度量声明
```

权重与约束右端是参数的仿射表达式，支持 `1-p`、`1/2*p`、`q/2`、`p+q`、`-q+1`。
同一参数出现在多个去向时，它们在一次核验中共享同一个取值。

## 方案文件（plans.json）

- `limits`：`budget`（整数预算）、`horizon`（限期步数）、`minEventual`（长期门槛）、
  `minWithin`（限期门槛）、`quantity`（投放量，用于把比例换算成可拿回件数）。
- `actions`：每场活动最多选一种。
  - `replace`：把参数收紧到子区间（措施只能收紧，越界即无效）；
  - `change`：改写某状态的去向权重，可用 `guard` 只作用于一个条件块，
    权重写 `null` 表示移除该去向。
- `observations`：试行收到的独立参数界，与当前可行域求交后重新核验。
- `tests`：情景核验。普通 `set` 必须落在可行域内（用于固化反例）；
  `asIndependentRule` 的点允许在可行域外，单独验证零概率孤立循环，不并入模型承诺。

## 本地运行

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test

node src/cli.mjs compile  inputs/return.flow
node src/cli.mjs verify   inputs/return.flow --horizon 7 --min-eventual 9/10 --min-within 3/4
node src/cli.mjs compare  inputs/return.flow inputs/plans.json
node src/cli.mjs recheck  inputs/return.flow inputs/plans.json
```

任一命令加 `--json` 输出机器可读结果（分数为字符串，BigInt/Map 已序列化）。
运营人员可把其他 `.flow` 与 `plans.json` 的路径作为参数传入，反复编译核验。

### 核验结果怎么读

- **最终归还率可行区间**：跨全部可行参数顶点的最坏值与最好值。
- **长期承诺**：guarantee / counterexample / unknown；反例附参数点与正概率可进入的循环。
- **无条件平均归还时间**：适用全部物品（含永不归还者），存在陷阱时标注“发散”。
- **条件平均归还时间**：只对最终归还（或限期内按时归还）的物品有定义，始终标注适用范围。
- **限期累计归还率**：H 步 DP 的可证明区间；给了 `quantity` 时换算成实际能拿回的件数。
- **结构性提示**：只能经零概率边进入的孤立循环单独列出，不计入反例。

### 审批与试行复核

`compare` 按“可保证最低归还率 → 限期下界 → 成本”排名，输出 selected / undecided-tie /
threshold-not-met / no-feasible-candidate。未决时 `followUpTests` 指出需要补测哪类
参数或循环内去向——只有这类新数据可能移动最坏顶点、改变排名。

`recheck` 拿试行后的观测与“当时的承诺”核对，把变化归入三类：
`parameter-range`（仅适用参数范围）、`site-conclusion`（某站点结论变化）、
`measure-choice`（措施排名/审批状态变化），并对每个 test 给出反例点或孤立规则结论。

## 方法边界

精确顶点枚举在参数维度或约束切分超过上限（`MAX_EXACT_PARAMS=10`、20 万格点）时
主动放弃并返回 unknown，此时限期数字改用声明盒子上的保守区间传播并显式标注，
而不是给出无法兑现的长期承诺。
