# 周转归还模型的长期判定与回收方案

所有状态、概率与预算均为合成。概率可写有理数，参数在单次过程里固定。reach 为到达状态的去向，在 time 给定的步数内判定限期。每个措施最多选择一次，cost 是整数预算。

资料目录 inputs 包含 return.flow、plans.json。资料入口只检查文件和 JSON 外层格式。

## 本地运行

使用 Node.js 22 和 npm 安装锁定环境、检查资料并运行测试。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
npm test
```

可向检查入口传入另一个资料目录。输出包含相对文件名及字节数，错误会附上文件名。
