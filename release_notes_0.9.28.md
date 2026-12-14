# dsh-shiguang-handover 0.9.28

2026-12-14。适配 DSH 0.3.0-rc.1，顺带把锚和情绪账的改动收进来。

## 适配 0.3

- `package.json` 补 `engines.dsh = ">=0.2.0-rc.1 <0.4.0-0"`，0.4 大改会被挡下。
- 新对话第一轮提示改用 `~/.dsh/锚-<会话码8位>.json` 判断是不是新会话（0.3 的 pre-step 只给本轮 messages，按「有没有 assistant」判会每轮都成立）。
- 锚改走 `systemPrompt.context`，每步同一份；内容变了才记一条。

## 锚里多了三行（读不到就不注入）

- `〖底子〗`：人格参数 P 的档位（周级慢变，跨档才换字）。
- `〖习惯〗`：认领过的行为参数，挑偏离最大的一两句（模板写死，不现编）。
- `〖落点〗`：这一轮怎么落——由情绪读数 + 关系档决定。
- 从 `内容/我/人格/` 读（`现役.json` / `参数.json` / `关系.json`），没有就退回原来的两行。

## 情绪账

- 每轮判档仍然只有 `mood/logic.js` 一套（老的 `keywords.js` 只在配置 `legacyJudge` 时跑对照）。
- 情绪基线文件 `基线.json` 改追加式（一天一行，读最后一行），由工作区脚本处理，插件读法不变。
- 命中 否 / 认 / 赶 三类强信号时，若工作区有 `tools/relation.py` 就更新关系账户；出错不拦主流程。

## 修复

- 插件起 `tools/mood3.py` 时没有设 UTF-8，中文行在某些机器上会乱码、锚里丢行；现在显式带 `PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`。
- `package.json` 的 `files` 由 `mood` 改成 `mood/*.js`，备份文件不再跟着打包。

## 自检

- `node _selftest_run.mjs`、`node _selftest_mood.mjs`、`node _selftest_sediment.mjs` 全过。
- 打包目录里不含 `.bak`、`docs/`、`_eval*`、旧自测。
