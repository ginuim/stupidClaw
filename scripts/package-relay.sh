#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
pnpm install --frozen-lockfile
pnpm build
mkdir -p dist/deploy
# Source and lockfile allow the server to install Linux-native dependencies.
# Never ship local node_modules, .env, workspace data, or private keys.
tar --exclude='dist/deploy' -czf dist/deploy/veloce-relay.tar.gz dist public builtin-skills package.json pnpm-lock.yaml deploy/veloce scripts/install-relay-dependencies.sh
echo "Package: dist/deploy/veloce-relay.tar.gz"
