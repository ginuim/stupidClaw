// PM2 进程清单（pm2 start ecosystem.config.cjs）
//
// 一个实例 = 一个独立目录（各自的 .env / .stupidClaw / PORT）。
// 现在只有主实例；以后给家人加实例时，把 veloce_tao 整个目录复制一份，
// 改那边的 .env（PORT、TELEGRAM_BOT_TOKEN、STUPID_IM_TOKEN、STUPID_TASK_PORT），
// 然后在下面 INSTANCES 里加一行即可，其余参数自动推导。

const path = require("node:path");

// 本地代理（crown-cli 监听），Telegram / 模型请求都走它
const PROXY = "http://127.0.0.1:1235";

const INSTANCES = [
  { name: "stupidclaw", dir: "/Users/ginuim/Workspace/apps/veloce_tao" },
  // 以后：
  // { name: "stupidclaw-family1", dir: "/Users/ginuim/Workspace/apps/veloce_tao_family1" },
  // { name: "stupidclaw-family2", dir: "/Users/ginuim/Workspace/apps/veloce_tao_family2" },
];

module.exports = {
  apps: INSTANCES.map(({ name, dir }) => ({
    name,
    cwd: dir,
    script: path.join(dir, "scripts/pm2-start.sh"),
    interpreter: "/bin/zsh",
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
