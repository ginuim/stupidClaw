#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "Usage: $0 <staging-directory>" >&2
  exit 2
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root so systemd can enforce the memory limit." >&2
  exit 1
fi
stage="$(cd "$1" && pwd -P)"
if [ "$stage" = "$(realpath -m /opt/veloce)" ]; then
  echo "Install into a separate staging directory, not the running deployment." >&2
  exit 1
fi
test -f "$stage/package.json"
test -f "$stage/pnpm-lock.yaml"
pnpm_bin="$(command -v pnpm)"
# Limit the entire process group, including child processes. A failed or timed-out
# install leaves the running service untouched.
systemd-run --quiet --wait --pipe --collect \
  -p "WorkingDirectory=$stage" \
  -p MemoryHigh=96M -p MemoryMax=128M -p MemorySwapMax=0 \
  -p RuntimeMaxSec=600 \
  /usr/bin/env NODE_OPTIONS=--max-old-space-size=64 \
  "$pnpm_bin" install --prod --frozen-lockfile --network-concurrency=1 --child-concurrency=1
