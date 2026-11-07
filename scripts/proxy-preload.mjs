// 在应用模块加载前安装基于环境变量的代理 dispatcher。
//
// 背景：@earendil-works/pi-coding-agent 依赖 undici@8。该模块首次加载时会把默认
// Agent 写入全局 dispatcher（Symbol.for('undici.globalDispatcher.1')，经
// Dispatcher1Wrapper 镜像），覆盖 Node --use-env-proxy 创建的 EnvHttpProxyAgent，
// 导致之后所有 fetch（Telegram 轮询、模型请求）直连而不走代理。
//
// 所以这里先加载 SDK 自己那份 undici（触发它初始化），再把全局 dispatcher 换成
// 读环境变量的 EnvHttpProxyAgent。
//
// 用法（需先设置 HTTPS_PROXY/HTTP_PROXY，并把本机加入 NO_PROXY）：
//   NODE_OPTIONS="--import file://$PWD/scripts/proxy-preload.mjs" pnpm dev
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sdkDir = path.join(repoRoot, "node_modules", "@earendil-works", "pi-coding-agent");
const require = createRequire(import.meta.url);

// pnpm 的 node_modules 里 SDK 是软链，直接拿软链路径做 require.resolve 可能找不到
// 它那份 undici，所以按 realpath -> 软链路径 -> 顶层 -> .pnpm 虚拟目录依次尝试。
function findUndiciPath() {
  const bases = [];
  try {
    bases.push(fs.realpathSync(sdkDir));
  } catch {
    /* SDK 没装，走后面的兜底 */
  }
  bases.push(sdkDir, repoRoot);

  for (const base of bases) {
    for (const dir of [path.join(base, "dist"), base]) {
      try {
        return require.resolve("undici", { paths: [dir] });
      } catch {
        /* 继续找 */
      }
    }
  }

  const pnpmDir = path.join(repoRoot, "node_modules", ".pnpm");
  try {
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (!entry.startsWith("undici@")) continue;
      const candidate = path.join(pnpmDir, entry, "node_modules", "undici", "index.js");
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {
    /* 没有 .pnpm 目录 */
  }
  return null;
}

const undiciPath = findUndiciPath();

if (!undiciPath) {
  // 不要 throw：缺 undici 时让应用先跑起来（请求直连），别整个进程起不来。
  console.warn("[proxy-preload] 未找到 undici，跳过代理 dispatcher 注入，请求将直连");
} else {
  const undici = require(undiciPath);
  undici.setGlobalDispatcher(
    new undici.EnvHttpProxyAgent({ allowH2: false, proxyTunnel: true })
  );
  console.log(`[proxy-preload] 代理 dispatcher 已启用: ${undiciPath}`);
}
