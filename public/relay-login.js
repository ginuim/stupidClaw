(() => {
  const form = document.getElementById("accountForm");
  const button = document.getElementById("submit");
  const error = document.getElementById("error");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true; button.textContent = "正在登录…"; error.textContent = "";
    try {
      const response = await fetch("/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: form.elements.username.value, password: form.elements.password.value })
      });
      if (!response.ok) throw new Error(response.status === 429 ? "尝试次数过多，请稍后再试。" : "账号或密码不正确。");
      location.replace("/tasks");
    } catch (failure) {
      error.textContent = failure.message || "暂时无法登录，请检查网络。";
      button.disabled = false; button.textContent = "登录 →";
    }
  });
})();
