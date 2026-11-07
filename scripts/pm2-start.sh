#!/bin/zsh
# PM2 启动包装：切到脚本所在的仓库目录，然后用 tsx 直接跑 TypeScript 入口。
#
# 单实例锁不在这里处理——src/index.ts 会自己识别「PID 已死」的残留锁并清理，
# 这样无论从 pm2、pnpm dev 还是命令行启动，行为都一致，也不会因为
# --config 指定的实例数据目录不同而误判到别的实例的锁。

set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1

NODE_BIN="$(command -v node)"
NODE_BIN="${NODE_BIN:-/usr/local/bin/node}"

echo "[pm2-start] cwd=$ROOT"
echo "[pm2-start] $NODE_BIN --import tsx src/index.ts $*"

# 透传 pm2 args（如 --config /path/to/instance.env）
exec "$NODE_BIN" --import tsx src/index.ts "$@"
