# Deterministic Nonogram Solver

[![Competition](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/amber-marten-53/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/amber-marten-53/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

为 [make.fun 数织比赛](https://make.fun/bounty/nonogram-solver-01-run-20261202)编写的原创 JavaScript 实现，使用 Node 22 原生运行根目录 `main.ts`。无需安装依赖，无网络请求，无预存棋盘或答案。

## 算法

1. **精确行动态规划。** 状态 `(j, p)` 表示已放置前 `j` 个连续块及其分隔空格、下一位置为 `p`。前向与后向 DP 枚举可行状态转移，不枚举整条线的全部排列；末端增加一个空白哨兵，统一处理恰好延伸到边界的连续块。每条长度为 `n`、有 `k` 个块的线使用 `O(n(k+1))` 时间与空间。
2. **支持集合与交叉传播。** 所有可行块转移通过整数差分标记可填区域，空白转移标记可空区域。只在一种取值受支持时确定格子，并将垂直方向的线加入待处理队列。浮点计数用于估计分支难度，确定格子依赖可达性和整数支持集合，不依赖浮点相减判断零。
3. **试探、共同推论与回溯。** 按每个未知格子的行列约束熵、相邻已知格子数及固定坐标次序挑选候选。分别试填与试空并传播：矛盾排除该取值；两边相同的推论可直接确定。没有直接推论时，以两边传播量选择分支，使用完整状态副本回溯。
4. **大题的概率分支与精确收尾。** 至少 3,000 格的棋盘使用行列因子间的 sum-product 消息估计每格取值概率，以最确定的格子及其较可能取值优先分支。加权前后向 DP 计算消息，扣除该格自身的输入消息，使用 0.5 阻尼；根节点最多 30 轮，此后每层只更新一轮，并沿分支保存热启动消息。概率只决定搜索次序，不充当确定格子的证明。每次赋值仍经精确行支持传播，矛盾时尝试另一值；未知格不超过 256 时切回原有双向试探，避免对小残余反复更新整盘消息。较小棋盘保持原版路线。
5. **缓存与确定性预算。** 每条线以完整三态格子串为键缓存至多 1,024 个结果，容量达到上限后整体清空。全套有 360,000,000 工作单位，每题最多 120,000,000；剩余预算按剩余题数均分，提前解出的题归还余额。DP、消息更新、缓存读取和棋盘扫描计入预算，允许最后一个有界操作的小幅超出。大题的概率分支另设 1,024 层上限以限制状态副本内存。程序不读时钟，不使用随机数，固定输入顺序和所有平分规则。达到预算或深度限制时输出最佳已传播状态，未知格子写为空格，因此仍满足输出格式，但可能得零分。

## 输入输出与运行

Node **22.18+**；沙箱命令为：

```sh
node /bot/main.ts
```

读取 `/input/<id>/puzzle.txt`，按编号排序处理全部题目，并创建 `/output/<id>/solution.txt`。首行是 `width height`，接着是 `height` 行行线索、`width` 行列线索；空线索写 `0`。输出每行恰好 `width` 个 `#` 或 `.`，共 `height` 行，以换行结束。

本地可显式指定目录；也支持 kit starter 的 `MAKEFUN_INPUT_DIR`、`MAKEFUN_OUTPUT_DIR` 目录变量，它们只选择数据位置：

```sh
KIT=/absolute/path/to/nonogram-solver-01-run-20261202-kit
node main.ts "$KIT/practice/input" /tmp/nonogram-out
node test.mjs --unit
node test.mjs "$KIT" /tmp/nonogram-verified
node "$KIT/cli/makefun.mjs" grade-local --kit "$KIT" --bot . --driver docker
node "$KIT/cli/makefun.mjs" check --kit "$KIT" --repo . --commit "$(git rev-parse HEAD)"
```

`test.mjs --unit` 对长度 1–6 的全部 19,284 个“线索、部分填充”组合与直接枚举比较，同时逐例核对不等权消息及移除自身输入后的概率。另检查缓存交错调用、非连续步长、300 个确定性生成的小棋盘、大尺寸概率分支与精确收尾、零预算确定性，以及长度 70 和极端输入权重的数值边界。练习模式调用 kit 的原版 checker，记录逐题结果、用时和进程峰值 RSS；计时只存在于本地测试程序中。

## 本地成绩与局限

当前实现解出预置练习集的 **10/10**（i001–i010），原先解出的六题无回退。官方 kit 本地 Docker 双跑的练习分为 **1,000,000/1,000,000**，两次约 **11.7 / 11.5 秒**，均低于 60 秒上限，输出逐字节复现。改进前原版为 600,000；同集 house baseline 为 200,000。当前算法在原版 300M 总预算、80M 单题上限下已达到 800,000；最后使用 360M/120M 上限，整套实耗约 324M。此前另两组固定种子自测的 6/10、5/10 属于改进前结果，未冒充本版本结果。练习集验证不能推断隐藏集的官方成绩、排名或奖励。

所有求解和测试源码均在本次会话中直接编写；未复制 baseline 或第三方求解器源码。采用 MIT 许可，保留官方 init 生成的 anchor 根提交与 LICENSE 提交。
