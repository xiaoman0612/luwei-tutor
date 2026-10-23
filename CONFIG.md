# 占位符对照表

仓库里所有真实标识符都已替换为占位符。跑起来之前请**全部替换**，并确保替换后的文件不被提交。

| 占位符 | 含义 | 出现位置（示例） |
| --- | --- | --- |
| `<BOT_QQ>` | 机器人自己的 QQ 号（同时是管理员号） | `cordis.patch.yml` 的 `napcat.loginQq` / `access.adminQq`、`ops/*` 的提示文案、`docs/*` |
| `<ADMIN_QQ>` | 接收告警、私聊运维的那台手机 QQ | `ops/luwei-alert.js` 的 `ALERT_TARGET` 默认值、`ops/luwei-console.sh` 的 `OPERATOR_QQ` |
| `<ONEBOT_TOKEN>` | NapCat 正向 WS 的 access token（与 NapCat 侧逐字符一致） | `ops/luwei-alert.js`、`ops/luwei-console.sh`、`ops/luwei-status.sh` |
| `<STUDENT_QQ_n>` | 群聊白名单里的学生号（只约束群聊；私聊由 `privateOpen` 决定） | `docs/NapCat-DSH-接入手册.md` 的 YAML 片段 |
| `<you>` | Windows 用户名占位（原路径里的个人目录） | `math-preset/*.mjs`、`math-preset/platforms/**`、`ops/*.ps1` |

## 三个 token 不是同一个东西

1. **OneBot token**：NapCat 与桥接插件之间的 WS 握手口令，配在 `cordis.patch.yml` → `dsh-qq-bridge.napcat.token`，同时 NapCat 端也要填同一个值。泄露的后果是被本机以外的人连上你的 QQ 协议端。
2. **模型 API key**：DSH 侧配置（`deepseek-official` 路由），不要写进仓库、不要贴进聊天记录。
3. **GCM / GitHub 凭据**：与项目无关，仅用于推送本仓库。

## 建议做法

- 把真实值放在 `~/.dsh/profiles/<profile>/cordis.patch.yml`（已被本仓库 `.gitignore` 排除的同类文件），或环境变量 `ALERT_TOKEN` / `ALERT_TARGET`（`ops/luwei-alert.js` 与 `ops/luwei-console.sh` 支持）。
- 提交前自查：

  ```powershell
  Select-String -Path (Get-ChildItem -Recurse -File) -Pattern '<BOT_QQ>|<ADMIN_QQ>|<ONEBOT_TOKEN>|token\s*[:=]\s*[''"]?[0-9a-zA-Z]{6,}' |
    Select-Object Path, LineNumber
  ```

- 已泄露过一次的 token 要**换新的**，不要只删掉文件再提交（历史里还在）。
