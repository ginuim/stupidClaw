package com.reaidea.veloce;

import android.app.*;
import android.content.*;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Bundle;
import android.view.*;
import android.webkit.*;
import android.widget.*;

/** Thin console host: authentication and WebRTC stay in the existing web app. */
public final class MainActivity extends Activity {
    private WebView web;
    private android.widget.FrameLayout root;
    private ProgressBar progress;
    private View customView;
    private WebChromeClient.CustomViewCallback customCallback;
    private ValueCallback<Uri[]> fileCallback;
    private String server;
    private boolean landscape;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        root.addView(progress, new FrameLayout.LayoutParams(-1, dp(3), Gravity.TOP));
        Button menu = new Button(this);
        menu.setText("⋮");
        menu.setContentDescription("控制台菜单");
        menu.setAlpha(.7f);
        FrameLayout.LayoutParams mp = new FrameLayout.LayoutParams(dp(44), dp(44), Gravity.TOP | Gravity.END);
        mp.topMargin = dp(8); mp.rightMargin = dp(8);
        root.addView(menu, mp);
        menu.setOnClickListener(v -> showMenu(menu));
        setContentView(root);
        // Fit cutouts and resize for the keyboard, while hiding only the system bars.
        if (android.os.Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(true);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        CookieManager.getInstance().setAcceptCookie(true);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (sameOrigin(url)) return false;
                if ("https".equals(url.getScheme()) || "http".equals(url.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, url)); }
                    catch (ActivityNotFoundException e) { toast("没有可打开链接的应用"); }
                }
                return true;
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) new AlertDialog.Builder(MainActivity.this)
                    .setTitle("无法连接控制台").setMessage("检查服务是否启动、手机网络和服务地址。")
                    .setPositiveButton("重试", (d, w) -> web.loadUrl(server))
                    .setNeutralButton("修改地址", (d, w) -> editServer()).setNegativeButton("关闭", null).show();
            }
            @Override public void onPageFinished(WebView view, String url) { CookieManager.getInstance().flush(); }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView view, int value) {
                progress.setProgress(value); progress.setVisibility(value == 100 ? View.GONE : View.VISIBLE);
            }
            @Override public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) { callback.onCustomViewHidden(); return; }
                customView = view; customCallback = callback;
                root.addView(view, new FrameLayout.LayoutParams(-1, -1)); immersive();
            }
            @Override public void onHideCustomView() { hideCustomView(); }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try { startActivityForResult(params.createIntent(), 10); }
                catch (ActivityNotFoundException e) { fileCallback.onReceiveValue(null); fileCallback = null; toast("没有可用的文件选择器"); }
                return true;
            }
        });
        server = getPreferences(0).getString("server", "");
        if (server.isEmpty()) editServer();
        else if (state == null || web.restoreState(state) == null) web.loadUrl(server);
        immersive();
    }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void toast(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }
    private boolean sameOrigin(Uri uri) {
        Uri base = Uri.parse(server);
        return java.util.Objects.equals(base.getScheme(), uri.getScheme())
            && java.util.Objects.equals(base.getHost(), uri.getHost()) && port(base) == port(uri);
    }
    private int port(Uri uri) { return uri.getPort() != -1 ? uri.getPort() : ("https".equals(uri.getScheme()) ? 443 : 80); }
    private void editServer() {
        EditText input = new EditText(this);
        input.setSingleLine(true); input.setInputType(17);
        input.setHint("https://你的控制台地址"); input.setText(server);
        LinearLayout box = new LinearLayout(this); box.setPadding(dp(24), dp(8), dp(24), 0); box.addView(input, new LinearLayout.LayoutParams(-1, -2));
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("连接 veloce 控制台")
            .setMessage("输入现有控制台的完整地址；局域网可用 HTTP。访问密钥仍在控制台中填写。")
            .setView(box).setPositiveButton("连接", null).setNegativeButton("取消", null).create();
        dialog.setOnShowListener(d -> dialog.getButton(-1).setOnClickListener(v -> {
            String value = input.getText().toString().trim();
            Uri uri = Uri.parse(value);
            if (!("https".equals(uri.getScheme()) || "http".equals(uri.getScheme())) || uri.getHost() == null || uri.getUserInfo() != null) {
                input.setError("请输入完整的 HTTP / HTTPS 地址"); return;
            }
            server = value;
            getPreferences(0).edit().putString("server", server).apply();
            web.clearHistory(); web.loadUrl(server); dialog.dismiss();
        }));
        dialog.show();
    }
    private void showMenu(View anchor) {
        PopupMenu popup = new PopupMenu(this, anchor);
        popup.getMenu().add(0, 1, 0, "刷新控制台");
        popup.getMenu().add(0, 2, 1, "修改服务地址");
        popup.getMenu().add(0, 3, 2, landscape ? "自动旋转" : "横屏操作");
        popup.getMenu().add(0, 4, 3, "清除登录数据");
        popup.setOnMenuItemClickListener(item -> {
            switch (item.getItemId()) {
                case 1: web.reload(); break;
                case 2: editServer(); break;
                case 3: landscape = !landscape; setRequestedOrientation(landscape ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED); break;
                case 4: new AlertDialog.Builder(this).setMessage("清除所有控制台的登录数据？")
                    .setNegativeButton("取消", null).setPositiveButton("清除", (d, w) -> {
                        WebStorage.getInstance().deleteAllData();
                        CookieManager.getInstance().removeAllCookies(done -> { CookieManager.getInstance().flush(); web.clearCache(true); web.loadUrl(server); });
                    }).show(); break;
            }
            return true;
        }); popup.show();
    }
    private void hideCustomView() {
        if (customView == null) return;
        root.removeView(customView); customView = null;
        WebChromeClient.CustomViewCallback cb = customCallback; customCallback = null;
        cb.onCustomViewHidden(); immersive();
    }
    private void immersive() {
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.systemBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
    }
    @Override public void onWindowFocusChanged(boolean focus) { super.onWindowFocusChanged(focus); if (focus) immersive(); }
    @Override public void onBackPressed() {
        if (customView != null) hideCustomView();
        else if (web.canGoBack()) web.goBack();
        else new AlertDialog.Builder(this).setMessage("退出控制台？").setNegativeButton("取消", null).setPositiveButton("退出", (d, w) -> finish()).show();
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == 10 && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data)); fileCallback = null;
        }
    }
    @Override protected void onSaveInstanceState(Bundle state) { super.onSaveInstanceState(state); web.saveState(state); }
    @Override protected void onDestroy() {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        root.removeAllViews(); web.destroy(); super.onDestroy();
    }
}
