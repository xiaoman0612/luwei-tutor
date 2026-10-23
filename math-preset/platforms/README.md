# preset 的两个平台版本（Windows / Linux）

> 建立于 2026-10-12。起因：`install-preset.mjs` 原本只有一棵源码树，10-08 为了迁移把
> 它改成了**容器(Linux)版**（`annotate.py` + `python3 /home/student/...`），而本机
> Windows 装的仍是 09-28 那份。于是「源码」和「在跑的东西」不一致 —— 谁要是顺手重跑一次
> 安装器，本机的批注脚本就会指向一个不存在的解释器，批注图整轮失败。

## 一句话原则

**两个平台分开做；Linux 侧风控问题解决之前，真正在跑的只有本机 Windows 部署，Linux 变体是冻结备件。**

## 目录结构

```
math-preset/
  install-preset.mjs                     # 平台感知安装器(自动选变体，拒绝装错)
  platforms/
    windows/                             # ← 本机(唯一在跑)
      advanced-math-tutoring/SKILL.md
      advanced-math-tutoring/references/{guiding-hints.md,sympy-recipes.md}
      qq-session-reply-style/references/reply-style.md
    linux/                               # ← 容器(冻结，等风控)
      (同上四个文件)
  advanced-math-tutoring/scripts/        # 两平台共用，一份：
    mathcheck.py                         #   SymPy 验算(两边一样)
    annotate.ps1                         #   Windows 批注渲染(PowerShell + System.Drawing)
    annotate.py                          #   Linux 批注渲染(Pillow)
  image-fetch/                           # 入站图片抓取插件(共用)
```

只有下面这些地方两平台不一样，其余文案一律共用一份：

| 位置 | windows | linux |
|---|---|---|
| 批注渲染器 | `scripts/annotate.ps1` | `scripts/annotate.py` |
| Python 解释器 | `...\Python312\python.exe`（本机 `python` 被商店别名遮蔽） | `python3`（apt 的 `python3-sympy`） |
| 示例图片路径 | `D:/ds workpart/qq-images/…` | `/home/student/luwei-workspace/qq-images/…` |
| persona 验算命令 | `& "<python.exe>" "<skills>\…\mathcheck.py" …` | `python3 <skills>/…/mathcheck.py …` |

## 怎么构建

```powershell
# 本机(Windows)：按当前 host 自动选 windows 变体
node install-preset.mjs

# 容器(Linux)：在容器上跑，自动选 linux 变体
node install-preset.mjs --platform linux
```

规则：

- **默认按当前 host 自动选**；`--platform` 只用于显式声明。
- **跨平台会被拒绝**（`当前 host 是 windows，却要求装 linux 变体`），除非加 `--force`。
  加 `--force` 只在你清楚目标目录是什么时候用（例如先把产物生成到临时目录）。
- 路径不再写死：`DSH_HOME` 环境变量（默认 `%USERPROFILE%\.dsh` / `$HOME/.dsh`），
  源码根由脚本自身位置推导，因此整个 `math-preset/` 目录可以直接拷到容器上跑。
- Windows 解释器可用 `LUWEI_PYTHON` 覆盖；指到不存在的路径时安装器只警告（不阻断），
  但要记得验算会因此失效。

## 安装器会挡住的错误

装完之后它会二次读回**已安装**的文件做断言，以下情况直接失败并给出原因：

- 装了 windows 变体，但 `SKILL.md` 指向 `annotate.py`，或文档里出现 `/home/student`；
- 装了 linux 变体，但文档里出现 `AppData` 或 `D:/ds workpart`（本机部署特有）；
- persona 里的示例图片路径、验算命令（`python3 …` vs `& "…python.exe" …`）或 `mathcheck.py`
  路径不是本次平台/实际安装路径；
- persona 行结构性错误（缺 `prefix`/`suffix`、块标量缩进不对、`text:` 残留）。

> 判据为什么不用 `Python312`：linux 变体的 `sympy-recipes.md` **会**在提醒里写
> "旧 Windows 部署里的 `C:\...\Python312\python.exe` 在本机一律无效" —— 那是提醒，不是用法。
> 拿它当判据会产生假失败（2026-10-12 实测踩到，已换成 `AppData` / `D:/ds workpart`）。

## 不碰真机地试装（改完安装器先跑这个）

用假 `DSH_HOME` 在工作区里装一遍，真机 preset 一个字节都不会动：

```powershell
$fake = 'D:\ds workpart\_research\preset-install-test'
$env:DSH_HOME = $fake
New-Item -ItemType Directory -Force -Path "$fake\profiles\qqbot\node_modules\@yachangchang\dsh-qq-bridge\agent-presets" | Out-Null
Copy-Item 'C:\Users\<you>\.dsh\profiles\qqbot\node_modules\@yachangchang\dsh-qq-bridge\agent-presets\dsh-qq-bridge' `
  "$fake\profiles\qqbot\node_modules\@yachangchang\dsh-qq-bridge\agent-presets" -Recurse -Force

node install-preset.mjs --platform linux --force   # 期望 exit 0、yamlValid true
node install-preset.mjs                            # windows 变体同样期望 exit 0
node install-preset.mjs --platform linux           # 不带 --force：期望被拒绝(exit 1)
```

⚠️ **`--force` 交叉构建出来的产物只能用来检查结构，不能拿去部署**：persona 里的
`mathcheck.py` 路径是按**构建机**的 `DSH_HOME` 现算的，在 Windows 上交叉构建 linux 变体会得到
`D:\...\mathcheck.py`。真正的 linux 产物必须在容器上装。

⚠️ 别把 node 的输出接 `| Select-Object -First N` / `| head`：管道提前关闭会以 SIGPIPE 杀掉脚本，
你会看到 `exit=-1` 和一份被截断的 JSON，看起来像安装器坏了（本手册踩过这个坑）。

## 改东西时的规矩

1. **平台相关的那四个文件**（`SKILL.md`、`guiding-hints.md`、`sympy-recipes.md`、`reply-style.md`）：
   改完 windows 那份，**顺手也过一遍 linux 那份**——两份都要自洽，别让备件烂掉。
2. **共享脚本**（`scripts/*`、`image-fetch/`）：改一处即可，两平台同源。
3. 改完必须跑一遍自检（在本机）：

```powershell
node install-preset.mjs
node validate-persona.mjs        # persona 过 dsh-persona 真 schema + 点拨立场标记
node diagnose-persona.mjs        # 用 harness 的 YAML loader 复核一遍
node check-preset-health.mjs     # preset 可挂载 + file: 插件可导入
```

4. 本机装完若要让改动生效，重启 qqbot host（看门狗 30 秒内会自动拉起）：
   `Stop-Process -Id <host pid> -Force`，host pid 可从 `netstat -ano | findstr :3001` 里
   那条 ESTABLISHED 连接认出来（**不要动 3080 那个 node**，那是 Web GUI）。

## 已知 TODO / 待对齐

1. **`annotate.py` 还没跟上 `annotate.ps1`（2026-10-13）**：Windows 版新增了区域模式
   （`-Crop` / `-Tiles` / `-Scale` —— 一次渲染可读的放大块，取代手写裁剪循环）、
   `-MarksFile`（UTF-8 标签文件，中文标签不再写进生成的 `.ps1`）和 `warnings` 数组。
   Linux 孪生脚本仍只有 `--src/--out/--max-width/--quality/--mark/--grid`，所以 linux 的
   persona/文档只如实写「本平台暂无区域模式」，**对齐之前不要把 windows 那几句抄到 linux 侧**。
2. **profile 里的内联预设副本要手工同步**：`~/.dsh/profiles/qqbot/cordis.patch.yml` 内联了整份
   preset 组合（persona、image-fetch 行……）。`install-preset.mjs` 只写预置包
   （`~/.dsh/.agent-presets/dsh-qq-math`），**没有任何脚本会更新 profile 那一份**；改 persona 或
   image-fetch 配置时必须两处都改（profile 里的内容整体比预置包多缩进 10 个空格）。
