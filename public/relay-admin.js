(() => {
  const $ = (id) => document.getElementById(id);
  const userForm = $("userForm"), instanceForm = $("instanceForm");
  let state, busy = false;
  const status = (text) => { $("status").textContent = text; };
  async function request(input) {
    const response = await fetch("/auth/admin", input ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) } : {});
    if (response.status === 401) { location.replace("/login"); throw new Error("请重新登录。"); }
    if (!response.ok) throw new Error((await response.text()) || "没有管理权限。");
    return response.json();
  }
  function selectUser(user) {
    userForm.reset();
    for (const key of ["username", "displayName"]) userForm.elements[key].value = user?.[key] || "";
    userForm.elements.originalUsername.value = user?.username || "";
    userForm.elements.disabled.checked = Boolean(user?.disabled);
    userForm.querySelectorAll('[name="scope"]').forEach((box) => { box.checked = user?.instances.includes(box.value) || false; });
  }
  function selectInstance(instance) {
    instanceForm.reset(); instanceForm.elements.name.value = instance?.name || "";
    instanceForm.elements.name.readOnly = Boolean(instance);
    instanceForm.elements.token.value = instance?.token || "";
    instanceForm.elements.token.type = "password"; $("reveal").textContent = "显示密钥";
  }
  function render() {
    for (const id of ["users", "instances", "scopes"]) $(id).replaceChildren();
    for (const user of state.users) {
      const button = document.createElement("button"); button.type = "button";
      button.textContent = user.username + (user.username === state.admin ? " · 管理员" : user.disabled ? " · 已禁用" : "");
      button.onclick = () => { if (user.username === state.admin) { status("管理员请返回控制面板修改自己的密码。"); return; } selectUser(user); };
      $("users").append(button);
    }
    for (const instance of state.instances) {
      const button = document.createElement("button"); button.type = "button"; button.textContent = instance.name;
      button.onclick = () => selectInstance(instance); $("instances").append(button);
      const label = document.createElement("label"), box = document.createElement("input"); box.type = "checkbox"; box.name = "scope"; box.value = instance.name;
      label.append(box, document.createTextNode(" " + instance.name)); $("scopes").append(label);
    }
  }
  async function save(input) {
    if (busy) return false; busy = true;
    document.querySelectorAll("button").forEach((button) => { button.disabled = true; });
    status("正在保存…");
    try { state = await request(input); render(); selectUser(); selectInstance(); status("已保存，立即生效。"); return true; }
    catch (error) { status(error.message); return false; }
    finally { busy = false; document.querySelectorAll("button").forEach((button) => { button.disabled = false; }); }
  }
  userForm.onsubmit = (event) => { event.preventDefault(); const data = Object.fromEntries(new FormData(userForm)); void save({ ...data, action: "saveUser", disabled: userForm.elements.disabled.checked, instances: [...userForm.querySelectorAll('[name="scope"]:checked')].map((box) => box.value) }); };
  instanceForm.onsubmit = async (event) => {
    event.preventDefault(); const data = Object.fromEntries(new FormData(instanceForm));
    const existing = state.instances.find((instance) => instance.name === data.name);
    if (existing && existing.token !== data.token && !confirm("更换密钥会断开这个实例的连接，确定保存？")) return;
    if (!await save({ ...data, action: "saveInstance" })) return;
    const saved = state.instances.find((instance) => instance.name === data.name); if (saved) selectInstance(saved);
  };
  $("newUser").onclick = () => selectUser(); $("newInstance").onclick = () => selectInstance();
  $("generate").onclick = () => { instanceForm.elements.token.value = [...crypto.getRandomValues(new Uint8Array(32))].map((n) => n.toString(16).padStart(2, "0")).join(""); status("新密钥已生成，点击保存实例后生效。"); };
  $("reveal").onclick = () => { const field = instanceForm.elements.token; field.type = field.type === "password" ? "text" : "password"; $("reveal").textContent = field.type === "password" ? "显示密钥" : "隐藏密钥"; };
  $("deleteUser").onclick = () => { const username = userForm.elements.originalUsername.value; if (username && confirm("确定删除用户 " + username + "？")) void save({ action: "deleteUser", username }); };
  $("deleteInstance").onclick = () => { const name = instanceForm.elements.name.value; if (name && confirm("确定删除实例 " + name + " 并断开连接？")) void save({ action: "deleteInstance", name }); };
  request().then((data) => { state = data; render(); }).catch((error) => status(error.message));
})();
