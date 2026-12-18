# 配置与占位符

本仓库**不含任何真实配置**：真实值只在部署机的
`C:\Users\<you>\.dsh\profiles\qqbot\cordis.patch.yml`、`.dsh\.credentials.yaml` 与 LLBot 自己的配置文件里。
仓库文档/示例统一用下面的占位符。fork 测试里的 `1000000001` / `1000000002` 是假 QQ 号，不是真实账号。

| 占位符 | 含义 | 填写位置 |
|---|---|---|
| `<BOT_QQ>` | 机器人自己的 QQ 号 | `cordis.patch.yml`：`access.adminQq`（及 `@` 段 `{type:'at',data:{qq:'<BOT_QQ>'}}` 示例）；文档里的登录验收 |
| `<ADMIN_QQ>` | 管理员 QQ（看通知/告警用；也可同时是白名单成员） | `cordis.patch.yml` 的 `access.allowlist` |
| `<STUDENT_QQ_1..n>` | 群聊白名单里的学生 QQ（群内由白名单成员 @ 机器人触发） | `cordis.patch.yml` 的 `access.allowlist`（不重复、不加引号） |
| `<ONEBOT_TOKEN>` | OneBot 11 正向 WS 的鉴权 token | 两处必须**逐字符一致**：LLBot 的 OneBot 11 插件配置；`cordis.patch.yml` 的 `dsh-qq-bridge.napcat.token` |
| `<you>` | 部署机 Windows 用户名 | 仅文档写作 `C:\Users\<you>\.dsh`；脚本实际都用 `$env:USERPROFILE` |
| `<HOST>` / `<LAN_IP>` | 部署机主机名 / 局域网 IP | 仅文档 |

## 三类凭证不要混

1. **OneBot token**：QQ 协议端 ↔ bridge 之间的 WebSocket 鉴权，只在本机回环上；泄露后能伪造 QQ 事件。换机/怀疑泄露就换一个并同步两处。
2. **模型 API key**：DSH 的 DeepSeek key，存在 `~/.dsh/.credentials.yaml`，不进 git、不进聊天记录、不随迁移包公开分发。
3. **GitHub / GCM 凭证**：推送仓库用，任何文档和脚本里都不放。

## 提交前自检

在仓库根目录跑（PowerShell，命中即人工确认再提交）：

```powershell
git grep -nE "sk-[A-Za-z0-9]{16,}|Bearer [A-Za-z0-9._-]{8,}|[0-9]{9,12}" -- . ":(exclude)bridge-fork/dsh-qq-bridge/dist/*.test.mjs" ":(exclude)stats/daily.csv" ":(exclude)stats/users.csv"
git grep -nE "C:\\\\Users\\\\(?!<you>)|DESKTOP-[A-Z0-9]+" -- .
```

- `[0-9]{9,12}` 会命中历史上的统计口径/汇总数字，逐个确认是不是 QQ 号；真实 QQ 号不该出现在仓库里。
- 改动 fork 测试或配置示例时，尤其注意不要把真实 QQ 号/本机用户名写回去。

## 配置文件位置速查

| 配置 | 位置 |
|---|---|
| QQ bridge / persona / skills 挂载 | `C:\Users\<you>\.dsh\profiles\qqbot\cordis.patch.yml` |
| DSH 权限默认档 | `C:\Users\<you>\.dsh\profiles\qqbot\settings.yaml`（`permission.defaultPreset`） |
| 模型 key | `C:\Users\<you>\.dsh\.credentials.yaml` |
| preset 安装结果 | `C:\Users\<you>\.dsh\.agent-presets\dsh-qq-math\`（由 `install-preset.mjs` 生成） |
| LLBot 实例配置 | `C:\luwei\llbot\bin\llbot\data\instances\default\{settings.json,plugins.json}`（以 LLBot WebUI 为准） |
| OneBot WS 地址 | `ws://127.0.0.1:3001`（`cordis.patch.yml` 的 `napcat.wsUrl` / `token`） |
