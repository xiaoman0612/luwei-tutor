# 璐微接入与运维手册（LLBot 版）

> 更新：2026-12-17（协议端：LLBot 9 有头模式 + OneBot 11）。
> 取代旧文档 `docs/NapCat-DSH-接入手册.md`（NapCat 已停服，已从仓库删除）。
> 占位符含义见 [../CONFIG.md](../CONFIG.md)：`<BOT_QQ>`、`<ONEBOT_TOKEN>`、`<you>`、`<HOST>`、`<LAN_IP>`。

## 1. 现状与链路

```text
QQ 群 / 私聊
  -> 官方 QQ 客户端（LLBot 有头模式拉起）
  -> LLBot 9.0.11 + 插件 @luckylillia-dev/plugin-onebot11
       正向 WebSocket ws://127.0.0.1:3001（token = <ONEBOT_TOKEN>）
  -> dsh-qq-bridge（本仓库 bridge-fork/dsh-qq-bridge，@ 门控 / 引用解析 / 私聊开放）
  -> DSH 0.2.0-rc.2  --profile qqbot  （cwd: C:\luwei\work）
       preset dsh-qq-math：persona + advanced-math-tutoring + qq-session-reply-style
       + 插件 image-fetch（把 QQ 图片拉到本地供 read_image 读）
```

2026-12-02 的协议端选型结论（为什么不是官方机器人、为什么保留 OneBot 11）见
[璐微-NapCat停服替代方案.md](璐微-NapCat停服替代方案.md)。NapCat 3.2.2 的临时用法已不再推荐。

## 2. 部署机目录、任务与端口

```text
C:\luwei\
  node\        便携 Node 22.23.2 + 全局 DSH 0.2.0-rc.2
               C:\luwei\node\node.exe
               C:\luwei\node\node_modules\@deepseek-ai\dsh\lib\bin.js
  python312\   Python 3.12.10 + sympy 1.14.0
  work\        Agent cwd；bridge-fork\dsh-qq-bridge（含 node_modules）、math-preset、
               deploy-qq-bridge.ps1、start-qqbot.ps1、qqbot-watchdog.ps1、logs\{host.out.log,host.err.log,boot-audit.log}
  llbot\       LLBot 9.0.11：LuckyLillia.exe；bin\llbot\data\instances\default\{settings.json,plugins.json}
C:\Users\<you>\.dsh\
  profiles\qqbot\cordis.patch.yml     真实配置（bridge token、allowlist、persona inline prefix）
  profiles\qqbot\settings.yaml        permission.defaultPreset: danger-full-access
  .agent-presets\dsh-qq-math\        install-preset.mjs 生成
  .credentials.yaml                   模型 key（不进仓库）
  qqbot-watchdog.log                  看门狗日志
```

| 计划任务 | 触发 | 动作 |
|---|---|---|
| `LuweiLLBot` | 登录时 | `C:\luwei\llbot\LuckyLillia.exe`（有头模式，需要桌面会话） |
| `LuweiHost` | 登录时 | `C:\luwei\node\node.exe C:\luwei\node\node_modules\@deepseek-ai\dsh\lib\bin.js --profile qqbot`，cwd `C:\luwei\work`，输出重定向到 `logs\host.*.log` |
| `LuweiWatchdog` | 每 2 分钟 | `C:\luwei\work\qqbot-watchdog.ps1`（v4；任务里历史遗留的 `-NodeExe` 参数会被忽略） |
| `LuweiBootAudit` | 开机 1 分钟后 | SYSTEM 跑 `boot-audit.ps1`，向 `logs\boot-audit.log` 追加一行启动原因 |

端口：`3001` OneBot 11 WS（只绑 `127.0.0.1`）；`3080` DSH Web GUI；LLBot WebUI **改用 3081**
（默认 3080 会撞 DSH Web GUI；`health-now.ps1` 检查的是 3080）。

## 3. 协议端：LLBot（有头模式）

- **有头模式** = LLBot 拉起官方 QQ 客户端再桥接；启动前必须先退出个人 QQ，否则抢登录/抢注入点。
- OneBot 11 在 LLBot 9 里是**插件**（`@luckylillia-dev/plugin-onebot11`，从 `npm.cnb.cool` 装）；
  `default_config.json` 的 `ob11` 段已废弃，别去改那个。
- 在 LLBot 的 WebUI（`http://127.0.0.1:3081`，本机）或 `data\instances\default\{settings.json,plugins.json}` 里确认：
  - 正向 WS：`ws://127.0.0.1:3001`（白名单连接，只回环）；
  - token 与 `cordis.patch.yml` 的 `dsh-qq-bridge.napcat.token` **逐字符一致**（不一致的症状是连上即断）；
  - `messageFormat` 必须是 **`array`**（`string` 时 @ 门控会退化成整条 CQ 码匹配，容易失效）；
  - 登录账号 = `<BOT_QQ>`；登录态不随配置迁移，换机必重扫或重新自动登录。
- 有头模式不需要 LLBot 的 Auth Token（纯协议模式的 Auth Token 绑定 `machine_guid.bin`，换机无效）。
- **自动登录**：QQ 客户端开「自动登录 / 记住密码」并关闭「退出后需密码或扫码」，重启机器后才能无人值守上线
  （新机首次重启测试时曾因 QQ 登录服务 `os error 10054` 失败过，原因即此）。
- **Defender 排除**：`C:\luwei` 与 `C:\Users\<you>\AppData\Local\Temp\lucky-lillia-node`
  （原生模块 `LuckyLillia.NTQQ.node` 会被误报隔离，LLBot 启动器会把它复制到 `%TEMP%\lucky-lillia-node`）。
- 看门狗 v4 对 LLBot 的健康判据：`LuckyLillia` 进程 + QQ 进程 + 3001 端口 LISTEN；不健康时
  `Start-ScheduledTask LuweiLLBot`（600 秒保护锁）。

## 4. DSH profile 与 preset

- 版本固定 **0.2.0-rc.2**（别升 latest；兼容修复见 [璐微-DSH0.2兼容修复.md](璐微-DSH0.2兼容修复.md)）。
- `profiles\qqbot\package.json`：`@yachangchang/dsh-qq-bridge` 与 `math-preset/image-fetch` 两个依赖都是
  `file:` 指向 `C:\luwei\work\...`；在 **profile 目录**里 `npm install`。
- **不要**在 `C:\Users\<you>\.dsh\profiles\node_modules`（DSH 共享符号链接层）里 `npm install`：
  会把符号链接换成真目录，DSH 启动报 `commander exists and is not a symlink or dsh-managed module proxy`。
  修法是删掉被实化的目录。
- 不要在 DSH 启动时被覆写的预设（如 `dsh-qq-bridge`）里放教学内容；教学 preset 是 `dsh-qq-math`。
- **persona 规则有两处**（0.2 加载的是内联那一处）：
  1. `math-preset\install-preset.mjs` 的 `PERSONA_PREFIX_LINES`（权威源）；
  2. `cordis.patch.yml` 里 `dsh-qq-math` 的 inline `prefix` 块。
  改 persona 时两处都要改，再重启 host 或新开会话（运行中的会话保留旧 persona）。
- preset 安装：`node C:\luwei\work\math-preset\install-preset.mjs --platform windows`
  （Linux 用 `--platform linux`，跨平台会被拒，除非 `--force`；安装器会回读并断言变体正确）。
  它只写 `.agent-presets\dsh-qq-math\`；线上实际加载以 `cordis.patch.yml` 为准。
- 自检：`check-preset-health.mjs`、`validate-persona.mjs`（0.2 预设发现机制变了，判定要结合报错看，别盲信 OK）。
- 出图/批注脚本的 Python：Windows 变体用 `C:\luwei\python312\python.exe`（含 sympy 1.14.0），
  默认 PATH 里的 `python` 可能没装 sympy；可用 `LUWEI_PYTHON` 覆盖。

## 5. 访问规则与 QQ 配置

```yaml
dsh-qq-bridge:
  napcat:
    wsUrl: ws://127.0.0.1:3001
    token: <ONEBOT_TOKEN>
  access:
    mode: whitelist
    adminQq: <BOT_QQ>
    privateOpen: true          # 私聊对所有人开放（fork 行为）
    allowlist: [<BOT_QQ>, <STUDENT_QQ_1>, <STUDENT_QQ_2>, <STUDENT_QQ_3>]
    groupMentionGate: true
    groupMentionAliases: [璐微]   # 手打的「@璐微」是纯文本，靠这个识别
```

- 群聊触发：`@机器人 + 文字` / `文字 + @机器人` / `引用机器人消息 + @`；只 @ 不发字会打开
  **5 分钟一次性跟进窗口**，窗口内下一条不必再 @；没有 @ 也没有窗口的消息直接丢弃。
- 引用消息：bridge 解析 `[CQ:reply,id=X]` → `get_msg` → 把被引用文本作为「用户引用的消息内容」给 Agent；
  引用里有图片会给 `url=...` 并提示用 `fetch_qq_image` 拉取后 `read_image`。
- 白名单只约束**群聊发送者**（按 QQ 号），没有群号白名单；私聊走 `privateOpen`。
- **不要**在 DSH Web 设置页保存 QQ bridge 配置：它会把 `allowlist` 写回 `[]` 并丢掉
  `groupMentionAliases`。改配置只编辑 `cordis.patch.yml`（UTF-8 无 BOM），然后重启 host。
- 协议端 `messageFormat: array` 时，@ 段应形如 `{type:'at',data:{qq:'<BOT_QQ>'}}`，去掉 @ 后保留两侧文字；
  兼容 CQ 字符串回退。
- 白名单是新成员加入时手动加未加引号的 QQ 号；离职/不用的号及时删。

## 6. 教学规则（persona / skills）

- 默认回复两行：`【题目类型】` + `【先回答我】`，合计约 50 字；不给定理名、公式、突破口、中间结果或最终答案。
- 学生答对：先判对再推进一级；答错：先指出错在哪、问依据，不替做。
- 降级阶梯（仅当学生说「没思路/提示一下/还是不会」或同一处错两次）：
  定理名 → 公式与条件 → 突破口 → 只做第一步 → 完整解答；降级前先把同一级换个问法再问。
- 只有学生明确要求完整解答才给（例：给答案、直接说答案、完整过程、详细解一下、把步骤写全、我不会你讲一遍、给我详细解题思路）。
- 手写优先批改：图里有手写内容时先批改，逐题给判定（包括全对的题），指出第一条错行、归类错误类型，再问一个问题。
- 身份/能力类问题（你是谁、什么模型、是不是人、能做什么）**不是教学轮次**：一句话回答并停止，
  不带回上一题的反问，也不要用数学问题挡回去（规则在 `install-preset.mjs` 与内联 prefix 两处）。
- SymPy 只做内部验算：`mathcheck.py` 支持 `limit/integrate/check/matrix` 等任务；`verified:false` 时不要对外断言。
- 图片批注只在明确要求时做（圈一下/标出来/在图上标一下/批注一下/画个圈/红笔标一下）：
  `annotate.ps1`（Windows，PowerShell 5.1 + System.Drawing，零额外依赖）或 `annotate.py`（Linux）。
  `-Grid 10x10` 坐标用 `i,j`；`-Mark` 支持 `tick:x,y` / `box:x1,y1,x2,y2` / `text:x,y,label`
  （label 不写逗号，`\n` 换行，编号用 ①②③）。
- 出站图片路径（2026-10-12 修复）：只写**带正斜杠的绝对路径**，不要 `file://`、不要裸文件名；
  bridge 会归一化 `file:///D:/`、反斜杠、`/D:/` 与相对路径；找不到本地文件时会回一行
  「（图片发送失败: 找不到本地文件 xxx.png, 说一声我重新生成）」并在 host 日志记
  `[dsh-qq-bridge] CQ 图片发不出去:…(cwd=…)`。
- 调试：`$env:DSH_QQ_BRIDGE_DEBUG="1"` 会按消息打印 raw/replyId/words/resolved。改完 fork 只需重启 host；
  如果整轮对话中途 host 被重启，这一轮会断（学生需要重发）。

## 7. bridge fork 与部署脚本

- fork 相对上游 1.0.6 的改动：`at-gate`（含跟进窗口）、`reply-context`、`security`
  （allowScope / privateOpen）、群临时会话回带 `group_id`、0.2 settings 垫片、空转修复。
- 部署：`ops\deploy-qq-bridge.ps1`（不带参数=检查并修复；`-Verify` 只报告；`-Restart` 在会话空闲超过
  `-IdleSeconds`（默认 900 秒）时重启 host）。输出固定一行 `BRIDGE <STATE> ...`，看门狗每 10 个周期调用一次
  `-Quiet -Restart`。
- 默认路径已对齐新机：`Fork=C:\luwei\work\bridge-fork\dsh-qq-bridge`，
  `ImageFetchDir=C:\luwei\work\math-preset\image-fetch`，`DshBin=C:\luwei\node\node_modules\@deepseek-ai\dsh\lib\bin.js`，
  `NodeExe=C:\luwei\node\node.exe`，`DshToolsFallback=C:\luwei\node\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-tools`。
- `file:` 依赖的坑：npm 把插件链接到工作区，插件 realpath 不在 profile 的 node_modules 下，
  它内部 `import '@deepseek-ai/dsh-tools'` 要靠 fork/image-fetch 自己的 `node_modules` 或脚本补的联接。
  2026-09-30 出过「preset dsh-qq-math 挂载失败 Cannot find package '@deepseek-ai/dsh-tools'」。
- 回归（在 fork 目录）：`node dist/at-gate.test.mjs`（49）、`dist/reply-context.test.mjs`（32）、
  `dist/security.test.mjs`（41 + 1 项在无 `ws` 时 skip）、`dist/handlers/agent.split.test.mjs`（16）、
  `dist/handlers/agent.stream.test.mjs`（23）、`dist/handlers/dsh-executor.image.test.mjs`（30）。

## 8. 启停、自愈与日志

- 一键拉起：`powershell -NoProfile -ExecutionPolicy Bypass -File C:\luwei\work\start-qqbot.ps1`
  （依次确认 LLBot/3001 → 跑 deploy 检查 → 确保 host → 确保 watchdog 任务；幂等，`-NoHostStart` 可跳过 host）。
- 看门狗 v4（`ops/qqbot-watchdog.ps1`）：
  - host：进程（含 `--profile qqbot`）+ 到 3001 的 established 连接；探针超时 15s，连续 2 次判死；
    僵死进程宽限 120s、连续 2 次才重启；通过 `Start-ScheduledTask LuweiHost` 拉起；
    最短重启间隔 120s，文件锁 + `.qqbot-watchdog.lock`；
  - LLBot：见第 3 节；600 秒保护锁，状态文件 `.llbot-watchdog-state`；
  - 漂移检查：每 10 轮跑 `deploy-qq-bridge.ps1 -Quiet -Restart`；
  - 日志 `%USERPROFILE%\.dsh\qqbot-watchdog.log`。历史教训：v1/v2 用 WMI 探活会卡 3m41s，
    `Start-Process` 拉起会留僵尸进程（没有 ws 连接）；v3 上线时任务参数里带 `-NodeExe` 导致绑定失败静默跑了 6 分钟。
- 体检：`powershell -NoProfile -ExecutionPolicy Bypass -File ops\health-now.ps1`
  （系统运行时长、host 进程、端口 3001/3080、established pids、4 个任务的状态/上次结果、日志尾）。
- 日志位置：`C:\luwei\work\logs\host.out.log`（`onebot ws connected` 等）、`host.err.log`；
  LLBot 日志 `C:\luwei\llbot\bin\llbot\data\logs\llbot-*.log`；host 日志不轮转，要定期看大小。
- 开机审计与电源策略（2026-12-11）：`boot-audit.log` 每次启动一行；Windows 更新改成只下载提示
  （`NoAutoRebootWithLoggedOnUsers=1`、禁用 UpdateOrchestrator\Reboot、ActiveHours 8–17），
  电源按钮/合盖/睡眠在插电与电池下都不动作；已开启自动登录。**副作用：**补丁要人工每月点一次安装重启；
  硬掉电软件管不了，要防停电就加 UPS。
- 远程维护：2026-12-17 装了 UU 远程（GameViewer）4.51.0.7252；协助码是临时凭证，用完即失效，
  不要写进文档/仓库/聊天。维护机在沙箱内调用 UU 可能失败，需要完全访问权限。

## 9. 故障速查

| 现象 | 先查 | 常见原因 / 处理 |
|---|---|---|
| 私聊/群聊完全没反应 | `health-now.ps1`：3001 是否有 LISTEN、LuckyLillia/QQ 进程是否存在 | LLBot 未启动或 QQ 掉线 → 看 LLBot 日志 / WebUI；个体任务手工 `Start-ScheduledTask LuweiLLBot` |
| 3001 在听但 bridge 没连上 | `host.out.log` 是否有 `onebot ws connected`、token 是否一致、`messageFormat` 是否 `array` | token 不一致会连上即断；`messageFormat` 写错 → @ 门禁退化 |
| 群聊 @ 了不回 | `allowlist` 是否含发送者、是否只 @ 没发字、5 分钟窗口是否过期、`groupMentionAliases` 是否还在 | Web 设置页保存过配置会把 allowlist 写空、丢别名 → 手动改回 `cordis.patch.yml` |
| host 启动失败 `commander exists and is not a symlink…` | `profiles\node_modules` 是否被 `npm install` 实化 | 删除被实化的目录，不要在共享层 install |
| preset 挂不上 `Cannot find package '@deepseek-ai/dsh-tools'` | fork / `image-fetch\node_modules\@deepseek-ai\dsh-tools` 联接 | 跑 `deploy-qq-bridge.ps1` 修复 |
| 图片发不出去 | host 日志 `CQ 图片发不出去`、`cwd=` | 路径不是绝对路径或用了 `file://`；让 Agent 用正斜杠绝对路径；看文件是否存在 |
| 回复到一半断了 | host 是否刚被重启（看门狗/部署脚本） | 重启会中断进行中的轮次，学生重发；部署脚本空闲判定看 `qq-*` 会话活动时间 |
| 重启后机器人不在线 | QQ 是否自动登录、电源策略、`boot-audit.log` | 未登录桌面则任务不跑；QQ 需开自动登录；更新/掉电看 boot-audit |
| 学生问答没按反问规则 | 是否新开会话、`cordis.patch.yml` inline prefix 是否包含最新规则、`install-preset.mjs` 是否同步 | 两处都改后重装/重启；旧会话保留旧 persona |

## 10. 红线

- 任何时刻只允许一处登录 `<BOT_QQ>`（换机/回退时先停旧处）。
- 真实 QQ 号、token、API key、`.credentials.yaml`、迁移包里的 `00-私有-不要上传/` 一律不进仓库。
- OneBot 3001 与 LLBot WebUI 只绑本机回环，不对公网开放。
- 不要在 `profiles\node_modules` 共享层 `npm install`；不要编辑会被覆写的 `dsh-qq-bridge` preset；不要用
  DSH Web 设置页保存 bridge 配置。
- 迁移包的私有部分单独传（加密/手输 key），不要放公共网盘链接。
- 已知待决：重启后若无人登录桌面，计划任务不跑（改成「不管用户是否登录都运行」需要把账户密码存进任务）；
  目前靠「自动管理员登录 + QQ 自动登录 + 电源/更新策略」兜底。LLBot 是 GUI 程序，不适合做成服务。
