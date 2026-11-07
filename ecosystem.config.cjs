// PM2 进程清单（pm2 start ecosystem.config.cjs）
//
// 多实例不再需要复制整个代码目录：数据目录由 STUPID_DATA_DIR 决定，
// 端口 / Bot Token / 网页端 Token 都来自各实例自己的 env 文件。
// 一个实例 = 一条 INSTANCES 配置 + 一份 env 文件 + 一个独立数据目录。

const path = require("node:path");

// 本地代理（crown-cli 监听），Telegram / 模型请求都走它
const PROXY = "http://127.0.0.1:1235";

// 主实例沿用仓库里的 .env 和 .stupidClaw；config 不填即默认读 <dir>/.env
const INSTANCES = [
  { name: "stupidclaw", dir: "/Users/ginuim/Workspace/apps/veloce_tao" },
  // 例：家人实例（env 文件里各自配 PORT / TELEGRAM_BOT_TOKEN / STUPID_IM_TOKEN /
  // STUPID_TASK_PORT / STUPID_DATA_DIR）
  // {
  //   name: "stupidclaw-family1",
  //   dir: "/Users/ginuim/Workspace/apps/veloce_tao",
  //   config: "/Users/ginuim/stupidclaw/instances/family1.env",
  // },
];

module.exports = {
  apps: INSTANCES.map(({ name, dir, config }) => ({
    name,
    cwd: dir,
    script: path.join(dir, "scripts/pm2-start.sh"),
    interpreter: "/bin/zsh",
    // 传给应用的参数；pm2-start.sh 会原样转发给 node
    args: config ? `--config ${config}` : "",
    // 崩溃/杀进程后自动拉起，指数退避避免热循环
    autorestart: true,
    exp_backoff_restart_delay: 1000,
    max_restarts: 0,
    // 给 SIGTERM 留时间走完 lock 清理
    kill_timeout: 8000,
    watch: false,
    time: true,
    env: {
      // 在应用模块加载前把 undici 的全局 dispatcher 换成走环境变量的代理
      NODE_OPTIONS: `--import file://${path.join(dir, "scripts/proxy-preload.mjs")}`,
      HTTPS_PROXY: PROXY,
      HTTP_PROXY: PROXY,
      NO_PROXY: "127.0.0.1,localhost",
    },
  })),
};
