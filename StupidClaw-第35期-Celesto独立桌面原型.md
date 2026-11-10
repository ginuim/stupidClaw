# 第 35 期 · Celesto 独立桌面原型

Veloce 和 Pi 会话运行在宿主机。可选工具 `celesto_bash` 在指定的本地 Linux 桌面执行命令，工作目录是 VM 内的 `/workspace`。通过它可以读写 VM 文件，也可以启动桌面应用。原有工具和任务制品继续使用 Veloce 的宿主机工作区。两边的文件需要显式传输。

## 准备桌面

在 Apple Silicon Mac 上，按 [Celesto 官方说明](https://github.com/CelestoAI/celesto) 安装 CLI 和 QEMU，再运行：

```sh
celesto doctor
celesto image pull linux-desktop --vmm qemu
celesto computer create --local --desktop --name veloce-desktop \
  --memory 3072 --width 1280 --height 720 --boot-timeout 90
celesto computer exec --local --timeout 300 veloce-desktop -- \
  sh -c 'command -v ffmpeg && command -v xdotool && dpkg -s fonts-noto-cjk >/dev/null 2>&1 || { apt-get update && apt-get install -y --no-install-recommends ffmpeg xdotool fonts-noto-cjk; }'
```

确认 `command -v celesto` 的输出，填入运行 Veloce 的环境：

```dotenv
STUPID_CELESTO_DESKTOP=veloce-desktop
STUPID_CELESTO_CLI=/absolute/path/to/celesto
```

重启 Veloce。登录任务台后，点击右侧悬浮的 **Agent 桌面** 卡片展开，也可从顶部的显示器按钮或「屏幕」页进入。可以给 Pi 发消息：「用 `celesto_bash` 在 `/workspace` 写一份 hello.txt，然后读取它。」支持预览的实例显示悬浮入口，「屏幕」页会根据所连接的实例显示实际状态。

## 中文字体

桌面截图由 Linux 客体内的应用绘制。若中文显示为方块，在客体安装 `fonts-noto-cjk` 后运行 `fc-cache -f`。用 `fc-match 'sans-serif:lang=zh-cn'` 检查字体回退。已经打开的应用如果还显示方块，在桌面操作中重启 Chromium，或重新打开相应应用。若镜像里的 Debian HTTP 软件源无法访问，可用 Debian HTTPS 软件源完成安装。

## 画面与权限

打开弹窗后，Veloce 用 FFmpeg 读取 VM 的 X11 桌面 `:99`，把单帧压成宽度不超过 1280 像素的 JPEG。上一帧返回后等待两秒再取下一帧。关闭弹窗后，宽屏悬浮卡片约每八秒更新缩略图，窄屏入口收成按钮并停止刷新。切到后台时暂停刷新。局域网和远程任务台使用同一个 Bearer 鉴权接口，远程帧走现有 WebRTC DataChannel。此模式适合观察任务进度。Celesto 自己的 Viewer 可用 `celesto computer open veloce-desktop` 在宿主机打开。

桌面默认供这台 Veloce 实例的已授权用户共享。桌面预览要求 VM 已运行。保持 VM 独立时，创建桌面不需要挂载宿主目录，也无需给 VM 提供模型密钥。

Veloce 通过 `celesto computer info` 取得本机 SSH 端口，使用 Celesto 生成的密钥连接，再以 VM 的 `agent` 用户执行命令和截帧。运行 Veloce 的用户需要能读取这个密钥。默认位置是 `~/.celesto/keys/id_ed25519`，也可用 `STUPID_CELESTO_SSH_KEY` 指定。OpenSSH 首次连接会登记 VM 的主机指纹。重建同名 VM 后，需要确认新指纹再清理旧记录。

## 键鼠接管

点击悬浮卡片的右上箭头展开桌面，再点 **接管 Agent 桌面**。点击画面后，鼠标点击、双击、拖动、滚轮、普通键和组合键经原有鉴权通道转发，由 VM 内的 `xdotool` 执行。接管时加快截帧，画面仍按 JPEG 帧刷新。右下箭头收起窗口，**交还控制** 或 Shift + Esc 可以在窗口内交还。

同一时间只有一个客户端能持有接管权。页面隐藏或关闭时主动交还，连接中断时租约在最后一次续期后约 15 秒到期。正在执行的 `celesto_bash` 结束后才可接管，接管期间暂停新调用。直接在 VM 中运行的独立进程不受此租约控制。

## 桌面操作

展开桌面后，更新时间和操作提示显示在同一行。点击右上角的三点按钮打开 **桌面操作** 菜单，可以手动刷新截图、重启 Celesto 的 Chromium、重启 Openbox 窗口管理器。两种重启都需要确认，其他客户端正在接管或 Agent 正在执行桌面命令时会拒绝重启。窗口管理器重启仅重新加载窗口管理，不会重启虚拟机。

## 停止和恢复

在实测的 Celesto 0.1.13 上，`computer stop` 后再运行 `computer start` 会恢复磁盘和 SSH，但不会重启图形会话。若状态显示运行中而预览提示无法截帧，可在已有 VM 里启动 Celesto 镜像自带的桌面会话：

```sh
celesto computer exec --local --timeout 45 veloce-desktop -- \
  /usr/local/bin/celesto-browser-session start computer 1280 720 9222 6080 \
  /home/agent/.veloce-browser /home/agent/Downloads 0 1 /home/agent/.veloce-desktop-artifacts
```

这个恢复命令针对上述镜像版本，应在桌面会话未运行时执行。

## 验收

1. 用 `celesto_bash` 写入并读回 VM 中的测试文件。
2. 打开预览并启动一个图形窗口，确认画面刷新后可以看到它。
3. 关闭预览，停止再启动同一实例，确认测试文件仍存在。
4. 用手机蜂窝网登录远程任务台，验证桌面预览及普通任务操作。

## 公网发布验收

公网中继提供任务台页面，Mac 上的 Veloce 主机通过 launchd 常驻，并注册到独立实例。登录网站账号后，用该主机的实例访问密钥连接，点击右侧的悬浮桌面入口。公网浏览器已验证真实 1280×720 帧通过 WebRTC P2P 显示并刷新。手机蜂窝网络和 TURN 回退仍待验收。
