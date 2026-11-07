#!/bin/zsh
# PM2 启动包装：先清理异常退出残留的单实例锁，再 exec 应用本体。
#
# 为什么需要：src/index.ts 用 .stupidClaw/polling.lock 做单实例保护，正常退出
# （SIGTERM/SIGINT）会删锁，但 kill -9、断电、pm2 强杀时锁会残留，下次启动会直接
# 报 "Another polling instance is already running" 然后被 pm2 反复重启。
# 这里只在锁里记录的 PID 已经不存在时才删锁，绝不抢活着的实例。

set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1

LOCK="$ROOT/.stupidClaw/polling.lock"
if [[ -f "$LOCK" ]]; then
  holder="$(tr -d '[:space:]' < "$LOCK" 2>/dev/null)"
  if [[ -n "$holder" ]] && kill -0 "$holder" 2>/dev/null; then
    echo "[pm2-start] polling.lock 仍被存活进程 $holder 持有，放弃启动"
    exit 1
  fi
  echo "[pm2-start] 清理残留锁（pid ${holder:-unknown} 已不存在）"
  rm -f "$LOCK"
fi

NODE_BIN="$(command -v node)"
NODE_BIN="${NODE_BIN:-/usr/local/bin/node}"

echo "[pm2-start] cwd=$ROOT"
echo "[pm2-start] $NODE_BIN --import tsx src/index.ts"

exec "$NODE_BIN" --import tsx src/index.ts
