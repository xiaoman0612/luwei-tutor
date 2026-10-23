# 璐微 · QQ 高数答疑机器人

璐微是一个跑在自己电脑上的 QQ 答疑机器人：学生在 QQ 里发题目照片，机器人读图、按**苏格拉底式反问**给提示而不是直接给答案，需要时在图上做批注再回传。

它不是在线服务，而是一套「一台机器 + 一个 QQ 号 + 一个 DSH profile」的自托管方案：

```
手机 QQ  ──→  NapCat（QQ 协议端，OneBot 11 正向 WS）
                    │  ws://127.0.0.1:3001
                    ▼
             dsh-qq-bridge（QQ 插件，白名单 / @ 门控 / 流式回话）
                    │
                    ▼
             DSH agent（profile: qqbot，preset: dsh-qq-math）
                    ├─ persona：高数导师人设 + 苏格拉底教学契约
                    ├─ skill  advanced-math-tutoring（提问策略 / sympy 校验 / 批注）
                    ├─ skill  qq-session-reply-style（QQ 场景措辞）
                    └─ tools  read_image / bash / pwsh / fs …
```

## 目录

| 路径 | 内容 |
| --- | --- |
| `math-preset/` | 预设源与安装脚本：`install-preset.mjs` 生成 `agent.cordis.yml`（persona + 插件行 + skill 挂载），`validate-persona.mjs` / `check-preset-health.mjs` / `diagnose-persona.mjs` 做自检，`sync-profile-preset.mjs` 把预设同步进 profile 补丁 |
| `math-preset/advanced-math-tutoring/` | 教学 skill 与脚本：`annotate.ps1` / `annotate.py`（图上批注）、`mathcheck.py`（sympy 验算） |
| `math-preset/platforms/` | Windows / Linux 两套 skill 文案与路径差异 |
| `math-preset/image-fetch/` | 一个 QQ 图片拉取插件（含单测） |
| `ops/` | 运维：`start-qqbot.ps1` 启动、`qqbot-watchdog.ps1` 看门狗、`deploy-qq-bridge.ps1` 部署 fork、`luwei-status.sh` 状态、`luwei-console.sh` 控制台、`luwei-alert.js` 掉线告警 |
| `docs/` | 接入收尾手册（NapCat × DSH）、0.2 兼容修复复盘、整机迁移提示词、苏格拉底验收题单、掉线告警运维说明 |

## 快速开始

前提：Node 22+、DSH 已安装、NapCat 已登录你自己的 QQ 号。

1. **建 profile**（示例名 `qqbot`）并按 `docs/NapCat-DSH-接入手册.md` 把 `dsh-qq-bridge` 接上 NapCat 的正向 WS。
2. **装预设**：`node math-preset/install-preset.mjs`，它会写出 `~/.dsh/.agent-presets/dsh-qq-math/agent.cordis.yml`，并把 skill 目录、Python 路径替换成配置里的值。
3. **填配置**：仓库里凡是 `<BOT_QQ>` `<ADMIN_QQ>` `<ONEBOT_TOKEN>` `<STUDENT_QQ_n>` `<you>` 的地方，都换成你自己的值 —— 见 `CONFIG.md`。
4. **自检**：`node math-preset/validate-persona.mjs` 与 `node math-preset/check-preset-health.mjs` 应全绿。
5. **启动**：`pwsh ops/start-qqbot.ps1`（或用看门狗托管），然后手机 QQ 给机器人发一道题。

## 设计取舍（踩过的坑，写在这里省你重踩）

- **persona 必须用 `prefix`**：某些上游预设写成 `text:`，YAML 合法但 `dsh-persona` 挂载时报缺 `prefix`，表现是 QQ 里完全不回话。
- **图片要能看**：`read_image` 会拒绝不接受图片输入的路由，所以 `model` 必须选声明了图像输入的模型；否则模型只拿到一个看不见的图片引用，会一路自我推理烧 token。
- **私聊与群聊的门控是两套**：群聊 = 白名单 + @ 机器人（手打 `@璐微` 是纯文本段，需要 alias 才认得出）；私聊由 `privateOpen` 决定。
- **流式回话**：长回合不流式会看起来像卡死，`streamText: true` 让增量边生成边发。
- **一条 QQ 号只能一处在线**：本机 NapCat 与远端容器同时登录会被踢，表现是偶发「收不到消息」。

## 安全

- 这个仓库里的 QQ 号、OneBot token、本机用户名、个人路径**全部替换成了占位符**；真实配置留在本机 `~/.dsh/profiles/<profile>/cordis.patch.yml`，不要提交。
- 机器人能读本机文件、能跑命令，所以**白名单必须收紧**；`.gitignore` 已排除真实配置、日志、媒体缓存。
- 学生的作业图片与数据不要进仓库。

## License

MIT
