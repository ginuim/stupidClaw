import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export interface RelayUser { passwordHash: string; instances: string[]; displayName?: string; disabled?: boolean }
export interface RelayUsersFile { version: 1; admin?: string; instances?: Record<string, string>; users: Record<string, RelayUser> }
const usernamePattern = /^[a-zA-Z0-9_.@-]{1,64}$/;
const hashPattern = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/;
function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key)));
}
export async function hashRelayPassword(password: string) {
  if (password.length < 16 || password.length > 1024) throw new Error("密码需要 16 到 1024 个字符。");
  const salt = randomBytes(16).toString("hex");
  return `scrypt$${salt}$${(await derive(password, salt)).toString("hex")}`;
}
// Unknown users incur the same password derivation as known users.
export async function verifyRelayPassword(password: string, hash?: string) {
  const match = hashPattern.exec(hash || "");
  const key = await derive(password, match?.[1] ?? "0".repeat(32));
  return timingSafeEqual(key, Buffer.from(match?.[2] ?? "0".repeat(128), "hex")) && Boolean(match);
}
export function parseRelayUsers(value: unknown): RelayUsersFile {
  const data = value as RelayUsersFile;
  if (!data || data.version !== 1 || !data.users || typeof data.users !== "object" || Array.isArray(data.users)) throw new Error("用户 JSON 需要 version: 1 和 users 对象。");
  const entries = Object.entries(data.users);
  if (entries.length > 1000 || entries.some(([name, user]) => !usernamePattern.test(name) || !user || typeof user.passwordHash !== "string" || !hashPattern.test(user.passwordHash) || !Array.isArray(user.instances) || user.instances.some((id) => typeof id !== "string" || !id || id.length > 128))) throw new Error("用户 JSON 中的账号、密码哈希或实例权限无效。");
  if (data.admin !== undefined && (typeof data.admin !== "string" || !Object.hasOwn(data.users, data.admin))) throw new Error("管理员必须指向唯一的现有账号。");
  if (entries.some(([, user]) => (user.displayName !== undefined && (typeof user.displayName !== "string" || user.displayName.length > 100)) || (user.disabled !== undefined && typeof user.disabled !== "boolean"))) throw new Error("用户信息无效。");
  if (data.admin && data.users[data.admin].disabled) throw new Error("不能禁用管理员。");
  if (data.instances !== undefined) {
    const keys = Object.entries(data.instances);
    if (typeof data.instances !== "object" || Array.isArray(data.instances) || keys.length > 100 || keys.some(([id, token]) => !usernamePattern.test(id) || typeof token !== "string" || token.length < 16 || /\s/.test(token)) || new Set(keys.map(([, token]) => token)).size !== keys.length) throw new Error("实例名称或密钥无效/重复。");
    if (entries.some(([, user]) => user.instances.some((id) => !Object.hasOwn(data.instances!, id)))) throw new Error("用户引用了未配置的实例。");
  }
  return data;
}
export async function readRelayUsers(file: string) {
  const stat = await fs.stat(file);
  if (stat.size > 1024 * 1024) throw new Error("用户 JSON 不得超过 1MB。");
  return parseRelayUsers(JSON.parse(await fs.readFile(file, "utf8")));
}
export async function mutateRelayUsers(file: string, change: (data: RelayUsersFile) => void) {
  file = path.resolve(file);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = await fs.open(file + ".lock", "wx", 0o600);
  const temp = file + "." + randomBytes(8).toString("hex") + ".tmp";
  try {
    let data: RelayUsersFile;
    try { data = await readRelayUsers(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; data = { version: 1, users: {} }; }
    change(data);
    if (!data.admin && Object.keys(data.users).length) data.admin = Object.keys(data.users)[0];
    parseRelayUsers(data);
    await fs.writeFile(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await fs.rename(temp, file);
    return data;
  } finally {
    await fs.rm(temp, { force: true }); await lock.close(); await fs.rm(file + ".lock", { force: true });
  }
}

export async function updateRelayUser(file: string, username: string, user: RelayUser | null, expectedHash?: string) {
  if (!usernamePattern.test(username)) throw new Error("账号格式无效。");
  const data = await mutateRelayUsers(file, (data) => {
    if (expectedHash) {
      if (!Object.hasOwn(data.users, username) || data.users[username].passwordHash !== expectedHash) throw new Error("账号已变更，请重新登录后再试。");
      user = { ...data.users[username], passwordHash: user!.passwordHash };
    }
    if (data.admin === username && !user) throw new Error("不能删除管理员。");
    if (user) data.users = { ...data.users, [username]: user };
    else delete data.users[username];
  });
  return data.users[username];
}

export async function runRelayUserCommand(args: string[]) {
  const option = (name: string) => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
  const file = option("--users-file") || process.env.STUPID_RELAY_USERS_FILE;
  if (!file) throw new Error("请通过 --users-file 或 STUPID_RELAY_USERS_FILE 指定用户 JSON 文件。");
  const [action, username] = args;
  if (action === "list") {
    const data = await readRelayUsers(file);
    for (const [name, user] of Object.entries(data.users)) console.log(`${name}: ${user.instances.join(", ") || "无实例权限"}`);
  } else if (action === "set" && username) {
    const ids = option("--instances");
    if (!ids) throw new Error("请用 --instances work,personal 指定允许访问的实例名称。");
    const { password } = await import("@inquirer/prompts");
    const secret = await password({ message: "新密码（至少 16 字符）", mask: "*" });
    const confirmation = await password({ message: "再次输入密码", mask: "*" });
    if (secret !== confirmation) throw new Error("两次输入的密码不一致。");
    const instances = [...new Set(ids.split(",").map((id) => id.trim()).filter(Boolean))];
    if (!instances.length) throw new Error("至少需要一个实例权限。");
    await updateRelayUser(file, username, { passwordHash: await hashRelayPassword(secret), instances });
    console.log("用户已保存。重启 relay 以应用账号、密码和权限变更。");
  } else if (action === "remove" && username) {
    await updateRelayUser(file, username, null);
    console.log("用户已删除。重启 relay 以撤销其现有会话。");
  } else throw new Error("用法：relay-user set <账号> --instances work,personal | list | remove <账号> --users-file <文件>");
}
