# 人格运行包 · Persona Runtime

给 AI 一副不会忘的骨架。三个工具：装骨架、改写交接、做体检。

A small DeepSeek Harness plugin that gives an agent three habits:

- **`persona_init`** — 在当前工作目录建一份最小骨架（交接、我此刻、清单、白名单），已有文件不覆盖；
- **`persona_handover`** — 把「现在」块改成三行：停在 / 下一步 / 前提，并在更新日志下记一行；
- **`persona_check`** — 只读体检：现在块在不在、我此刻多久没改、心跳多久没跳、清单还剩几件。

它不是记忆插件，也不替代任何记忆插件。它管的是「收工的时候写什么」，让下一轮的人（或下一个 AI）三秒钟知道该接着做哪件事。

## 安装

```bash
dsh plugin --profile web add https://codeload.github.com/feiyuwsg/dsh-shiguang-handover/tar.gz/refs/heads/main
```

装完重启一次 DSH，三个工具就出现在工具列表里。
别用 github: 写法，pnpm 对 git 依赖要 allowBuilds 放行，普通人会卡住。

## 用法

对 AI 说：

> 用 persona_init 在当前目录装骨架
> 用 persona_handover 收工：停在……，下一步……，前提……
> 用 persona_check 体检一下

或者让它每天收工时自己调一次。工具不强迫任何流程，只提供三个动作。

## 骨架长什么样

```
内容/我/
  交接.md      # 「## 现在」块：停在 / 下一步 / 前提
  我此刻.md    # 这一轮在意的、刚想到的
  清单.md      # 待办
  白名单.md    # 哪些事归我拍、哪些先问
```

四份都是普通 Markdown，可以用任何编辑器改；插件只负责写入与读回。

## 边界

- 不进你的其他文件，不删东西：`persona_init` 只在文件不存在时创建，目录里已有 `内容/我/交接.md` 时会拒绝并提示换目录。
- 不联网、不读环境变量、不执行命令。
- 不做记忆检索——那是记忆插件的事。

## 版本

0.1.0 — 三个工具，离线自检通过（安装 / 二次安装拒绝 / 交接改写 / 体检读回）。

## 许可证

MIT
