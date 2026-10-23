# DSH × NapCat 接入收尾手册(QQ <BOT_QQ>)

> 状态:**DSH 侧已完成并逐项校验通过**,只差一条真实 QQ 消息做最终验收。
> 目标链路:`QQ → NapCat → OneBot 正向WS :3001 → dsh-qq-bridge → DSH Agent → 回复发回原会话`

---

## 一、已经做完的部分

| 项 | 结果 |
|---|---|
| profile | 复用已有的 `qqbot`(未动正在跑的 `web` GUI) |
| 插件 | `@yachangchang/dsh-qq-bridge@1.0.6`(MIT)已装入 |
| 安装方式 | 手动等价于 `dsh plugin add`(本机无 pnpm,`dsh plugin` 是纯 pnpm 转发器,用不了) |
| `agent-presets` 服务 | **已补挂**——`dsh-base` 不含该行,只有 web-app bundle 有;缺它插件永远不激活 |
| agent preset | **`dsh-qq-math`**(自定义 ID),persona 为高数伴学导师(苏格拉底反诘法):**默认只回两行 —— 【题目类型】+【先回答我】一个反问,不直接给答案** |
| 伴学 skill | `advanced-math-tutoring`(含 SymPy 计算内核 `scripts/mathcheck.py`,以及引导话术/批改细则 `references/guiding-hints.md`) |
| 手写图 | 图片里只要有手写痕迹,**先批改手写**(对在哪 / 第一处错在第几行 / 错因 / 一句反问),再谈别的 |
| 白名单 | <BOT_QQ> + 6 个号(<ADMIN_QQ> / <STUDENT_QQ_1> / <STUDENT_QQ_3> / <STUDENT_QQ_4> / <STUDENT_QQ_5> / <STUDENT_QQ_2>)—— **只约束群聊**;私聊对所有人开放 |
| 模型 | `deepseek-official` / `deepseek-v4-pro` |
| 组合校验 | `--dump-config` → exit 0 / 377 行 / 零错误 |
| preset 体检 | `discoverPresets()` → `dsh-qq-bridge` status **ok / mountable** |

复跑校验:

```powershell
node "C:\Users\<you>\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\lib\bin.js" --profile qqbot --dump-config
node "D:\ds workpart\math-preset\check-preset-health.mjs"   # preset 可挂载 + 每个 file: 插件真导入一次
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\ds workpart\deploy-qq-bridge.ps1" -Verify
```

---

## 二、群聊(群 729104672)行为说明

**回复会发回群里**——`router.js` 按消息类型取 `targetId = evt.group_id`,群消息走 `send_group_msg` 回到原群。

### 现在支持的触发方式

| 你在群里发 | 行为 |
|---|---|
| `@璐微 求极限 …` | ✅ 直接应答(@ 在前在后都行) |
| `求极限 …@璐微` | ✅ 同样应答(手机上手打常是这种顺序) |
| **引用一条消息 + `@璐微`** | ✅ **被引用内容会一起送进 Agent**(见下) |
| **只发 `@璐微`** | 不回话,但**开启 5 分钟窗口**:随后 5 分钟内你发的**下一条消息不 @ 也会被应答**(一次性) |
| 不 @、也没窗口 | ❌ 静默丢弃(不刷屏) |
| 私聊 | ✅ **任何人都能私信,不需要 @、也不看白名单**(见下) |

被引用内容如何进入 Agent:门控解析 `[CQ:reply,id=X]` → 调 `get_msg` 取原消息 → 文字作为「用户引用的消息内容」、图片以 `url=...` 附上并指示 Agent 先 `fetch_qq_image` 再 `read_image`。取不到(撤回/过期)不影响本轮,Agent 仍能看到你自己写的文字。

### 私聊:对所有人开放(本地 fork 变更)

上游 `AccessGate.allow()` 把私聊和群聊塞在同一个白名单里,结果是**不在名单里的好友给璐微发私信会被静默丢弃**。本 fork 把判定拆成按会话类型:

| 会话 | 谁可以触发 | 配置 |
|---|---|---|
| 私聊 | **任何人**(好友、群临时会话) | `access.privateOpen: true`(默认 true) |
| 群聊 | 仍是 admin/allowlist,**且必须 @ 机器人**(或 5 分钟跟进窗口) | `access.allowlist` + `groupMentionGate` |

群聊的触发机制**完全没动**:还是「白名单 ∩ @ 门控」。`privateOpen: false` 可退回上游行为(私聊也只认白名单)。

- 代码: `dist/security.js` 的 `allowScope(scope, evt)` 是新的判定入口,`dist/router.js` 先算 `scope` 再调用它(旧 gate 无此方法时自动回落到 `allow()`)。
- 群临时会话:非好友在群里点开发起的私聊,NapCat 送上来的形状是 `message_type=private` + `sub_type=group` + `group_id`。这类消息回复时**必须回带 `group_id`**,否则 NapCat 拒投 —— 已由 `dist/onebot/client.js` 的 `sendPrivate(userId, message, replyTarget, originGroupId)` 处理,普通好友私聊不带该字段,行为不变。除 router 的正常回复外,`plugin.js` 还按 QQ 号记了一份「来源群」兜底,好让 approval / ask-user 提示(走 interactions → outbound,不经过 router)也能投递。
- 每个来源仍是独立会话(`sessionKey = private:<QQ号>`),陌生人的私信不会串进白名单用户的上下文。
- ⚠️ **成本与权限**:私聊开放后,任何人都能让 Agent 跑一轮,并用 bridge 控制命令(`/dir`、`/model`、`/permission` 等,仅作用于他自己那条会话)。要收紧就设 `access.privateOpen: false`,或把 `access.commandPrefix` 改成非空值(只有带前缀的消息才进 Agent)。

### @ 的识别规则(踩了三次坑才定下来)

1. **优先用结构化 `message` 数组**里的 `{type:'at',data:{qq:'<BOT_QQ>'}}` 判定 —— 与文本怎么渲染无关;
2. **就地删除 @ 标记**,保留它两侧的文字(**不能把 @ 当分界**,否则"题目 @机器人"这种顺序会把题目丢掉);
3. **手打的 `@璐微` 是纯文本、没有 at 结构**(实测 `message` 只有 `{"type":"text"}`),所以配置了别名兜底:

```yaml
        access:
          groupMentionGate: true
          groupMentionAliases:
            - 璐微          # 手打 @璐微 也算;用 QQ 的 @ 成员选择器则不需要
```

### 本地 fork(@ 门控与引用解析的来源)

上游 1.0.6 **没有任何 @ 检测**,也不抓取引用内容,这两项能力来自本地 fork。生产文件(经联接直接指向 fork 目录):

```
~\dsh\profiles\qqbot\node_modules\@yachangchang\dsh-qq-bridge\dist\   (Junction → D:\ds workpart\bridge-fork\dsh-qq-bridge\dist)
  at-gate.js           群 @ 门控(结构化数组优先 + 别名 + 就地剥离 + 5 分钟窗口)
  reply-context.js     引用内容解析(get_msg + 渲染 + 拼装)
  security.js          按会话类型的门控(私聊对所有人开放;群聊维持白名单)
  router.js            挂钩点(先算 scope → allowScope → 群 @ 门控;私聊回带临时会话群号)
  plugin.js            setMentionGate / setReplyResolver 接线 + 记录已发消息 id
  config.js            groupMentionGate / groupMentionAliases / privateOpen
  onebot\client.js     sendPrivate 支持群临时会话的 group_id
```

**可维护的源副本**在 `D:\ds workpart\bridge-fork\dsh-qq-bridge\` —— 它同时就是**生产文件本身**(见下"防覆盖"),原始上游备份在 `bridge-fork\upstream-1.0.6-original\`。

### 防覆盖:fork 已被"钉"住(node_modules 不再放副本)

原来的坑:**`node_modules` 里那份是拷贝**,任何 `npm install`(例如以后再加插件)都会按 registry 重新物化 `@yachangchang/dsh-qq-bridge@1.0.6`,把 fork 静默盖回上游 —— @ 门控、引用解析、私聊对所有人开放一起消失。

现在的做法(2026-09-29 起):

```yaml
# ~/.dsh/profiles/qqbot/package.json
"@yachangchang/dsh-qq-bridge": "file:D:/ds workpart/bridge-fork/dsh-qq-bridge"
```

```text
~/.dsh/profiles/qqbot/node_modules/@yachangchang/dsh-qq-bridge
  -> Junction 到 D:\ds workpart\bridge-fork\dsh-qq-bridge
```

- **`npm install` 从此只会重建这个联接**,不会再往里写文件(实测:profile 里跑完整 `npm install`,fork 的 dist 哈希不变、联接仍在)。前提是 npm 的 `install-links` 保持默认 `false`(`npm config get install-links` 应为 `false`;为 `true` 时 npm 会把 file: 依赖打包复制)。
- fork 目录因此**自带运行时依赖**(`node_modules`,5.8 MB:ws / zod / schemastery / @tencent-connect/qqbot-nodejs)。改了 fork 的 `package.json` 依赖后,在 fork 目录跑 `npm install --omit=dev --legacy-peer-deps --cache "D:\ds workpart\.npmcache"`。
- 改 fork 后**不再需要复制**:重启 qqbot host 即生效(`deploy-qq-bridge.ps1 -Verify` 应显示 PINNED)。

三个脚本一起兜底:

| 脚本 | 作用 |
|---|---|
| `deploy-qq-bridge.ps1` | 校验/修复。默认修复漂移;`-Verify` 只报告;`-Restart` 修复后在 host **空闲**(默认 900s 内没有 QQ 会话活动)时重启使其生效。只输出一行 `BRIDGE <STATE> ...` |
| `qqbot-watchdog.ps1` | 每 10 轮(约 5 分钟)调一次 `deploy-qq-bridge.ps1 -Quiet -Restart`,发现漂移就修好并(空闲时)重启,结果写进 `~/.dsh/qqbot-watchdog.log` |
| `start-qqbot.ps1` | 启动 host 前先跑一次修复,开机/手动拉起时也会自动对齐 |

实测(2026-09-29):把上游 1.0.6 拷进部署目录模拟覆盖 → `-Verify` 报 `BRIDGE DRIFT missing=2 changed=9` → 修复后回到 `BRIDGE PINNED`,联接恢复,测试 45 passed;`-Restart` 那条链路也验过(host 空闲 → 停止 → 看门狗 30s 内拉起新 host 并连上 OneBot)。

### file: 插件要自带依赖(2026-09-30 事故)

`file:` 依赖被 npm 装成**指向工作区的联接**,于是插件的 realpath 落在 `D:\ds workpart\...`,它内部那句 `import '@deepseek-ai/dsh-tools'` 会一路往上找 `D:\` —— 而 DSH 自带的包只在
`~\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\` 和 `~\.dsh\profiles\node_modules\` 里。症状:

```text
agent error: agent-presets: preset "dsh-qq-math" failed to mount:
failed to import loader entry image-fetch (dsh-plugin-image-fetch):
Cannot find package '@deepseek-ai/dsh-tools' imported from D:\ds workpart\math-preset\image-fetch\index.js
```

(以前它是 `node_modules` 里的一份**拷贝**,realpath 在 profile 内,往上正好走到 `~\.dsh\profiles\node_modules` 的那个包,所以能用;某次 install 把它删掉/换成联接后就崩了。而 `check-preset-health.mjs` 当时仍报 ok —— discovery 只看组合形状,不看深导入,现已补上。)

修法:让插件自己带依赖,放一个联接即可(与它在 node_modules 里是拷贝还是联接无关):

```text
D:\ds workpart\math-preset\image-fetch\node_modules\@deepseek-ai\dsh-tools
  -> Junction 到 C:\Users\<you>\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-tools
```

- `deploy-qq-bridge.ps1` 现在会检查这个联接:`-Verify` 时缺失报 `BRIDGE DRIFT ... shim missing`,默认动作会自动补回;health check 的"file: 插件可导入性"一节会直接 `import()` 每个 file: 插件的入口。
- 挂载失败会被 host 缓存,**修完必须重启 host** 才会重新挂载(空闲时重启)。
- 以后再加任何 `file:` 插件:如果它 import 了 `@deepseek-ai/*`,就在它自己的目录里补同样的联接。

> 如果哪天真被盖了(比如有人把依赖改回 `^1.0.6`):`deploy-qq-bridge.ps1` 会按"未固定"分支把 fork 复制回去并提示"未固定",此时把 `package.json` 再改回 `file:` 即可。

### 排查开关与测试

```powershell
# 带诊断日志启动:打印每条消息的 raw / replyId / words / resolved
$env:DSH_QQ_BRIDGE_DEBUG="1"
node "C:\Users\<you>\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\lib\bin.js" --profile qqbot
```

这个开关是关键工具:引用解析失败时 **turn 仍会正常回复**,只是缺少被引用内容 —— 光看 QQ 只会觉得"答得不对",加了它就能一眼看到是 `images=0`、还是 `words=""` 导致压根没解析。

```powershell
cd "D:\ds workpart\bridge-fork\dsh-qq-bridge\dist"
node at-gate.test.mjs          # 49 passed
node reply-context.test.mjs    # 32 passed
node security.test.mjs         # 45 passed(私聊对所有人开放 + 群聊触发机制不变 + NapCat 发信路径)
```

部署目录里跑同样是通过的(`node "$env:USERPROFILE\.dsh\profiles\qqbot\node_modules\@yachangchang\dsh-qq-bridge\dist\security.test.mjs"`),因为那已经是同一个目录。

三个测试里都有**真实抓包回归用例**(直接用从 NapCat 抓到的原始 payload 字符串),这是唯一能防住"靠推理改代码"的办法 —— 这套功能我前三次都是靠猜改错的。

### 关于白名单的边界

白名单仍是**按发送者**的,没有群白名单:名单里的人在**任何**群里 @ 机器人都能触发。要限制到指定群需要另外加一层。

白名单现在**只管群聊**:私聊由 `access.privateOpen`(默认 true = 任何人)决定,不再看名单。

---

## 三、启动与验收

```powershell
dsh --profile qqbot
```

验收顺序(每步能独立定位故障):

1. 启动日志出现 WS 连上 `ws://127.0.0.1:3001` → 传输通;
2. 手机 QQ 给 <BOT_QQ> 发 `ping` → 有回复 → 私聊 + Agent 链路通;
   - **用一个不在白名单里的号私聊**发 `ping` → 同样有回复 → 私聊对所有人开放生效;
3. 发 `求极限 lim(x->0) sin(x)/x` → **默认只回一个反问**（【题目类型】+【先回答我】，两行以内），**不应出现定理名 / 公式正文 / 突破口 / 最终答案** → 苏格拉底式点拨通；
   - 回一句 `0/0` → 它应先确认、再**递进问下一问**（如"0/0 说明哪条法则的前提满足了？"），仍然不给答案 → 反诘链通；
   - 连答两次都错、或说 `提示一下` → 才允许降一级（先给定理名，再给公式） → 阶梯降级通；
   - 接着发 `给我完整过程` → 这时才给编号步骤 + 结论 + 易错点 → "明确要求才详解"通;
   - 再发一张**手写解题**的照片 → 回复**开头就是批改**(对在哪 / 第一处错 / 错因 / 一句反问;全篇最多一个问题) → 手写批改通;
4. 在白名单号能发言的群里 @机器人 发题 → **回复出现在群里** → 群聊链路通;
   - 同一群里**不 @** 直接说话 → 静默无回复 → 群聊触发机制仍是"白名单 + @"(未被私聊改动影响)。

### 白名单现状(勿"清理")

> 这份名单现在**只约束群聊**;私聊由 `privateOpen: true` 对所有人开放(见 §二)。

```yaml
        access:
          adminQq: <BOT_QQ>        # 机器人自己的号(即管理员)
          privateOpen: true          # 私聊对所有人开放;群聊仍按下表白名单 + @
          allowlist:
            - <ADMIN_QQ>
            - <STUDENT_QQ_1>               # 8 位,早期加入;**与下面的 <STUDENT_QQ_2> 不同号**
            - <STUDENT_QQ_3>
            - <STUDENT_QQ_4>
            - <STUDENT_QQ_5>
            - <STUDENT_QQ_2>             # 10 位,后加入
```

> `<STUDENT_QQ_1>` 与 `<STUDENT_QQ_2>` 是两个**不同**的号,已确认**都要保留**。不要因为形似而删掉其中一个。
> 新增人员只需在此追加**不带引号的数字**;写成字符串(加引号)会因严格相等比较而永不匹配。
>
> ⚠️ **不要用 DSH Web 设置页保存 QQ bridge 的配置**:该页在 NapCat 模式下的保存逻辑会写死
> `access.allowlist: []`(名单被清空,群里除机器人自己外没人能触发),也不会写
> `groupMentionAliases`。改名单请直接编辑 profile 的 `cordis.patch.yml`。

---

## 四、高数点拨伴学怎么工作

`dsh-qq-math` preset 挂载了 `advanced-math-tutoring` skill,规则在:

```
C:\Users\<you>\.dsh\.agent-presets\dsh-qq-math\skills\
├── advanced-math-tutoring\
│   ├── SKILL.md                      # 模式选择:点拨 / 批改 / 完整解答 / 概念 / 练习
│   ├── references\guiding-hints.md   # 提示阶梯、批改顺序、"明确要求"触发词清单
│   ├── references\sympy-recipes.md   # 命令行配方与写法对照表
│   └── scripts\mathcheck.py          # SymPy 计算内核
└── qq-session-reply-style\           # 桥接每轮注入的回复风格 skill
    └── references\reply-style.md     # 已由安装脚本覆盖为"反问优先"版(上游是"结论前置")
```

### 回答方式(核心约定)

1. **默认反问,不给答案**:默认回复只有两行 —— 【题目类型】+【先回答我】(一个可回答的窄问题,把学生卡住的
   那一步交回他)。定理名、公式正文、突破口、中间结果、最终值都**不在**首轮回复里;学生答对就确认并问
   下一问,答错就反问他的依据(苏格拉底反诘法)。只有明确说还不会(`没思路 / 提示一下 / 还是不会`)或
   同一处连错两次,才沿阶梯降一级:定理名 → 公式与条件 → 突破口 → 只做第一步 → 完整解答。
   默认回复要**短**:两行、约 50 字。
2. **手写优先批改**:图里有手写痕迹时,回复**先批改**——对的部分 → 第一处错(第几步/哪一行)→ 错因
   (公式记错 / 条件未验证 / 代数符号 / 漏常数 C / 定义域 / 逻辑跳跃)→ **一句反问**(把改法交回他自己);
   **不用自己的完整过程盖掉学生的作业**。全对就明确说对,再**问一个问题**(下一步或该步之后常见的坑)。
   批改仍要短:每题一句结论,全篇最多一个问题。
3. **明确要求才详解**:只有当前这条消息明确说 `给答案 / 直接说答案 / 完整过程 / 详细解一下 /
   把步骤写全 / 我不会你讲一遍 / 给我详细解题思路` 之类,才给编号步骤 + 结论 + 易错点。
   `这题怎么做 / 检查一下 / 对不对 / 我错哪了 / 没思路 / 提示一下` 都**不是**触发词,继续点拨。
   拿不准就先点拨,补一句"需要完整过程就说一声"。
4. **SymPy 只用于内部验算**:任何计算断言(包括判断学生手写某一行错了)都必须先过 `mathcheck.py`,
   `verified: false` 的内容不得当事实讲;但**不把验算结果贴出来**,也不让它把点拨变成解题。
5. **逐题覆盖**:一页照片上有几道小题,就要给几个结论(含"全对"的题),按题号走一遍。只批第一处错、
   跳过中间的题 = 没批完,这条优先于"简短"。

### 在原图上批注(只应明确要求而发)

学生说 `圈一下 / 标出来 / 在图上标一下 / 批注一下 / 画个圈 / 红笔标一下` 时,璐微会用技能自带脚本
`advanced-math-tutoring/scripts/annotate.ps1` 在**原图的副本**上画红框/绿勾/箭头/中文边注,再把副本发回来。
本身零依赖:Windows PowerShell 5.1 + `System.Drawing`,不需要 Pillow/网络。

```powershell
# 拿不准坐标时先出网格图(10×10,标签 "i,j" 在该格左上角,坐标即 (i/10,j/10))
& "<skills>\advanced-math-tutoring\scripts\annotate.ps1" -Src "<原图>" -Out "grid.png" -Grid
# 正式批注:坐标是 0~1 归一化小数;标签里不能有逗号;多行用 `\n`;①②③ 编号便于文字批改引用
& "<skills>\advanced-math-tutoring\scripts\annotate.ps1" -Src "<原图>" -Out "<原图去后缀>-annotated.jpg" -Mark @(
  "tick:0.895,0.238",                                            # 绿勾(对的)
  "text:0.610,0.146,① 1 全对:1B 2D 3C 4A",                        # 连线题逐个报配对
  "text:0.500,0.536,② 3(1) 结论对 记号乱\n不必引入 n_k\n用同一个 N:n>N ⇒ n+k>N",
  "text:0.560,0.648,③ 3(2) 前半对\n||a_n|-|a|| ≤ |a_n-a| 用得好",
  "box:0.400,0.838,0.250,0.045",                                 # 红框(第一处错)
  "text:0.600,0.833,④ 反例的 a 取错\n应取 a=1:|a_n|=1=|a|\n但 a_n 不收敛\na=0 时逆命题才成立"
)
```

可选标注:`box` / `circle` / `tick` / `cross` / `arrow` / `line` / `text`;第 6 个字段可给颜色(如 `E53935`)。
**每个边注要写"错在哪/对在哪 + 一句改法"(三行以内),只写"对/错"等于没批**;但仍不写完整解法 ——
批注是批改,不是答案。脚本**从不写原图**,输出一行 JSON,`out` 即新图路径。

**发图不需要改桥接**:桥接回复就是 OneBot 字符串消息,而 NapCat 会解析其中的 CQ 码。璐微只要把这一行
**单独放在回复最前面**即可,后面照旧写文字批改:

```
[CQ:image,file=D:/ds workpart/qq-images/xxx-annotated.jpg]
```

### 外发图片的路径规则(2026-10-12 08:42 故障后固化)

**必须写「裸绝对路径」:盘符开头 + 正斜杠;不要 `file://` 前缀,不要只写文件名。**
路径里的空格不用转义。桥接侧 `absolutizeCqImages()`(`dist/handlers/dsh-executor.js`)现在会做确定性
归一化,不再"看着像绝对路径就放行":

| 模型写的 | 归一化结果 |
|---|---|
| `file:///D:/ds workpart/a.png` | `D:/ds workpart/a.png` |
| `file:///home/u/a.png`(POSIX) | `/home/u/a.png` |
| `file://server/share/a.png`(UNC) | `//server/share/a.png` |
| `D:\ds workpart\a.png` | `D:/ds workpart/a.png` |
| `/D:/ds workpart/a.png`(旧 bug 的产物) | `D:/ds workpart/a.png` |
| `qq-images/a.png` 或 `a.png`(相对) | 按会话 cwd 解析;找不到再按文件名在 cwd / `qq-images` 里找回 |
| `https://…` / `base64://…` | 原样保留(NapCat 自己下载/解码) |
| `file=xxx.png,…,url=https://…` | 原样保留(这是 NapCat 的**入站**图片码,转发用) |

**文件确实找不到时不再静默**:回复里会留一行「（图片发送失败:找不到本地文件 xxx.png,说一声我重新生成）」,
同时向 host 日志写一条 `[dsh-qq-bridge] CQ 图片发不出去:…(cwd=…)`。
另外 `splitText()` 不会再把 CQ 码切到两条消息里(半截码 = 两条都解析不出图)。

**教训(2026-10-12 08:42)**:模型发了 `file:///D:/ds workpart/qq-images/y_xsin1x.png`,旧实现只剥掉
`file://`,剩下的 `/D:/…` 被 `path.isAbsolute` 判成"已经是绝对路径"原样放行 → NapCat 打开失败,
**图片静默丢失**(文字照常送达,所以表面现象只是"图没来")。NapCat 自己的日志留了铁证:

```
10-12 08:42:56 [error] 璐微 | 文件处理失败 识别URL失败, uri= /D:/ds workpart/qq-images/y_xsin1x.png
10-12 08:45:07 [info]  璐微 | 发送 -> 私聊 (<ADMIN_QQ>) [图片]      ← 换成裸路径后成功
```

排查入口就是这条 error(`C:\ProgramData\NapCatQQ Desktop\logs\bots\bots\<BOT_QQ>.log`)。
回归测试:`node dist/handlers/dsh-executor.image.test.mjs`(含这条真实字符串)与
`node dist/handlers/agent.split.test.mjs`。

```powershell
# 自检/排障:直接经 NapCat 外发一张本地图片(ws token 见 cordis.patch.yml)
node "D:\ds workpart\_research\send-image-probe.mjs" ws://127.0.0.1:3001 <ADMIN_QQ> <ADMIN_QQ> "<本地图片路径>"
```

```powershell
python scripts\mathcheck.py --task limit      --expr "sin(x)/x" --var x --point 0
python scripts\mathcheck.py --task integrate  --expr "x*exp(-x)" --var x --lower 0 --upper oo
python scripts\mathcheck.py --task check      --expr "diff(x**3*log(x),x)" --expected "3*x**2*log(x)+x**2"
python scripts\mathcheck.py --task matrix     --matrix "[[2,1],[1,3]]" --op eigen
```

> 本机原先没有 Python,已通过 `winget install Python.Python.3.12 --scope user` 安装并加装 sympy。

修改 persona / skill 后重新安装:

```powershell
node "D:\ds workpart\math-preset\install-preset.mjs"
# 断言失败即 exit 1;persona 与 reply-style 的"反问优先"标记缺失也会被拦下
```

### ⚠️ preset 有两个平台版本:本机装 windows,容器装 linux(2026-10-12 分开)

`math-preset/` 现在是**平台分离**的:两平台的 SKILL.md / references / reply-style.md 各一份,
共享脚本(`scripts/mathcheck.py`、`annotate.ps1`、`annotate.py`)同源。安装器按平台选变体,
**跨平台会被直接拒绝**(要交叉生成必须显式 `--force`)。

```powershell
node install-preset.mjs                    # 本机:自动选 windows 变体
node install-preset.mjs --platform linux   # 容器上跑:linux 变体
```

| | windows(本机,唯一在跑) | linux(容器,冻结备件) |
|---|---|---|
| 批注渲染 | `scripts/annotate.ps1`(PowerShell + System.Drawing,离线) | `scripts/annotate.py`(Pillow) |
| 验算解释器 | `…\Python312\python.exe`(本机 `python` 被商店别名遮蔽) | `python3` |
| 示例图片路径 | `D:/ds workpart/qq-images/…` | `/home/student/luwei-workspace/qq-images/…` |

- 路径不再写死:`DSH_HOME` 可覆盖(默认 `%USERPROFILE%\.dsh` / `$HOME/.dsh`),源码根由脚本自身位置
  推导 → 整个 `math-preset/` 拷到容器就能装。
- 装完会**读回已安装文件做断言**:装错变体(文档里出现 `/home/student` 或 `Python312`)、
  persona 图片/验算路径不是本平台的,都会失败并说明原因。
- 详细规矩与目录说明:`math-preset/platforms/README.md`。
- **Linux 侧风控问题解决之前不要切平台**;linux 变体只是冻结备件,改 windows 那份时顺手过一遍它。

**改完必须让 persona 重新挂载**:桥接为每个 QQ 来源保留一个**常驻 live agent**
(`dsh-executor.js` 的 `agents` Map,首次创建后一直复用),老会话会继续用旧 persona。
两种生效方式:

- 让机器人**空闲**时重启 host(看门狗会在 ~30s 内拉起来;重启会给每个来源换新的 sessionId,近期上下文清空);
- 或让用户在 QQ 里明确说"新开一个会话 / 清空上下文",机器人回 `new_session` 控制块,**只影响该来源**。

> ⚠️ persona 是以 YAML 块标量(`prefix: |-`)写入的,**每一行都必须缩进**。手工编辑会导致第二条 QQ 消息才暴露的 YAML 解析失败;安装脚本已做程序化缩进与断言。

---

## 五、安全基线(请勿放宽)

- `access.mode: whitelist` + 明确名单 —— **绝不改成 `open`**。
- ⚠️ **私聊现在是开放的**(`access.privateOpen: true`,产品要求"璐微能回任何人的私信"):任何能给 <BOT_QQ> 发私信的人(好友、群临时会话)都能驱动 Agent,并与你**共用同一个工作区**(`D:\ds workpart`)和 DeepSeek 额度。这是有意为之,不是漏洞;要收紧只需把 `privateOpen` 改回 `false`(私聊回落白名单),或把 `commandPrefix` 设成非空值。
- 白名单里的人共享**同一个 Agent 工作区**(`D:\ds workpart`)、同一份工具权限,**且共用你的 DeepSeek 额度**。给不信任的人加白名单等于把工作区交给他(私聊开放后这一点对所有能私信机器人的人成立)。
- `shell.enabled: false` 保持关闭。
- NapCat 的 OneBot WS 只监听 `127.0.0.1`,不要改 `0.0.0.0`。
- 群聊场景尤其注意:门控只有 `commandPrefix`,大群里务必设成 `/ai`。

---

## 六、故障排查对照表

**先看这个日志**——它记录了每一条收发,是定位问题最快的地方:

```
C:\ProgramData\NapCatQQ Desktop\logs\bots\bots\<BOT_QQ>.log
```

判读方法:`接收 <- 私聊` 是入站,`发送 -> 私聊` 是出站。如果只看到
`收到,正在处理...` 而没有后续 `发送`,说明 turn 被中断或 Agent 出错。

```powershell
Get-Content "C:\ProgramData\NapCatQQ Desktop\logs\bots\bots\<BOT_QQ>.log" -Tail 30
```

| 现象 | 查什么 |
|---|---|
| 启动即报 `SyntaxError`/BOM | `package.json` / `cordis.patch.yml` 是否被加了 BOM |
| 插件完全没反应 | `agent-presets` 行是否还在(缺它插件不激活) |
| 日志无 WS 连接 | NapCat 是否登录、正向 WS 是否 `enable: true`、端口 3001 |
| 连上但发消息无反应 | `token` 是否与 NapCat 逐字符一致;**群聊**里发送者是否在白名单且是否 @ 了机器人;私聊是否被 `privateOpen: false` 关掉了 |
| 私聊有"收到,正在处理..."但没有答案 | 看 NapCat 日志里 `发送 -> 私聊` 是否失败:非好友的**群临时会话**不带 `group_id` 会被拒投(fork 已处理);否则按下面那条 turn 被中断排查 |
| **`preset failed to mount ... persona ... $.prefix missing required value`** | preset 的 persona 键名写成了 `text`;`dsh-persona` 只认 `prefix`/`suffix`。**这是上游 preset 自带的 bug**,重新跑 `install-preset.mjs` 即可修好 |
| **`preset dsh-qq-math failed to mount ... Cannot find package '@deepseek-ai/dsh-tools'`** | file: 插件被装成了指向工作区的联接,插件目录里少了 `node_modules\@deepseek-ai\dsh-tools` 联接 → 跑一次 `deploy-qq-bridge.ps1`(自动补)并重启 host;详见 §二"file: 插件要自带依赖" |
| **回了"收到,正在处理..."之后就没下文** | turn 被中断(最常见原因:**Agent 正在跑时重启了 host**)。等它跑完,别重启 |
| **第一条消息正常,之后全部报错** | preset 的 `agent.cordis.yml` 是否被手工编辑破坏了缩进 |
| 数学题等很久 | 正常。实测简单题 ~4s,`lim sin(x)/x = 1` 这类要 30s 以上(要走工具 + 验算) |
| 回复超时/卡住 | DSH 是否在等审批;`agent.permissionPreset` |
| 报 `KickedOffLine` | 腾讯强制下线,重新扫码 |

> **不要重启 host 来"让它生效"**:桥接收到消息会先回 `收到,正在处理...`,随后 Agent 才开始干活。此时重启会**丢掉整个 turn**,用户看到的就是"已确认但永远没有答案"。要改配置,请在空闲时重启。

---

## 六之二、图片消息为什么没有回复(已诊断)

**现象**:发文字正常(ping 4s、`lim sin(x)/x` 33s),一**发图片**就只回 `收到,正在处理...`,然后再无下文。

**实测证据**(来自该 turn 的会话投影与 token 统计):

| 时间 | 步数 | 输出 token | 缓存读 |
|---|---|---|---|
| 22:47:20 | 14 | 6,184 | 172,288 |
| 22:49:11 | 22 | 12,058 | 427,776 |
| 22:49:28 | 23 | 12,277 | — |

步数与 token **单调增长且没有收敛迹象**,而 Agent 永远给不出答案。

**根因**:本部署**没有可用的视觉模型**。`deepseek-official` 下的模型(`deepseek-v4-pro` / `deepseek-v4-flash`)对这种输入不会产出可用的图像理解,插件侧 `vision.enabled` 也是 `false` → Agent 拿到一个**看不见的图片引用**(CQ 码 / URL / 本地路径),既无法作答也无法收尾,于是无限自我推理烧 token。另注意图片并未落到 `~/.dsh-qq-bridge/media`。

顺带排除的两个嫌疑:
- **不是 preset 问题**——投影里 `agentPreset: "dsh-qq-math"` 正常。
- **不是模型硬性拒绝图片**——用真实 PNG 走 SDK 时两个模型都返回 `turn/end completed`,没有报"图像不支持";只有 1×1 的迷你 PNG 会被附件存储以 `Unsupported or malformed image data` 拒绝(那是尺寸校验,不是模态限制)。

**已加的止血护栏**:preset persona 里明确要求——看不见图片时**只回一句**说明看不到、请对方把题目打成文字,然后停下;禁止猜测图片内容、禁止反复尝试抓取/解码。

**要真正"看懂图片",需要二选一**:

1. **给这个部署接入视觉模型**(例如配置 `llm-pi-ai` 提供多模态 provider,并打开插件的 `vision.enabled` + `vision.provider` / `vision.model`)。需要你提供对应的 API Key。
2. **把题目打成文字发**(当前方案已支持,零成本,精度也最高——SymPy 靠文字表达式才验算得动)。

> **为什么这类 bug 藏得深**:`text:` 是**合法 YAML**,所以 preset 的"形状体检"会通过;只有真正挂载时才会因 schema 报错。修完 preset 后**必须重启 host**——挂载失败的结果会被缓存,直到重启才会重试。

### ✅ 2026-10-09 复诊:视觉链路其实已经通了

上面这节写于容器化迁移**之前**,结论**已过期**。10-09 上午逐轮拆解会话 `qq-5tn3j7-*`(解码多 frame zstd 的事件流)看到的真实链路是:

```
user/message  [CQ:image,file=9DA15C37…]
tool/call     fetch_qq_image(9DA15C37…)                    ← 图片落到 qq-images/
tool/call     bash(PIL 打开、打印尺寸)                      ← 真实 PNG,非 1×1
tool/call     read_image(new4.jpg)                         ← 真的读到了
tool/call     bash(mathcheck.py --expr "limit((x**3-x)/sin(pi*x),x,-1)" …)
assistant     这题有你的手写过程,先批改…(3) lim(x→-1)…过程全对 ✅
turn/end      {"reason":{"kind":"completed"}}
```

原因:`agent.model` 已改成 **`deepseek-flash`**(只有它声明 image 输入;`read_image` 会拒绝**精确模型**不支持图像的 route,所以 `deepseek-v4-pro` 那会儿每张图都读不了)+ `fetch_qq_image` 插件。**所以"没有视觉模型"不再是图片不回复的原因**,别照老结论去配多模态 provider。

### 🔇 图片"没回复"的四个真凶(按命中率排序)

| # | 现象 | 根因 | 处置 |
|---|---|---|---|
| 1 | 好友发什么(图文都一样)都毫无反应,连 ack 都没有 | `access.privateOpen: false` → **非白名单好友私聊被静默丢弃**(`security.js` `allowScope`) | **2026-10-09 已改**:删掉该行,回落插件默认 `true`(私聊对所有人开放,群聊仍白名单+@门控)。改后**必须重启 host**,该值在插件接线时读一次 |
| 2 | 先收到 `收到,正在处理...`,然后永远没有下文 | turn 被掐断 —— 最常见是 **host 在 turn 进行中被重启**;10-09 10:25 就真发生过一次(host 死了,10:26:04 看门狗报"已恢复") | 一律用 `restart-luwei.sh`(有 turn 在跑会拒绝);别用 kill |
| 3 | 图片回了,但比文字慢很多(15 秒~3 分钟) | 多图/多条消息**共用同一个 agent 会话串行排队**,而 `ackMessage` 只在**每个 turn 开头**发一次 | 属正常,别重复发送;`fetch_qq_image`+`read_image`+`mathcheck` 一轮约 3–10 步、每步 ~3.2s |
| 4 | 大量陌生人加好友后,他们的消息全无响应 | 同 #1;另外看门狗部署时会自己上下线,误发 `🚨 掉线告警`/`✅ 已恢复` | 同 #1;看门狗告警要和 `alert.log` 里的 `正常:` 行对照,别被单条告警带偏 |

> **自查命令(在容器上,一条命令看清"到底谁没被回")**:改完配置后直接用插件自己的模块验证门控,别靠肉眼猜:
> `node /tmp/verify-po.mjs` → 会打印陌生人/白名单/管理员的 private 与 group 放行结果。
> 脚本源在工作区 `_research/verify-private-open.mjs`。

### ⚠️ 不要修改 `dsh-qq-bridge` 这个 preset ID

插件在**每次启动**时都会执行 `settings.js → installBundledPreset()` → `installQqBridgePreset()`,把包内那份 preset **rm + cp 覆盖**到 `~/.dsh/.agent-presets/dsh-qq-bridge`。所以:

- 对 `dsh-qq-bridge` 目录的任何修改,下次启动就会被抹掉;
- 上游那份 composition 本身是坏的(persona 用了 `text:` 键);
- 因此本方案把自定义 preset 放在**插件不管理的 `dsh-qq-math`**,并在插件配置里指向它:

```yaml
        agent:
          preset: dsh-qq-math        # ← 不要写回 dsh-qq-bridge
```

> 若将来要改 persona / 换 skill,改 `D:\ds workpart\math-preset\` 下的源文件后重跑 `install-preset.mjs` 即可,`dsh-qq-math` 不会被插件覆盖。

复跑下列两条即可确认 preset 真的健康(后者用 `dsh-persona` 的真实 schema 校验):

```powershell
node "D:\ds workpart\math-preset\check-preset-health.mjs"
node "D:\ds workpart\math-preset\validate-persona.mjs"
```

---

## 七、参考来源

### ⛔ 绝对不要做的事:在 `~/.dsh/profiles/` 跑 `npm install`

共享层 `C:\Users\<you>\.dsh\profiles\node_modules` **没有 package.json**,是 DSH 自己管理的 "module fallback" 层——里面每一项都是**指向 CLI 自身依赖树的符号链接**。

对它执行 `npm install` 会:
1. 被 npm 当作全新安装,**删除整层依赖**(实测 `removed 482 packages`);
2. 让 DSH 启动时直接报错拒启:
   `dsh: ...\profiles\node_modules\commander exists and is not a symlink or dsh-managed module proxy`。

**修复方式**:把我复制进去的**真实目录**全部删掉(保留自己的插件),然后正常启动一次 profile —— DSH 会**自动重建**整层链接。修复后实测:188 个顶层项 + 240 个 `@deepseek-ai` 项全部恢复,`--dump-config` 与 host 启动均正常。

**给本部署装插件请装到 profile 层**(`~/.dsh/profiles/qqbot/`),不要碰共享层。
- NapCat:[OneBot 网络基础](https://doc.napneko.icu/onebot/network) · [NapCatQQ](https://github.com/NapNeko/NapCatQQ)
- 协议:[OneBot 11 公开 API](https://github.com/botuniverse/onebot-11/blob/master/api/public.md)
- 备选:[dsh-plugin-onebot](https://github.com/kun2-5code/dsh-plugin-onebot)(仅通知,不能 QQ→Agent)

---

## 八、容器化部署运维（2026-10-08 起：璐微跑在协会服务器上）

**架构**:NapCat + DSH 全部在容器内闭环(QQ 协议端、OneBot `127.0.0.1:3001`、qqbot profile),
所有连接都是容器出网,**本机可以关机**,璐微不受影响。

容器上(`~/`)的运维脚本:

| 脚本 | 用途 |
|---|---|
| `start-luwei.sh` | **一条命令拉起/自检**整条链路(NapCat 会话 → 等 3001 → 问登录态 → DSH host → 等桥连上),幂等,可当健康检查随时跑 |
| `restart-luwei.sh` | **安全重启 host**:检测到有 turn 在跑就拒绝(除非 `--force`) |
| `set-deepseek-key.sh <sk-...>` | 安全替换容器上的 DeepSeek key(原地改一行 + `chmod 600` + 重启 host) |
| `show-qr.sh` | 重启 NapCat 并把登录二维码打印到终端,供手机扫码 |

| `luwei-status.sh` | **一条命令判断璐微在不在线**(3001 / 登录账号 / host / 看门狗四项 + 最近告警日志) |
| `luwei-alert.js` | **掉线提醒看门狗**(tmux 会话 `alert`,每 60 秒探测,坏状态与恢复都主动推 QQ;详见 `璐微掉线提醒-运维说明.md`) |

### 铁律 0（**已修正两次**）：璐微会掉线，而且**至少有两种完全不同的故障**

> ⚠️ 本条曾写为"已定案：在别处登录"（过度概括），又曾写为"每 2–3 小时回收一次"
> （被 4m38s 那次推翻）。**目前没有可靠的周期性规律。**

| # | 时间 | 类型 | 日志签名 | 触发方 | 会话存活 |
|---|---|---|---|---|---|
| 1 | 10-08 22:31 → 10-09 00:48 | 登录态失效 | `clearPwdOnLogout-<BOT_QQ>`（正规登出） | 用户在别处登过 | 2h17m |
| 2 | 10-09 10:13 → 11:20:11 | 登录态失效 | `[KickedOffLine] 登录已失效` | 用户在手机 QQ 登录 | 1h07m |
| 3 | 10-09 11:43 → 14:18:04 | 登录态失效 | `[KickedOffLine] 登录已失效` | **用户什么都没做** | 2h35m |
| 4 | 10-09 15:42 → 15:46:57 | 登录态失效 | `[KickedOffLine] 登录已失效` | **用户什么都没做** | **4m38s** |
| 5 | 10-09 15:52 → 16:12 | **哑巴故障** | `CLOSE-WAIT` + `EventChecker Failed "网络连接异常" 1006514` | QQNT 消息通道僵死 | — |

**故障类型 ①：登录态失效（`qq-down`）**

- 触发方式 a：**在别处登录**（手机 QQ / 电脑 QQ）——`[KickedOffLine]` 正是手机 QQ
  「登录设备管理」踢设备所用的通道
- 触发方式 b：**腾讯服务端自行作废**（方式 3、4 用户都没操作）
- `[KickedOffLine]`（token 被服务端作废）与 `clearPwdOnLogout`（正规登出）是两种签名
- **修法：扫码** `show-qr.sh`

**故障类型 ②：哑巴故障（`inbound-dead`）——最阴险**

登录态 ok、3001 listening、心跳正常、**出站也正常**，但**入站消息一条都进不来**，
表现为"别人发消息璐微不回"。证据是 QQNT 的消息服务长连接僵死：

```
CLOSE-WAIT  172.18.0.11:54198 → 123.138.117.245:443   ← 僵尸连接
16:01:47 [error] EventChecker Failed: NodeIKernelMsgService/sendMsg
         ListenerName: NodeIKernelMsgListener/onMsgInfoListUpdate
         EventRet: { "result": 1006514, "errMsg": "网络连接异常!" }
```

**所有只查登录态的监控都会漏报它**（2026-10-09 那次看门狗谎报"正常"20 分钟）。
- **修法：重启 NapCat** `show-qr.sh`（⚠️ **不是** `restart-luwei.sh`，重启 host 修不了）

**故障类型 ③：手机与容器同号在线**

扫完码后若手机没退登录，**容器会变成"能发不能收的哑巴"** —— 腾讯把入站消息投给手机。
扫完码请确认手机上那个号已退出登录。

**这意味着"7×24 免维护"达不到**：不是配置问题，是"用逆向客户端登 QQ"的固有代价。
且**同日反复扫码本身可能加重风控**，建议尽量少扫。

**恢复只能扫码**（`show-qr.sh`）。注意：**二维码每约 2 分钟自动换一张、且会一直刷新直到
登录成功**；登录成功后循环停止、文件不再更新。别把"文件不动了"误判成"循环挂了"
（2026-10-09 15:00:55 那次只是 Worker 正在重建，重建完又继续刷）。

且 **QQ 登录态失效时 `luwei-alert.js` 也发不出告警**
（发信出口就是那个已死的 NapCat，11:20 与 14:18 两次实测都是 `ECONNREFUSED`）
—— 需要**容器外通道**才能覆盖这种情况。

其余三条铁律：

1. **绝不要在 turn 进行中重启 host** —— 用户会先收到"收到,正在处理...",然后永远没有答案
   (实测事故:2026-10-08 23:26 重启掐断了 23:24 的问答)。**一律用 `restart-luwei.sh`**,
   它会在有 turn 在跑时拒绝执行。
2. **容器重启后必须人工扫码** —— NapCat 快速登录被腾讯"登录需要手Q验证"挡住,`-q` 无效;
   无 systemd/cron,tmux 也活不过容器重建。所以"7×24"的前提是容器别重启,或重启时有人在。
3. **本机不要再启动 NapCatQQ Desktop** —— 本机仍存着 <BOT_QQ> 的登录态,一旦启动可能自动
   登录并把容器踢下线(与铁律 0 同源)。

### 迁移时踩过的坑（会复发,记住）

- npm 全局装 DSH 会**漏装平台原生可选依赖**(`@deepseek-ai/node-addon-system-linux-x64` 的文件锁、
  `@img/sharp-linux-x64`),症状是**会话零事件 → 只回"(agent produced no text)"**。
- profile 里的插件要靠 **Node 原生裸模块解析**,需软链进 dsh 安装树;profile 内那份过期
  `@deepseek-ai/*`(0.1.0-rc.8)会盖住安装树的 0.1.5-rc.3,必须移走。
- `patchReload: live` 需要 `node --expose-internals`。
- NapCat WebUI 默认只监听 IPv6(`::`),要改 `127.0.0.1` 才能被 SSH 隧道转发。
- 官方安装器把 `/root/Napcat` 绝对路径写进 `loadNapCat.js`,改路径后要重写该文件。
- 发图给 QQ 必须用**裸绝对路径** `[CQ:image,file=/abs/path.jpg]`;`file://` URI 会
  `rich media transfer failed`。→ 本机(Windows)那次更隐蔽:桥接把 `file:///D:/x` 变成 `/D:/x`
  后当成绝对路径放行,图片**静默丢失**;已由 `absolutizeCqImages()` 修掉(见 2 节"外发图片的路径规则")。
- 批注脚本是 `annotate.py`(Linux/Pillow),`annotate.ps1` 在容器上**不可用**。

### 性能画像（一轮实测）

每步 = 一次 LLM 往返 ≈ **3.2 秒**,所以**步数决定回复速度**:

| 场景 | 步数 | 耗时 |
|---|---|---|
| ping | 1 | 3 秒 |
| 求极限(只给思路) | 5 | 5 秒 |
| 批改 + 图上批注 | 32(其中 `read_image` 24 次) | 70–170 秒 |

已把省步数规则写进 persona 与 `guiding-hints.md`(整页只看一次、合并独立工具调用、
验算 ≤3–4 次、网格只在首次定位时渲染)。

