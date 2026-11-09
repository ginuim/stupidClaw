# StupidClaw 第 34 期 · 部署内存限制

relay 安装生产依赖时，在独立暂存目录执行部署包中的脚本。

```bash
sudo bash scripts/install-relay-dependencies.sh /opt/veloce-stage
```

脚本使用 systemd 限制整个安装进程组的内存，避免只限制 Node 堆而遗漏子进程。默认内存上限为 128 MiB，Node 堆上限为 64 MiB，并将下载和子进程并发数设为 1。安装最多运行 10 分钟。安装失败时保留暂存目录和正在运行的服务，检查日志后再处理。安装成功后再按服务器交接说明验证和切换。

本地开发机仍可用 `scripts/package-relay.sh` 构建部署包，包内包含上述安装脚本。
