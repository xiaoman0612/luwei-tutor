# 璐微 · 高数伴学 QQ 机器人

> 把高等数学题（文字 / 手写图片）发到 QQ，璐微用**苏格拉底反问**的方式一步步带着做——
> 先问你一个具体的下一步，而不是把答案和完整过程直接倒出来。

**当前状态（2026-12）**：运行在一台 Windows 部署机上，链路为

```text
QQ 群 / 私聊
   │
   ▼
LLBot 9 有头模式（拉官方 QQ 客户端；OneBot 11 插件 @luckylillia-dev/plugin-onebot11）
   │  OneBot 11 正向 WebSocket  ws://127.0.0.1:3001
   ▼
dsh-qq-bridge（本仓库的本地 fork：@ 门控、引用消息解析、私聊开放、群临时会话回 group_id）
   │
   ▼
DeepSeek Harness (DSH)  profile: qqbot   preset: dsh-qq-math
   ├─ persona：苏格拉底反问 + 手写批改优先 + 身份类问题一句话回答
   ├─ skills：advanced-math-tutoring / qq-session-reply-style
   └─ tools：read_image · bash · pwsh · fs（SymPy 内部验算）
```

> 2026-11-12 NapCat 上游删除全部 Release，2026-12-02 决定换协议端；2026-12-04 新机部署完成并跑通文字+图片。
> 历史过程见 [docs/璐微-NapCat停服替代方案.md](docs/璐微-NapCat停服替代方案.md)、
> [docs/璐微-新机部署记录-20261204.md](docs/璐微-新机部署记录-20261204.md)、
> [docs/璐微-换机迁移清单.md](docs/璐微-换机迁移清单.md)。

## 仓库目录

| 路径 | 内容 |
|---|---|
| `math-preset/` | 预设安装器 `install-preset.mjs`（把 persona/skills 装成 `dsh-qq-math` preset）、4 个自检脚本、`platforms/windows|linux` 两套变体、`image-fetch/` 出图插件 |
| `bridge-fork/dsh-qq-bridge/` | 本地 fork 的 `@yachangchang/dsh-qq-bridge` 源码与 `dist/`（不带上游无关的 `node_modules/`；部署时在 fork 目录 `npm install`） |
| `ops/` | 部署机运维脚本：`start-qqbot.ps1`、`deploy-qq-bridge.ps1`、`qqbot-watchdog.ps1`(v4)、`boot-audit.ps1`、`health-now.ps1` |
| `stats/` | 2026-09-23 ~ 12-02 的用户端调用统计报告、纯静态看板与聚合脚本（说明见 `stats/README.md`） |
| `docs/` | 接入手册（LLBot）、DSH 0.2 兼容修复、苏格拉底验收题单、新机部署记录、换机迁移清单、NapCat 停服决策记录 |
| `CONFIG.md` | 占位符说明、密钥边界、提交前自检 |

## 快速开始（Windows 部署机）

以 2026-12 的部署机为准（详见 [docs/璐微-接入手册-LLBot.md](docs/璐微-接入手册-LLBot.md)）：

```text
C:\luwei\
  node\        便携 Node 22.23.2 + 全局 DSH 0.2.0-rc.2（bin: node\node_modules\@deepseek-ai\dsh\lib\bin.js）
  python312\   Python 3.12 + sympy 1.14.0（preset 的 SymPy 验算脚本用）
  work\        Agent 工作目录：bridge-fork\dsh-qq-bridge、math-preset、运维脚本、logs\
  llbot\       LLBot 9.0.11（LuckyLillia.exe；配置在 bin\llbot\data\instances\default\）
C:\Users\<you>\.dsh\
  profiles\qqbot\cordis.patch.yml    真实配置（不进仓库）
  .agent-presets\dsh-qq-math\        preset 安装结果（由 install-preset.mjs 生成）
```

1. 依赖：Node 22+、DSH 0.2.0-rc.2（别装 latest）、Python 3.12 + sympy、QQ NT 客户端、LLBot 9。
2. `~/.dsh/profiles/qqbot` 放好 profile（`package.json` 里 `@yachangchang/dsh-qq-bridge` 与
   `image-fetch` 都是 `file:` 指向 `C:\luwei\work\...`），`cordis.patch.yml` 填真实
   `<BOT_QQ>` / `<ONEBOT_TOKEN>` / 白名单并按 [CONFIG.md](CONFIG.md) 检查。
   在 profile 目录 `npm install`（**不要**在 DSH 共享层 `profiles/node_modules` 里装包）。
3. 在 fork 目录 `npm install` 装自己的依赖（`ws`、`zod`、`schemastery` 等）。
4. preset：`node C:\luwei\work\math-preset\install-preset.mjs --platform windows`，
   再用 `check-preset-health.mjs` / `validate-persona.mjs` 自检。
5. bridge 对齐与自检：`powershell -NoProfile -ExecutionPolicy Bypass -File C:\luwei\work\deploy-qq-bridge.ps1 -Verify`
   （输出一行 `BRIDGE <STATE> ...`；不带 `-Verify` 会修复漂移）。
6. 协议端：退出个人 QQ → 起 LLBot（有头模式）→ 登录机器人 QQ（扫码/自动登录）→
   OneBot 11 正向 WS 监听 `127.0.0.1:3001`，token 与 `cordis.patch.yml` 逐字符一致，
   `messageFormat` 必须是 `array`。
7. 拉整条链路：`powershell -NoProfile -ExecutionPolicy Bypass -File C:\luwei\work\start-qqbot.ps1`，
   再跑 `ops\health-now.ps1` 看端口/进程/任务/日志尾。

计划任务（见手册）：`LuweiLLBot`、`LuweiHost`（登录时）、`LuweiWatchdog`（每 2 分钟）、
`LuweiBootAudit`（开机 1 分钟后记一行启动原因）。

## 访问规则（当前）

- **私聊**：对所有人开放（fork 的 `access.privateOpen: true`），不需要 @ 也不需要白名单。
- **群聊**：只有 `access.allowlist` 里的发送者、且 **@机器人 或 引用机器人消息并 @** 才会触发；
  只 @ 不说话会打开 5 分钟的**一次性跟进窗口**，窗口内下一条消息不必再 @。
  手打的「@璐微」是纯文本，靠 `groupMentionAliases: [璐微]` 识别。
- 发消息的方式（含图片、引用、分段、CQ 码）见手册第 5 节。
- 群聊白名单是「按发送者 QQ 号」而不是群号；改了白名单必须直接编辑 `cordis.patch.yml`，
  **不要**在 DSH Web 设置页保存 QQ bridge 配置（会写回 `allowlist: []` 并丢掉 `groupMentionAliases`）。

## 关键设计决策

- **苏格拉底反问**：默认回复只有两行（【题目类型】+【先回答我】），约 50 字；不报定理名、不写公式、
  不给突破口和最终结果。只有学生明确说「没思路/提示一下/还是不会」或同一处错两次才逐级降级；
  只有学生明确要完整过程（给答案/完整过程/把步骤写全…）才给完整解答。
- **手写优先批改**：图里有手写内容时先逐题判对错、指出第一条错行并归类，再问一个问题；不跳过中间题。
- **身份类问题是例外**：被问「你是谁/什么模型/是不是人/能做什么」时用一句话回答并停止，不把上一道题的反问带回来
  （规则同时写在 `install-preset.mjs` 与线上 `cordis.patch.yml` 内联 prefix——0.2 加载的是后者，两处要同步）。
- **图片**：入站由 `image-fetch` 把 QQ 图片拉到本地再 `read_image`；出站必须用带正斜杠的**绝对路径**，
  不要 `file://`、不要裸文件名。批注只在学生明确要求时用 `annotate.ps1` / `annotate.py`。
- **模型**必须支持图片输入（手写批改与几何题依赖视觉）。
- **单点登录**：任何时刻只允许一处登录机器人 QQ；换机/回退时先停旧处再扫码。
- **权限**：0.2 的 `settings.yaml` 设 `permission.defaultPreset: danger-full-access`，否则审批提示会发到学生 QQ 上；
  代价是所有 QQ 会话都拥有完全访问权限，且私聊对所有人开放——只建议在可信环境这样用。
- **流式**：`streamText: true`，最终回复分条发回，超长自动分段。
- **自愈**：看门狗 v4 同时看 DSH host 与 LLBot（进程 + QQ 进程 + 3001 监听），失败通过计划任务拉起；
  另有开机审计与电源/更新策略（手册第 8 节）。

## 安全基线

- 仓库只放**模板/占位符**；真实 QQ 号、token、API key 放在 `cordis.patch.yml`、`.credentials.yaml`、LLBot 自己的配置里，**绝不入库**。
- fork 单元测试里的 QQ 号是假号（`1000000001` / `1000000002`）。
- OneBot WS 只绑 `127.0.0.1`；不要对外暴露 3001 / LLBot WebUI。
- 机器人账号建议保持最小白名单与群内 @ 门控；私聊开放是产品需要，但要知道任何陌生人可私聊。
- Defender 排除 `C:\luwei` 与 `%TEMP%\lucky-lillia-node` 是因为 LLBot 原生模块被误报，不是通用做法。
- 远程协助工具（UU 远程）只作维护通道，**不要**把协助码/设备 ID 发到公开处。

## 文档

- [docs/璐微-接入手册-LLBot.md](docs/璐微-接入手册-LLBot.md) — 当前接入、配置、运维手册（先看这篇）
- [docs/璐微-新机部署记录-20261204.md](docs/璐微-新机部署记录-20261204.md) — 新机部署过程、七个坑、验收、待决
- [docs/璐微-换机迁移清单.md](docs/璐微-换机迁移清单.md) — 2026-12-03 换机步骤与硬编码清单
- [docs/璐微-运维纪要-20261211.md](docs/璐微-运维纪要-20261211.md) — 看门狗 v3/v4、重启治理、LLBot 拉起
- [docs/璐微-NapCat停服替代方案.md](docs/璐微-NapCat停服替代方案.md) — 2026-12-02 协议端选型决策
- [docs/璐微-DSH0.2兼容修复.md](docs/璐微-DSH0.2兼容修复.md)
- [docs/璐微-苏格拉底反问-验收题单.md](docs/璐微-苏格拉底反问-验收题单.md)
- [stats/README.md](stats/README.md) — 用量统计口径与文件说明

## 许可

[MIT](LICENSE)。`bridge-fork/dsh-qq-bridge` 来自上游 `dsh-qq-bridge`（MIT，见其目录内 LICENSE 与
THIRD_PARTY_NOTICES.md），本仓库在其上做了本地 fork 改动。
