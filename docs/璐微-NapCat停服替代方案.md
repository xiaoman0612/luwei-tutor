# 璐微通道路线图：NapCat 停服之后

> 写在 2026-12-02。目的：在 NapCat 上游中止发布的情况下，给璐微找一条能长期跑、且不用重写 bridge 的接入口。

## 一、结论先说

1. **今天就能恢复服务**：现有 `D:\luwei\NapCatQQ-Desktop.exe` 是 2026-09-18 的 NapCatQQ Desktop 3.2.2，上游删包不等于它不能用。它是「能跑但不再有补丁」的状态。
2. **主替方案只有一条值得做**：`LLBot（原 LLOneBot）有头模式 + OneBot 11`。它对下游暴露的仍然是 OneBot 11 正向 WS，**bridge 一行代码都不用改**，只把监听方从 NapCat 换成 LLBot。
3. **不要被「官方 QQ 机器人」误导**：本机 bridge 虽然已经内置 `platform: official` 模式（`dist/config.js:6`、`dist/official/client.js`），但那个适配器**只发文本**（`sendText` 两处，无富媒体），入站也只读 `msg.content`、丢弃 `attachments`。璐微的拍题图 / 批注图回传会直接失效——走官方线等于先补一套图片通道的代码。

## 二、璐微的硬约束（选型必须逐条过）

| 需求 | 来源 | 对协议端的要求 |
|---|---|---|
| 学生拍题图进来 | image-fetch 技能 | 入站消息要能取到图片 URL/base64 |
| 批注图回传 | annotate.ps1 / annotate.py | 出站要能发本地图片 |
| 群里 @璐微 才触发 | `access.groupMentionGate` + `groupMentionAliases` | 要保留 at 段结构 |
| 私聊对所有人开放 | fork 的 `access.privateOpen` | 要收得到陌生人私信 |
| 长回复分段 | `agent.maxMessageLength: 4500` | 单条可长文 |
| 断线可自愈 | `luwei-alert.js` 看门狗 | 要能被探测到存活 |

## 三、五条路线

| 路线 | 具体做法 | 改动量 | 风控 | 图片 | 寿命 |
|---|---|---|---|---|---|
| **A 应急续跑** | 继续用现装 3.2.2；坏了换社区存档 `kongdaokeji/NapCatQQ` v4.18.42（附 SHA-256，务必校验） | 0（或 10 分钟换包） | 同现状 | 有 | 短期，客户端一更新就断 |
| **B LLBot 有头模式**（推荐） | LLBot 挂官方原版 QQ 客户端，开 OneBot 11 WS `:3001` | 0 代码，2 小时部署 | 同现状 | 有 | 中期，项目在活跃发版（v9.0.10, 2026-12-01） |
| **C Milky 主线** | 协议端出 Milky → `milky2onebot` 转回 OneBot 11（76 个 action 覆盖齐全）→ 现有 bridge 不动；或直接给 bridge 写 Milky adapter | 半天（转接）／2–3 天（写 adapter） | 同上 | 有 | 长，Milky 是生态新标准 |
| **D 官方 QQ 机器人** | 开放平台建应用，bridge 切 `platform: official` | 切配置即可，但**图片要补代码** | 无 | ✗ 目前纯文本 | 长，但要审核/受频率与被动回复时限约束 |
| **E 换平台** | 飞书 / 企微 / 自建 H5 答题页 | 大 | 无 | 需重做 | 长 |

补充事实：
- NapCat 上游 `NapNeko/NapCatQQ` 于 **2026-11-12 删除全部 Release**，仅社区存档保留 v4.18.42。
- OneBot 11 正在被生态放弃：`LagrangeV2` 明确「不再支持 OneBot 11，V1 实现不再维护」，改推 Milky（v1.3）。所以 C 是**防再断**，不是替代 B 的更好选项。
- `Lagrange.Milky` 与 `Yogurt` 都需要自行申请 **Signer Token**（`LagrangeDev/SignApiGuide`）才稳，比 LLBot 多一道外部依赖。
- 海豹手册的态度值得记下来：第三方协议端（含 NapCat）实质等同外挂，账号可能被警告/封/永久冻结；「如果有可能，建议迁移到其它平台」。

## 四、推荐路径

### 第 0 步：今天先保服务（约 30 分钟）

1. 先别删 `D:\luwei` 下任何东西，也**不要点 NapCatQQ Desktop 的「更新」**——上游没有新包，更新只会把可用的旧版弄没。
2. 确认它还能起：启动 `D:\luwei\NapCatQQ-Desktop.exe` → 扫码登录 <BOT_QQ> → 看 bridge 是否连上 `ws://127.0.0.1:3001`。
3. 如果它已经起不来（典型：QQ 客户端升过版，注入点对不上），临时换存档包：
   - 下载 `kongdaokeji/NapCatQQ` 的 `v4.18.42` `NapCat.Shell.zip`
   - **先算 SHA-256 与 Release 页给的值比对**，再解压替换
   - 这一步只为撑住几天，不要当长期方案

### 第 1 步：换成 LLBot（约 2 小时，推荐正式方案）

1. 下载 Desktop 版压缩包（v9.0.10，约 25 MB）。**文件名以 Releases 页实际为准**：文档站写的是 `LLBot-Desktop-win-x64.zip`，v9.0.10 的资产列表里是 `LuckyLillia-Desktop-win-x64.zip`，两者指同一个东西。
2. 选**有头模式**：需要本机装官方原版 NTQQ 客户端，LLBot 通过 PMHQ 挂载它。无头模式（`bin/pmhq/pmhq_config.json` 里 `headless=true`）能省掉客户端，但官方文档自己标注「有无理由掉线风险」——璐微已经被掉线坑过 4 次，这里不要省。
3. 登录 <BOT_QQ> → 打开 WebUI（**默认 3080，与本机 DSH Web GUI 撞端口，先改成 3081 再开**）。
4. 在 LLBot 里开 **OneBot 11 正向 WebSocket 服务**，端口设 **3001**，token 与 bridge 现状保持一致（或双方都留空，仅本机回环，风险可接受）。
5. 验收前**不要**同时开着旧 NapCat：两个都想绑 3001 会互相抢端口。
6. bridge 侧零改动——`config.js:11` 的 `wsUrl` 默认就是 `ws://127.0.0.1:3001`，token 在设置页「OneBot 正向 WebSocket」里能看到/改。

> 若 LLBot 的 v8.0.9+ 要求 AUTH TOKEN，需到 LLBot 开发群申请；这一步卡住就先执行第 0 步撑住。

### 第 2 步：把 OneBot 11 的死亡风险摘掉（1–2 天，可缓）

- 方案 C-1（省事）：LLBot 直接开 **Milky** 输出，前置 `milky2onebot` 转 OneBot 11，端口仍指 3001。配置是 `config.toml`，可用 `M2OB_` 环境变量覆盖。
- 方案 C-2（彻底）：给 `dsh-qq-bridge` 加一层 Milky adapter，像现在 `dist/onebot/client.js` 那样再写一个 `dist/milky/client.js`，事件映射到同一套内部结构。改动集中在传输层，`handlers/` 不用动。

### 第 3 步：官方线只当兜底（按需）

- 若第三方通道再次遭遇大规模打击，official 模式是唯一合规退路，但要接受**纯文字**。
- 要保住图片，需要补两段代码：入站从 `msg.attachments` 拉图（官方给的是 URL），出站用富媒体上传接口发图。工作量约 1–2 天。

## 五、坑清单（按踩坑概率排序）

1. **3080 端口冲突**：LLBot WebUI 默认 3080 = DSH Web GUI 端口。先改 LLBot。
2. **token 不一致**：bridge 与协议端 access token 必须一致，不一致表现为「连上即断开」。
3. **看门狗会误报**：`luwei-alert.js` 的五态 probe 依赖 NapCat 的 `onebot11_<qq>.json` 与 `~/Napcat/log/napcat_<qq>.log`。换 LLBot 后这两条路径不存在，`inbound-dead` 判定会失真——换完通道要同步改 probe 源。
4. **`napcat-auto-restart` 变成死代码**：`dist/napcat-recovery.js`、`dist/napcat-status.js` 都是 NapCat 专属逻辑，换端后要么关掉，要么重写。
5. **群 @ 门控**：LLBot 的 at 段结构与 NapCat 一致（都是 OneBot 11 标准段），机制本身没问题；但手打「@璐微」仍需 `access.groupMentionAliases` 兜底。
6. **别把 3001 暴露公网**：本地回环即可，bridge 设置页也是这样提示的。

## 六、验收清单（换端后逐条过）

- [ ] 私聊发「1+1」→ 有回复，且回复带引导反问（说明 preset `dsh-qq-math` 挂上了）
- [ ] 群内 @璐微 + 一张题图 → 能收到图并给出解题（说明入站图片通路 OK）
- [ ] 让它「画出 y=x² 并批注」→ 能收到图片（说明出站图片通路 OK）
- [ ] 发一条超 4500 字内容 → 正常分段，不报错
- [ ] 拔网线/重启协议端 → 看门狗能在预期时间内报出来

## 七、需要你拍板的三件事

1. **先救火还是直接换**：要不要我按第 0 步把现有 NapCat 拉起来先恢复服务？
2. **LLBot 走有头还是无头**：有头稳但要装官方 NTQQ；无头省事但官方自己承认会掉线。
3. **托管在哪**：继续放这台 Windows（最省事，但一关机就掉），还是搬到常开小主机/旧笔记本（住宅 IP 最安全）？容器已经验证过会被腾讯风控（见 `璐微-真迁移提示词.md` 的 4m38s 掉线记录）。

---
参考：`kongdaokeji/NapCatQQ`（存档 v4.18.42）、`LLOneBot/LuckyLilliaBot`（v9.0.10）、`molanp/milky2onebot`、`milky.ntqqrev.org`（Milky v1.3）、`q.qq.com`（官方开放平台）、`luckylillia.com`（LLBot 文档站）。

---

## 附录：执行进度与本机实测（2026-12-02 12:47）

### 已完成

1. **备份**：`<workspace>\backup\20261202-napcat-replacement\`
   - `luwei\` 2 个文件 13.89 MB（NapCatQQ-Desktop.exe + 卸载快捷方式）
   - `bridge-fork\` 1370 个文件 6.79 MB（含 dist 补丁）
   - `profile-qqbot\` 3272 个文件 27.33 MB（DSH qqbot profile、preset、skills）
2. **本机盘点**：见下节。
3. **核对 LLBot 官方配置文档**（luckylillia.com/guide/config），把配置项落到本机实际路径。

### 本机实测

| 项目 | 结果 |
|---|---|
| QQ 客户端 | 9.9.35.52973，`C:\Program Files\Tencent\QQNT\QQ.exe`，6 个进程在跑（12:31 启动） |
| 端口 3001 / 3080 / 3081 / 6199 | 全部无监听——bridge、NapCat、LLBot 此刻都没跑 |
| `D:\luwei` 内容 | 只有 `NapCatQQ-Desktop.exe`(13.9 MB) 与 `卸载 NapCatQQ Desktop.lnk`，**没有运行数据**（登录态/配置不在这里，说明 Desktop 把它放到用户目录了） |
| 看门狗日志 | `C:\Users\<you>\.dsh\qqbot-watchdog.log` 最后写入 2026-11-15 23:53，之后没动过 |
| 计划任务 | 未查到 luwei/napcat/qq 相关任务——看门狗是手动起的，不是开机自启 |

**推论**：璐微此刻处于停服状态，不只是「NapCat 停更」。所以第 0 步里的「先确认还能起」不是走形式，是必须真做一遍。

### 两条改变执行顺序的发现

1. **有头模式必须先退出个人 QQ**。LLBot 文档原话：「有头模式必须由 LLBot 拉起 QQ，无头模式不需要 QQ 客户端」。你现在这个号是个人 QQ 客户端在开着的，直接启动 LLBot 会和它抢登录/抢注入点。顺序：退出个人 QQ → 启动 LLBot → 扫码登 <BOT_QQ>。稳妥做法是先拿小号整条链跑通。
2. **3001 现在是空的**，换端期间不会有端口抢占问题；但也意味着验收时如果 LLBot 起不来，你会立刻看到「连不上」而不是「连上又断」——这在排查上反而是好事。

### LLBot 配置项（官方文档 → 本机落点）

- 配置文件：`bin/llbot/data/config_<QQ号>.json`；登录前改 `default_config.json`，登录后会继承。
- OneBot 11 正向 WS：`ob11.connect[]` 里 `type: "ws"`，默认 `port: 3001`、`heartInterval: 60000`、`token: ""`。
- **`messageFormat` 必须是 `"array"`**。桥的 `at-gate.js` 同时读 `raw_message` 的 CQ 串和 `message` 数组的 `at` 段；如果被改成 `string`，@ 门控会退化到只认 CQ 文本，手打「@璐微」就得靠 `groupMentionAliases` 硬兜。
- `token` 走 Header `Authorization: Bearer <token>`，与 bridge 设置页的「OneBot 正向 WebSocket」必须一致（不一致的症状是连上即断开）。
- `onlyLocalhost` 默认 `true`（只监听本机），保持默认即可，别为了远程访问改成 `false`。
- WebUI 默认 3080 → 改 3081，避开 DSH Web GUI。
- 自动登录：`bin/pmhq/pmhq_config.json` 里 `quick_login_qq: "<BOT_QQ>"`，手动登录过一次之后下次自动登。

### 卡点

- **Releases 页在本沙箱取不到**：`github.com` 与 `raw.githubusercontent.com` 的 DNS 被拦（报 resolves to a non-public IP）。下载得你在浏览器里做，或者给我一条可用的镜像/代理地址。资产名以 Releases 实际文件为准。

### 不依赖下载、现在就能做的事

1. 改三处 NapCat 专属代码：`dist/napcat-recovery.js` 的启动命令、`dist/inputs/napcat-log.js` 的日志路径、`luwei-alert.js` 的 probe 降级为「WS 可连 + `get_status` 在线」两态。
2. 写换端自检脚本：一条命令跑完第五节那 5 条验收里的可自动化部分（get_login_info、get_status、私聊/群消息、图片入站链路）。
3. 把 `D:\luwei` 下的 NapCat 快捷方式与开机项清掉（等你确认不再回退 A 路线）。
