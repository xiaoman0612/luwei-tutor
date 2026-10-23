#!/bin/bash
# luwei-console.sh — 璐微远程控制台（通过 ssh lab812 使用）
#
# 用法：
#   bash /home/student/luwei-console.sh            # 交互菜单
#   bash /home/student/luwei-console.sh status     # 直接执行某个动作
#   bash /home/student/luwei-console.sh help
#
# 为什么需要它：这个平台上 ssh 端口转发不可用（ssh 连的是平台网关，命令被
# lab-agent 注入容器，TCP 转发却发生在网关命名空间），所以没法用 Web 控制台。
# 这个脚本把常用运维动作做成菜单，双击桌面快捷方式即可用。

set -u
HOST_LOG=/home/student/.dsh/qqbot-host.log
ALERT_LOG=/home/student/.dsh/luwei-alert/alert.log
NR=/home/student/Napcat/opt/QQ/resources/app/app_launcher/napcat
TOKEN=${ALERT_TOKEN:-<ONEBOT_TOKEN>}
OPERATOR_QQ=${ALERT_TARGET:-<ADMIN_QQ>}

c_h() { printf '\033[36m%s\033[0m\n' "$1"; }
c_g() { printf '\033[32m%s\033[0m\n' "$1"; }
c_y() { printf '\033[33m%s\033[0m\n' "$1"; }
c_r() { printf '\033[31m%s\033[0m\n' "$1"; }

# ---------- 动作 ----------
do_status() {
  c_h "===== 璐微状态 $(date '+%F %T') ====="
  printf '  OneBot 3001 : '; ss -ltn 2>/dev/null | grep -q ':3001' && echo 'listening' || c_r 'DOWN'
  printf '  登录账号    : '
  timeout 10 node -e "
const WebSocket=require('$NR/node_modules/ws');
const ws=new WebSocket('ws://127.0.0.1:3001/?access_token=$TOKEN',{headers:{Authorization:'Bearer $TOKEN'}});
ws.on('open',()=>ws.send(JSON.stringify({action:'get_login_info',echo:'x'})));
ws.on('message',d=>{const j=JSON.parse(d.toString()); if(j.echo==='x'){console.log(j.data?('在线 '+j.data.nickname+'('+j.data.user_id+')'):'未登录'); process.exit(0);}});
ws.on('error',e=>{console.log('WS_ERR '+e.message);process.exit(1)});
setTimeout(()=>{console.log('超时(未登录)');process.exit(2)},8000);
" 2>&1 | tail -1
  printf '  DSH host    : '; tmux has-session -t dsh 2>/dev/null && echo 'running' || c_r 'DOWN'
  printf '  看门狗      : '; tmux has-session -t alert 2>/dev/null && echo 'running' || c_r 'DOWN'
  if [ -f "$HOST_LOG" ]; then
    local smin=$(( ( $(date +%s) - $(stat -c %Y "$HOST_LOG") ) / 60 ))
    printf '  入站静默    : %s 分钟' "$smin"
    if [ "$smin" -ge 45 ]; then c_r '   <-- ⚠️ 疑似哑巴故障！按 2 修'; 
    elif [ "$smin" -ge 20 ]; then c_y '   <-- 偏久，留意';
    else c_g '   (正常)'; fi
  fi
  echo
  c_h "  ---- 僵尸连接（哑巴故障的指纹）----"
  local zw=$(ss -tnp 2>/dev/null | grep qq | grep -c 'CLOSE-WAIT')
  if [ "$zw" -gt 0 ]; then
    c_r "  ⚠️ 发现 $zw 条 CLOSE-WAIT 僵尸连接："
    ss -tnp 2>/dev/null | grep qq | grep 'CLOSE-WAIT' | sed 's/^/    /'
  else
    c_g "  无"
  fi
  echo
  c_h "  ---- 看门狗最近 5 条 ----"
  tail -5 "$ALERT_LOG" 2>/dev/null | sed 's/^/  /'
  echo
  c_y "  最终判据：用手机给璐微发一条 ping，看有没有 pong。"
}

do_fix_mute() {
  c_y "== 修「哑巴故障」：重启 NapCat 重建消息通道 =="
  c_y "   （这会需要重新扫码，请准备手机）"
  read -r -p "   确认执行？(y/N) " a
  [[ "$a" =~ ^[Yy]$ ]] || { echo "   已取消"; return; }
  bash /home/student/show-qr.sh 2>&1 | tail -3
  echo
  c_g "   NapCat 已重启。下面是当前登录二维码："
  do_qr
}

do_fix_login() {
  c_y "== 修「登录态失效」：重新扫码 =="
  bash /home/student/show-qr.sh 2>&1 | tail -3
  echo
  do_qr
}

do_qr() {
  local f="$NR/cache/qrcode.png"
  if [ ! -f "$f" ]; then c_r "  二维码文件不存在：$f"; return; fi
  c_h "===== 当前登录二维码（生成于 $(stat -c %y "$f" | cut -d. -f1)）====="
  c_y "  二维码约 2 分钟一换。用手机 QQ 扫码后在手机上点「确认登录」。"
  c_y "  扫码后请确认手机上那个号已退出登录（否则容器收不到消息）。"
  echo
  # 把 PNG 直接输出到终端，交给支持图形协议的终端显示；纯文本终端则给解码 URL
  echo "  解码 URL（复制到二维码生成网站）："
  tmux capture-pane -p -S -400 -t napcat 2>/dev/null | grep -a '解码URL' | tail -1 | sed 's/^/    /'
  echo
  echo "  若你的终端支持图片显示，可查看：$f"
  echo "  或在本机 Windows 上执行（PowerShell）："
  echo "    ssh lab812 'base64 -w0 $f' | %{ [IO.File]::WriteAllBytes(\"\$env:USERPROFILE\\Desktop\\qr-luwei.png\", [Convert]::FromBase64String(\$_)) }"
}

do_logs() {
  c_h "===== 看门狗日志（25 条）====="
  tail -25 "$ALERT_LOG" 2>/dev/null | sed 's/^/  /'
  echo
  c_h "===== host 日志（15 条，route = 消息真进了 agent）====="
  tail -15 "$HOST_LOG" 2>/dev/null | cut -c1-160 | sed 's/^/  /'
  echo
  c_h "===== NapCat 终端最近 20 行 ====="
  tmux capture-pane -p -S -40 -t napcat 2>/dev/null | tail -20 | sed 's/^/  /'
}

do_ping() {
  c_y "== 从容器侧给 $OPERATOR_QQ 发一条测试消息 =="
  node -e "
const WebSocket=require('$NR/node_modules/ws');
const T='$TOKEN';
const ws=new WebSocket('ws://127.0.0.1:3001/?access_token='+T,{headers:{Authorization:'Bearer '+T}});
ws.on('open',()=>ws.send(JSON.stringify({action:'send_private_msg',params:{user_id:$OPERATOR_QQ,message:'[控制台] 测试消息 '+(new Date()).toTimeString().slice(0,8)},echo:'s'})));
ws.on('message',d=>{const j=JSON.parse(d.toString()); if(j.echo==='s'){
  const mid=j.data&&j.data.message_id;
  console.log('  status='+j.status+' retcode='+j.retcode+' message_id='+JSON.stringify(mid));
  console.log(mid!=null?'  ✅ 发送成功（有 message_id）':'  ❌ 发送失败（message_id 为空）');
  if(j.wording) console.log('  wording='+String(j.wording).slice(0,120));
  process.exit(0);}});
ws.on('error',e=>{console.log('  ERR '+e.message);process.exit(1)});
setTimeout(()=>{console.log('  超时');process.exit(2)},10000);
" 2>&1
}

do_inbound() {
  c_h "===== 监听 30 秒内的入站事件（请现在用手机发一条消息）====="
  node -e "
const WebSocket=require('$NR/node_modules/ws');
const T='$TOKEN';
const ws=new WebSocket('ws://127.0.0.1:3001/?access_token='+T,{headers:{Authorization:'Bearer '+T}});
let n=0;
ws.on('open',()=>console.log('  已连接，等待事件…'));
ws.on('message',d=>{const j=JSON.parse(d.toString()); if(j.echo) return;
  if(j.post_type==='message'){n++; console.log('  ✓ 收到消息事件: '+(j.raw_message||'').slice(0,60));}
  else console.log('  [事件] '+j.post_type+' / '+(j.meta_event_type||j.notice_type||''));});
ws.on('error',e=>console.log('  ERR '+e.message));
setTimeout(()=>{console.log(n>0?('  ✅ 入站正常（收到 '+n+' 条消息）'):'  ❌ 30 秒内未收到任何消息事件 —— 入站可能已死');process.exit(0)},30000);
" 2>&1
}

do_restart_host() {
  c_y "== 安全重启 DSH host（修 host 侧问题；修不了哑巴故障）=="
  bash /home/student/restart-luwei.sh 2>&1 | tail -5
}

do_start_all() {
  c_y "== 幂等拉起整条链路 =="
  bash /home/student/start-luwei.sh 2>&1 | tail -15
}

do_help() {
  cat <<EOF
璐微控制台 — 可用动作
  status          状态总览（含入站静默 + 僵尸连接检测）
  fix-mute        修哑巴故障（重启 NapCat，需扫码）★最常用
  fix-login       修登录态失效（重新扫码）
  qr              显示当前登录二维码
  logs            看门狗 / host / NapCat 日志
  ping            从容器侧发一条测试消息给你
  inbound         监听 30 秒，验证入站是否真的通
  restart-host    安全重启 DSH host
  start-all       幂等拉起整条链路
  help            本帮助
  quit            退出
EOF
}

do_menu() {
  echo
  c_g "  ╔══════════════════════════════════════════╗"
  c_g "  ║        璐 微 远 程 控 制 台               ║"
  c_g "  ╚══════════════════════════════════════════╝"
  echo "   1) 状态总览（先看这个）"
  echo "   2) 修哑巴故障（重启 NapCat，需扫码）"
  echo "   3) 修登录态失效（重新扫码）"
  echo "   4) 显示登录二维码"
  echo "   5) 看日志"
  echo "   6) 发测试消息给我"
  echo "   7) 验证入站（30 秒监听）"
  echo "   8) 安全重启 host"
  echo "   9) 幂等拉起全链路"
  echo "   h) 帮助   q) 退出"
  echo
}

case "${1:-menu}" in
  status)       do_status ;;
  fix-mute)     do_fix_mute ;;
  fix-login)    do_fix_login ;;
  qr)           do_qr ;;
  logs)         do_logs ;;
  ping)         do_ping ;;
  inbound)      do_inbound ;;
  restart-host) do_restart_host ;;
  start-all)    do_start_all ;;
  help|--help)  do_help ;;
  menu)
    do_status
    while true; do
      do_menu
      read -r -p "  选择> " choice
      case "$choice" in
        1) do_status ;;
        2) do_fix_mute ;;
        3) do_fix_login ;;
        4) do_qr ;;
        5) do_logs ;;
        6) do_ping ;;
        7) do_inbound ;;
        8) do_restart_host ;;
        9) do_start_all ;;
        h|H) do_help ;;
        q|Q|"") c_g "  再见"; break ;;
        *) c_r "  无效选择" ;;
      esac
      echo
      read -r -p "  按回车继续…" _
    done
    ;;
  *) c_r "未知动作: $1"; echo; do_help ;;
esac
