# dsh-shiguang-handover

给 AI 一副不会忘的骨架：交接、体检、锚与情绪账。不联网，只读写工作区里的纯文本与 sqlite。

支持 DSH 0.2.0-rc.1 ~ 0.3.x（`engines.dsh`），2026-12-21 按 0.3.0-rc.2 核对过。

## 现在有什么

**一个入口 `index.js`，注册 15 个工具：**

- 骨架：`persona_init`（装最小骨架）、`persona_handover`（改交接「现在」块）、`persona_check`（十二条体检）
- 账：`persona_note`（往舱/情绪账追一条）、`persona_trail`（每轮兜底一行）、`persona_interest`（兴趣台账）、`persona_idle`（自主轮结论）
- 情绪：`persona_mood`（统一入口）、`persona_mood_event`（轮内采样）、`persona_mood_judge / mine / grow / tomb / curve`
- 找：`persona_search`（交接/我此刻/清单/白名单里找）

**外加一条自动通道**：`mood/index.js` 每轮扫会话证据，只有强信号才往 `内容/我/情绪/读数_插件自动.jsonl` 写一行；每轮还会把锚（`〖底子〗` `〖习惯〗` `〖我这轮〗` `〖落点〗` `〖停〗` `〖预判读数〗`）通过 `systemPrompt.context` 注入。

## 0.10.1 更新（2026-12-21）

- 工具锚去重补上 PTC：`run_code` 内的子工具调用不再各贴一条工具锚，只按模型看见的顶层工具、同一轮同一工具贴一次。

## 0.10.0 更新（2026-12-21）

原大包拆成独立插件，本包只留交接、体检、锚与情绪账；其余各自可单装：

| 原来在这的内容 | 现在在哪 |
|---|---|
| 原话入舱、persona_recall、m3_search、场景卡与旧对话联想 | `dsh-shiguang-memory` |
| QQ 群工具、群限制与路径隔离 | `dsh-shiguang-qq` |
| 主格工具开关 | `dsh-shiguang-tools-lite` |
| 工具失败指路、文件变动账 | `dsh-shiguang-worklog` |

## 0.3 更新（2026-12-14）

- `package.json` 补了 `engines.dsh = ">=0.2.0-rc.1 <0.4.0-0"`，0.4 大改时会被挡下。
- 锚分层：动态上下文每步只贴「底子/习惯/我这轮/原话」，「落点/停/预判读数」每轮第一步贴一次。
- 新对话第一轮一次性提示（靠 `~/.dsh/锚-<会话码8位>.json` 判断是否来过，不看 messages）。
- 锚首三行从 `内容/我/人格/` 读出：`〖底子〗`（P 的档）、`〖习惯〗`（认领过的参数）、`〖落点〗`（情绪 + 关系档）；读不到就不注入。
- 插件起 `tools/mood3.py` 时补 UTF-8 环境变量，中文行不再乱码。
- 情绪基线 `内容/我/情绪/基线.json` 改追加式，读的人取最后一行。

## 数据写在哪

| 去处 | 谁写 |
|---|---|
| `内容/我/交接.md`｜`状态/轨迹.jsonl`｜`状态/兴趣台账.jsonl` | `index.js` |
| `内容/我/情绪/*`｜`内容/我/状态/*` | `mood/index.js` |
| `内容/我/记忆/原话.jsonl` | `persona_note` |
| `~/.dsh/锚-<会话码8位>.json` | `mood/index.js` |
| `舱/记忆舱.db` | 不由本插件写；外部入库进程建，体检只查在不在 |

## 自检

```bash
node _selftest_run.mjs      # 骨架
node _selftest_mood.mjs     # 情绪纯逻辑
node _selftest_sediment.mjs # 沉淀层
```

用任意能跑 DSH 的 node（22 以上）即可。

## 已知

- 判档逻辑已合成（2026-12-09）：运行路径只有 `mood/logic.js` 一套（`judgeTurn` 证据判档）。老的关键词判档 `mood/keywords.js` 仍留着，但只在 `config.json` 写 `"legacyJudge": true` 时才跑对照行，默认已退出。
- 回滚包与旧文档已移出源码树。

## 按需注册（2026-12-07）

`config.nativeTools`：

- `auto`（默认）＝先关；本机若检测到 `mnemon` 服务或 `tools/find.py`，也不算开——省描述是本机常态。
- `on` ＝ 裸机/分发时用，`persona_search`/`persona_mood`/`persona_mood_event` 会注册。
- `off` ＝ 强制关。

按需注册的源码一旦开启，就会每轮随请求发一遍；0 调用不等于 0 成本。
