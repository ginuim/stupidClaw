import { randomBytes } from "node:crypto";
import { hashRelayPassword, mutateRelayUsers, type RelayUsersFile } from "./relay-users.js";

export async function manageRelay(file: string, input: any, actor: string) {
  const passwordHash = input.password ? await hashRelayPassword(input.password) : undefined;
  let generated: string | undefined;
  const data = await mutateRelayUsers(file, (data) => {
    if (data.admin !== actor) throw new Error("仅管理员可执行此操作。");
    if (input.action === "saveUser") {
      const name = input.username;
      const oldName = input.originalUsername || name;
      if (typeof name !== "string" || name === data.admin || oldName === data.admin) throw new Error("管理员账号请使用修改密码功能维护。");
      const existing = Object.hasOwn(data.users, oldName) ? data.users[oldName] : undefined;
      if (oldName !== name && Object.hasOwn(data.users, name)) throw new Error("账号已存在。");
      if (!existing && !passwordHash) throw new Error("新用户需要设置密码。");
      if (!Array.isArray(input.instances)) throw new Error("请选择实例权限。");
      delete data.users[oldName];
      data.users = { ...data.users, [name]: { passwordHash: passwordHash || existing!.passwordHash, instances: input.instances, displayName: input.displayName || "", disabled: input.disabled === true } };
    } else if (input.action === "deleteUser") {
      if (input.username === data.admin) throw new Error("不能删除唯一管理员。");
      delete data.users[input.username];
    } else if (input.action === "saveInstance") {
      generated = input.token || randomBytes(32).toString("hex");
      data.instances = { ...data.instances, [input.name]: generated! };
    } else if (input.action === "deleteInstance") {
      if (!data.instances || !Object.hasOwn(data.instances, input.name)) throw new Error("实例不存在。");
      delete data.instances[input.name];
      for (const user of Object.values(data.users)) user.instances = user.instances.filter((id) => id !== input.name);
    } else throw new Error("未知管理操作。");
  });
  return { data, generated };
}
export function relayAdminView(data: RelayUsersFile) {
  return { admin: data.admin, users: Object.entries(data.users).map(([username, user]) => ({ username, displayName: user.displayName || "", disabled: user.disabled || false, instances: user.instances })), instances: Object.entries(data.instances || {}).map(([name, token]) => ({ name, token })) };
}
