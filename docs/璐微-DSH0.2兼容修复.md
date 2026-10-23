# 璐微 DSH 0.2 兼容修复记录（2026-10-12）

## 症状
QQ <BOT_QQ> 的消息能到达 NapCat（`C:\ProgramData\NapCatQQ Desktop\logs\bots\bots\<BOT_QQ>.log` 有「接收 <-」），
但 2026-10-12 13:44:01 之后再没有一条「发送 ->」——收得到、不回。

## 根因链（当天 13:14:48 全局 DSH 由 0.1.5-rc.3 升到 0.2.0-rc.2 引起）
1. **agent preset 服务改名拆包**。profile 补丁里写的 `@deepseek-ai/dsh-agent-presets`（0.1 的 `agentPresets` 服务）在 0.2 已删除，host 启动即 `failed to import`。
   0.2 拆成两个包：`@deepseek-ai/dsh-agent-preset`（声明一行预设）+ `@deepseek-ai/dsh-agent-preset-registry`（提供 `agentPresets` 服务）。
   修复：`C:\Users\<you>\.dsh\profiles\qqbot\cordis.patch.yml` 插入
   `id: agent-preset-registry / name: '@deepseek-ai/dsh-agent-preset-registry' / config: default: standard`（备份 `.bak-20261012b`）。
2. **peer 版本门禁**。`@yachangchang/dsh-qq-bridge` 的 peerDependencies 写死 `^0.1.0-rc.8`，被 0.2 挡下 → 插件被禁用。
   修复：`D:\ds workpart\bridge-fork\dsh-qq-bridge\package.json` 六个 peer 改为 `"^0.1.0-rc.8 || ^0.2.0-rc.2"`
   （必须带第二个同名预发布比较器，node-semver 默认排除预发布版），并把 0.2 已不再发布的 `@deepseek-ai/dsh-client-runtime` 加进 `peerDependenciesMeta` 标为 optional。
3. **settings 服务 API 变更（造成「静默不连 3001」）**。插件调用 0.1 的 `settings.register()/watch()`；0.2 的 `dsh-settings`
   是 `class SettingsForms extends Service`（`static inject = ["configEditor","profileContext"]`），只有表单/策略 API，**没有 register**。
   于是注入回调抛出 `TypeError: settings.register is not a function` 被 fiber 吞掉，`runtime.reconcile()` 永不被调用 → 插件一条日志都不打、也不连接。
   修复：`D:\ds workpart\bridge-fork\dsh-qq-bridge\dist\settings.js` 的 `installQqBridgeSettings()` 加 0.2 垫片——
   `ctx.get('settings')` 上没有 `register` 时打印
   `[dsh-qq-bridge] DSH settings service exposes no register(); using the profile patch entry as the bridge config.` 并 `return undefined`；
   plugin.js 原本就有 `settings === undefined → runtime.reconcile(entry)` 的回退分支，于是直接用 profile 补丁条目作为桥接配置。
   profile 是 `patchReload: live`，改补丁仍会重新 apply → reconcile，配置热更新不受影响。
4. **预设不再从目录扫描（造成「有回复尝试但报错」）**。0.2 registry 的说明文档明确：预设是 Cordis 组合里的
   `@deepseek-ai/dsh-agent-preset` 行，**既不扫描目录也不接受预设路径**；qqbot profile 只 bundle 了 `@deepseek-ai/dsh-base`，
   自带零个预设声明，所以 `~/.dsh/.agent-presets/dsh-qq-math/` 完全无效，收消息时报 `agent error: Unknown agent preset: dsh-qq-math`。
   修复：在 `C:\Users\<you>\.dsh\profiles\qqbot\cordis.patch.yml` 追加大段 insert（备份 `.bak-20261012c`）：
   - `preset-standard`：照抄 `dsh-web-app/presets/standard.patch.yml`，用于满足 registry 的 `default: standard`；
   - `preset-dsh-qq-math`：`plugins` = 本地 `.agent-presets\dsh-qq-math\agent.cordis.yml` 的 17 行组合
     （persona / agent-instructions / tool-bash / tool-pwsh / tool-fs / tool-fs-search / tool-jobs /
     skill-filesystem（customSkillDirs 指向该 preset 的 skills 目录）/ tool-skill / tool-goal /
     planning / compaction / delegation / tool-ask-user / tool-todo / tool-web / image-fetch），
     id 用 `dsh-qq-math`、order 90、name「高数伴学」。
   （这些插件名已在 0.2 安装树里逐个核对存在。）
5. **预设里的 workflow 行指向 0.2 已删除的包（造成「有 ack 但立刻 agent error」）**。
   0.2 安装树里没有 `@deepseek-ai/dsh-workflow-worker-thread`（只有 `dsh-workflow`、`dsh-workflow-ptc`、`dsh-ptc-runtime`、`dsh-ptc-runtime-node`）。
   挂载该行时报 `agent error: workflow-worker-thread (@deepseek-ai/dsh-workflow-worker-thread): never started`（挂载审计否决整个预设）。
   修复：预设 `delegation` 组里把它换成 0.2 官方 standard 预设的同位写法
   `- id: workflow-ptc / name: '@deepseek-ai/dsh-workflow-ptc' / config: { provider: spawn }`
   （该包描述 Workflow orchestration in the shared sandboxed Node PTC runtime，依赖 sandbox/subprocess/ptc-runtime-node，qqbot 树里均有）。
   校验：`dsh --profile qqbot --dump-config` 全树解析通过，`workflow` 相关行只剩 `workflow-ptc`，无 worker-thread 残留。

## 验证证据
- host stdout：`[dsh-qq-bridge] onebot ws connected: ws://127.0.0.1:3001`；
  `Get-NetTCPConnection -RemotePort 3001` 显示 host（node `bin.js --profile qqbot`）Established → 3001。
- 21:27:49 的入站消息已拿到 ack（`发送 -> ... 收到，正在处理...`），随后暴露出第 4 个问题；
  修好预设声明后重启，又暴露第 5 个问题（worker-thread）。
- **端到端验收通过（2026-10-12 21:41，第 5 项修好并重启后）**：host pid 2464（21:40:53 由看门狗拉起），
  `127.0.0.1:65515 → 3001 Established`。`<BOT_QQ>.log` 记录：
  21:41:19 `接收 <- 私聊 (<ADMIN_QQ>) 1` → ack → 21:41:23 `发送 -> … 收到你的「1」😄 不过这条我这边看不出是什么内容——是手误，还是想选某个操作？`；
  21:41:27 `接收 <- 1` → ack → 21:41:29 `发送 -> … 好，那就按 1 来：把题目发过来吧 👍`。**无任何 agent error**。
  （21:40:30 那条「1」落在 host 重启窗口内，未被消费；ack 行在 NapCat 日志里显示为 GBK/UTF-8 混排乱码，属日志编码问题，不影响实际投递。）
- host 由常规看门狗托管：`C:\Users\<you>\.dsh\qqbot-watchdog.log` 记 `DOWN … STARTED ok, pid=<host>`；
  日志 `C:\Users\<you>\.dsh\qqbot-host.out.log` / `.err.log`（err 里那条 register 告警是预期内的无害提示）。

## 附带修复：补丁文件被 GBK 转码破坏（ack 文案乱码）
- 现象：璐微收到消息先回的确认语变成 `鏀跺埌锛屾鍦ㄥ鐞?..`（QQ 里也是乱码）。
- 取证：不是某个值写错，而是整份 `C:\Users\<you>\.dsh\profiles\qqbot\cordis.patch.yml` 的原有内容被
  「UTF-8 字节按 GBK 解码后再存成 UTF-8」破坏。备份对照：
  `.bak-20261012b`（正确，`ackMessage: 收到，正在处理...`）→ `.bak-20261012c`（已乱码），
  即破坏发生在把 `dsh-agent-presets` 改成 `dsh-agent-preset-registry` 那次改写补丁时。
- **不可逆**：GBK 解码会把无效字节对替换成 `?`（`鐞?..` 里已经丢掉「处」），还会吞掉换行
  （110 行 → 107 行，`privateOpen` 曾与上一行注释并成一行），所以不能靠反向转码还原。
  修复方式：以 `.bak-20261012b` 为底重新施加那次 id/name 改动，再接上后加的「预设声明」追加块，
  以 UTF-8（无 BOM）写回；乱码版另存为 `.bak-20261012d-mojibake`。
- 校验：`ackMessage` = `收到，正在处理...`、`groupMentionAliases` = `璐微`、`privateOpen: true`、
  预设名 `高数伴学` 码位全部正确；全文件乱码标记 0 命中；`--dump-config` 解析通过（36188 字符）。
  另扫描 fork dist、`.agent-presets`、脚本与本文档，均无同类破坏。

## 追加修复：回合空转导致「每次回复都一样」（2026-10-13）
- 现象（用户报告）：`<ADMIN_QQ>` 的最近几条回复全部是同一句 `你好 👋 在的。`。
- 取证：10-13 10:56:59–12:13:08 仍是真实回合（10:58:57 / 10:59:20 各发一张 `[图片]`；
  12:13:06「你好」→ 12:13:08 回答）；**从 12:35:29 起，每条消息都在收到消息的同一秒回同一句话**
  （12:35:29 ping / 12:35:36 你是谁 / 12:35:48 你可以干什么 / 12:36:05 图片 / 12:41:51 / 12:41:59「换一句回复」）。
  同一秒回复 = 没有调用模型。旁证：`storages\session_projcache\sessions\qq-5tn3j7-mv5b3vaq-axvb7i-0.json`
  最后写入停在 12:13:08，此后该会话零写入（正文目录从未落盘）；host（pid 1952）仍活着且 3001 Established。
  也排除了第三方发送方：NapCat 只配 1 个 3001 WebSocket 服务器、无 HTTP/SSE 推送；全 `~/.dsh` 与 fork 代码内搜不到该句。
- 根因（代码）：`dist\handlers\dsh-executor.js:12 extractLastAssistantText` 返回**最后一条非空 assistant 文本**，
  `runNow`（`:223`）把它当本轮回复。DSH 侧静默丢弃了新的 `followup`（整轮零事件），于是每次都重发那句旧文本。
- 修复（LOCAL FORK，`dist\handlers\dsh-executor.js:223-253`）：在 deliver 前后比较事件数与最后文本，
  若「零新事件 且 文本与上一条相同」则判定空转 → 丢弃 live agent（`sessionVersions+1`、dispose、删 sessionKey 映射）
  → 换新会话重试一次；仍无文本则明确回「会话卡住了，已自动重置，请再发一次 🙏」，不再重发旧文本。
  日志标记：`[dsh-qq-bridge] turn produced no new events (stale reply detected)`。
- 处置：重启 qqbot host 换新会话（会话 id 含 `bootSuffix`，重启即换新，旧文本不再存在于新会话）。
  核验：host pid 4776（看门狗 12:52:47 拉起）、`onebot ws connected: ws://127.0.0.1:3001`、`127.0.0.1:49699 ↔ 3001` Established。

## 运维铁律（踩过的坑）
- 任何时刻只允许一处登录 <BOT_QQ>（本机 NapCat 与远端容器不要同时在线）。
- **绝不**对 `C:\Users\<you>\.dsh\profiles\qqbot\node_modules\@yachangchang\dsh-qq-bridge` 做复制/删除/镜像——
  它是指向 `D:\ds workpart\bridge-fork\dsh-qq-bridge` 的**目录联接**，robocopy/Remove-Item 会清空真正的 fork 源码；只用 `D:\ds workpart\deploy-qq-bridge.ps1`。
- 长命进程（NapCat 桌面端）用 `explorer.exe 'D:\luwei\NapCatQQ-Desktop.exe'` 或 WMI `Win32_Process Create` 启动；
  在 harness 命令行里 `Start-Process` 起的进程会随该命令的作业回收。
- 沙箱内 `Get-Process`/`Get-NetTCPConnection`/写 `~/.dsh` 都不可靠或直接被拒，排查 host 必须提权。
- 过滤 host 进程要排除 `*runner.js*`（harness 包装进程的命令行里含整段 powershell 文本，会假匹配 `--profile qqbot`）。
- **改写 `.dsh` 下的 YAML 必须显式指定 UTF-8**：用
  `[System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))`，
  绝不要用默认 ANSI 的 `Get-Content -Encoding Default` + `Add-Content`/`Set-Content`（会把中文写成乱码且不可逆）。
  动手前先 `Copy-Item` 备份原文件。
- **重启 host 前必须确认没有进行中的 turn**：2026-10-12 21:47:28 我在用户刚发图片（21:46:12 / 21:46:18「批改」，两条都已 ack）时杀 host，
  打断了正在处理的回合，用户侧表现为「图片消息没有回复」。要么先看 `C:\ProgramData\NapCatQQ Desktop\logs\bots\bots\<BOT_QQ>.log`
  确认最后一条 `接收 <-` 之后已有对应 `发送 ->`，要么用 `D:\ds workpart\deploy-qq-bridge.ps1 -Restart`（内部 `Restart-HostIfIdle`
  会在最近 900s 内有 qq-* 会话写入时跳过重启）。注意 host 的 `.out.log`/`.err.log` 在重启时被覆盖，重启即丢证据。
- 判断「璐微是否真的在跑回合」不要只看它有没有回话，要看**回复与收到消息的时间差**：
  同一秒回同一句 = 空转（回合没跑），真实回合至少 1–3s 且会写 `session_projcache`；
  也可直接看 `storages\session_projcache\sessions\qq-*.json` 的 mtime 是否在推进。

## 回滚路径（若 0.2 路线仍不通）
`D:\ds workpart\update-dsh.ps1` 负责等锁后 `npm install -g @deepseek-ai/dsh@latest`（日志 `D:\ds workpart\dsh-update.log`）；
0.1.5-rc.3 的 tarball 已在 npm 缓存：`C:\Users\<you>\AppData\Local\npm-cache\_cacache\index-v5\54\84\1c7c228637812584ae0fcfd0d5a0a962cc9d52745cbbd097c7f1c7ee867b`。
回滚前必须让 GUI/DSH 退出以释放安装目录里的 `lib` 锁。
