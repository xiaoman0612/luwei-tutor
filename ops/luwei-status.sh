#!/bin/bash
# luwei-status.sh — 一条命令判断璐微现在到底在不在线
# 用法: bash /home/student/luwei-status.sh
#
# ⚠️ 前四项"绿"不代表璐微能回话 —— 2026-10-09 出现过四项全绿但收不到消息。
# 真正能反映"能不能回话"的是最后那一栏「入站静默」。
HOST_LOG=/home/student/.dsh/qqbot-host.log
echo "=============== 璐微状态 $(date '+%F %T') ==============="
printf '  OneBot 3001 : '; ss -ltn 2>/dev/null | grep -q ':3001' && echo 'listening' || echo 'DOWN'

printf '  登录账号    : '
NR=/home/student/Napcat/opt/QQ/resources/app/app_launcher/napcat
TOKEN=$(grep -oP "token: '\K[^']+" /home/student/.dsh/profiles/qqbot/cordis.patch.yml 2>/dev/null | head -1)
TOKEN=${TOKEN:-<ONEBOT_TOKEN>}
timeout 9 node -e "
const WebSocket=require('$NR/node_modules/ws');
const ws=new WebSocket('ws://127.0.0.1:3001/?access_token=$TOKEN',{headers:{Authorization:'Bearer $TOKEN'}});
ws.on('open',()=>ws.send(JSON.stringify({action:'get_login_info',echo:'x'})));
ws.on('message',d=>{const j=JSON.parse(d.toString()); if(j.echo==='x'){console.log(j.data?('在线 '+j.data.nickname+'('+j.data.user_id+')'):'未登录'); process.exit(0);}});
ws.on('error',e=>{console.log('WS_ERR '+e.message);process.exit(1)});
setTimeout(()=>{console.log('超时(未登录?)');process.exit(2)},8000);
" 2>&1 | tail -1

printf '  DSH host    : '; tmux has-session -t dsh 2>/dev/null && echo 'running' || echo 'DOWN'
printf '  看门狗      : '; tmux has-session -t alert 2>/dev/null && echo 'running' || echo 'DOWN'

# 关键指标：host 日志多久没新入站了。超过 45 分钟 = 疑似哑巴故障（收不到消息）。
if [ -f "$HOST_LOG" ]; then
  silent=$(( $(date +%s) - $(stat -c %Y "$HOST_LOG") ))
  smin=$(( silent / 60 ))
  printf '  入站静默    : %s 分钟' "$smin"
  if [ "$smin" -ge 45 ]; then
    printf '   <-- ⚠️ 超过 45 分钟！疑似“哑巴故障”，试: bash /home/student/show-qr.sh\n'
  elif [ "$smin" -ge 20 ]; then
    printf '   <-- 偏久，留意\n'
  else
    printf '   (正常)\n'
  fi
else
  printf '  入站静默    : 无法判断（host 日志不存在）\n'
fi

echo
echo "  ---- 看门狗最近状态 ----"
tail -6 /home/student/.dsh/luwei-alert/alert.log 2>/dev/null | sed 's/^/  /' || echo '  (无日志)'
echo
echo "  ⚠️ 前四项全绿也未必能回话。最终判据：自己发一条 ping，看有没有 pong。"
echo "======================================================"
