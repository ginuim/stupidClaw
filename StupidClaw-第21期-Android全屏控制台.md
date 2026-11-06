# 第 21 期：把控制台装进 Android

浏览器里反复打开控制台不方便，本期增加一个独立的原生 Android WebView 外壳。App 不运行 Agent，也不内置密钥；现有任务台、登录及 WebRTC 连接逻辑继续由服务器页面提供。

## 构建与安装

客户端名称为 `veloce`，包名为 `com.reaidea.veloce`，启动图标复用控制台现有的紫底白色斜体 `v`（将 Georgia Italic 字形转换为矢量路径）。

工程位于 `android/`，使用 Java 和系统 WebView，无第三方 UI 依赖。需要 JDK 17 或更高、Android SDK 35，支持 Android 8.0 及以上。

```bash
cd android
# 在 local.properties 中设置 sdk.dir，或者设置 ANDROID_HOME
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

也可以直接用 Android Studio 打开 `android/`。首次构建需要下载 Gradle 与 Android Gradle Plugin。Debug APK 用于本机安装测试；正式分发需要自行配置稳定的 release 签名。

## 使用

首次启动填写现有控制台的完整地址，例如 `https://你的控制台域名`，连接后在网页内填写访问密钥。App 保存服务地址；网页通过自己的本地存储保持登录。可以使用部署好的公网 relay，也可以直接连接本机任务台。

局域网直连示例：`http://192.168.1.100:8788`。手机与电脑须互通，服务需监听局域网地址并允许对应端口；手机上的 localhost 指手机自身。HTTP 用于可信局域网，公网使用 HTTPS。WebRTC 是否可用仍取决于服务端、TURN 和网络配置。

启动即进入沉浸模式，隐藏状态栏和系统导航栏；从边缘滑动可临时唤出系统栏。右上角 `⋮` 可以刷新、更改地址、切换横屏或清除登录数据。默认跟随系统旋转，横屏操作可以锁定为横屏。切换方向不会重建页面。

返回键先退出网页全屏，再回退网页历史；首页返回会确认退出。系统文件选择器承接网页的文件上传，取消时释放回调。网络加载失败提供重试及修改地址入口。App 保持屏幕常亮，适合持续操作控制台；离开 App 后不保证 WebRTC 后台保活。

## 实现边界

`MainActivity.java` 负责 WebView、原生菜单、沉浸显示、文件选择与网页全屏。JavaScript 与 DOM storage 是现有控制台必需功能。没有 JavaScript 原生桥接，禁用 file/content 直接读取，拒绝 HTTPS 页面混入 HTTP 内容，TLS 错误沿用系统拒绝行为。同源导航留在 App，其他 HTTP(S) 链接交给外部应用；不接收任意自定义协议。App 不申请麦克风、相机或广泛存储权限。

登录数据属于 WebView 的应用私有数据，云备份和设备迁移排除这些数据。“清除登录数据”会清除此 App 下所有控制台的 cookie 与网页存储。不要在地址里放访问密钥。

## 验证

`./gradlew assembleDebug lintDebug` 用于构建和 Android 静态检查。真机还需验收实际服务地址登录、输入法弹出、横竖屏、文件上传、网页全屏和远程控制；APK 构建成功不能代替这些网络及交互验收。

WebView 全屏与文件选择遵循 [Android WebChromeClient 文档](https://developer.android.com/reference/android/webkit/WebChromeClient)。

### 会话入口

新建会话统一使用会话列表右侧的紫色「新建」按钮；顶部和新对话空状态不再重复提供按钮。空会话直接在下方输入即可开始。
