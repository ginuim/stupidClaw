// 在应用模块加载前安装基于环境变量的代理 dispatcher。
//
// 背景：@earendil-works/pi-coding-agent 依赖 undici@8。该模块首次加载时会把默认
// Agent 写入全局 dispatcher（Symbol.for('undici.globalDispatcher.1')，经
// Dispatcher1Wrapper 镜像），覆盖 Node --use-env-proxy 创建的 EnvHttpProxyAgent，
// 导致之后所有 fetch（Telegram 轮询、模型请求）直连而不走代理。
//
// 用法（需先设置 HTTPS_PROXY/HTTP_PROXY，并把本机加入 NO_PROXY）：
//   NODE_OPTIONS="--import file://$PWD/scripts/proxy-preload.mjs" pnpm dev
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sdkDist = path.join(
  repoRoot,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist"
);

const require = createRequire(import.meta.url);
const undiciPath = require.resolve("undici", { paths: [sdkDist] });
const undici = require(undiciPath);

undici.setGlobalDispatcher(
  new undici.EnvHttpProxyAgent({ allowH2: false, proxyTunnel: true })
);
