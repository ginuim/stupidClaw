use std::process::Stdio;
use std::sync::Arc;
use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, Runtime, State,
};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

// ─── 配置结构体 ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProviderConfig {
    pub id: String,
    pub provider_value: String,
    pub api_key: String,
    #[serde(default)]
    pub base_url: String,
    pub selected_model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConfig {
    #[serde(default = "default_port")]
    pub port: String,
    #[serde(default = "default_im_token")]
    pub stupid_im_token: String,
    #[serde(default)]
    pub telegram_bot_token: String,
    #[serde(default)]
    pub debug_engine: bool,
    #[serde(default)]
    pub debug_prompt: bool,
    #[serde(default)]
    pub providers: Vec<UserProviderConfig>,
    #[serde(default)]
    pub active_provider_id: Option<String>,
}

fn default_port() -> String { "8080".to_string() }
fn default_im_token() -> String { "stupid-claw-desktop-token".to_string() }

impl Default for DesktopConfig {
    fn default() -> Self {
        Self {
            port: default_port(),
            stupid_im_token: default_im_token(),
            telegram_bot_token: String::new(),
            debug_engine: false,
            debug_prompt: false,
            providers: vec![],
            active_provider_id: None,
        }
    }
}

// ─── 配置文件路径 ──────────────────────────────────────────────────────────────

fn get_config_path(app: &tauri::AppHandle) -> std::path::PathBuf {
    if let Ok(data_dir) = app.path().app_data_dir() {
        std::fs::create_dir_all(&data_dir).ok();
        data_dir.join("config.json")
    } else {
        // fallback
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
        let dir = std::path::PathBuf::from(home).join(".config/stupidclaw-desktop");
        std::fs::create_dir_all(&dir).ok();
        dir.join("config.json")
    }
}

// ─── Tauri 命令：读写配置 ──────────────────────────────────────────────────────

#[tauri::command]
fn load_config(app: tauri::AppHandle) -> Result<DesktopConfig, String> {
    let path = get_config_path(&app);
    if !path.exists() {
        return Ok(DesktopConfig::default());
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read config: {}", e))?;
    serde_json::from_str::<DesktopConfig>(&raw)
        .map_err(|e| format!("Failed to parse config: {}", e))
}

#[tauri::command]
fn save_config(app: tauri::AppHandle, config: DesktopConfig) -> Result<(), String> {
    let path = get_config_path(&app);
    let json = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize config: {}", e))?;
    std::fs::write(&path, json)
        .map_err(|e| format!("Failed to write config: {}", e))
}

// ─── 辅助：把 DesktopConfig 转成 STUPID_MODEL 和 API Key 环境变量 ──────────────

fn resolve_model_env(config: &DesktopConfig) -> Vec<(String, String)> {
    let mut envs: Vec<(String, String)> = vec![];

    let active = config.active_provider_id.as_deref().unwrap_or("");
    if let Some(provider) = config.providers.iter().find(|p| p.id == active) {
        // STUPID_MODEL = selectedModel（格式已经是 "provider:model_id"）
        if !provider.selected_model.is_empty() {
            envs.push(("STUPID_MODEL".to_string(), provider.selected_model.clone()));
        }

        // API Key：根据 providers.json 里每个 value 对应的 envKey
        // 这里用一个静态映射，与前端 providers.json 保持一致
        let env_key = api_key_env_name(&provider.provider_value);
        if !env_key.is_empty() && !provider.api_key.is_empty() {
            envs.push((env_key, provider.api_key.clone()));
        }

        // Base URL（本地/自定义供应商）
        let base_url_key = base_url_env_name(&provider.provider_value);
        if !base_url_key.is_empty() && !provider.base_url.is_empty() {
            envs.push((base_url_key, provider.base_url.clone()));
        }
    }

    envs
}

fn api_key_env_name(provider_value: &str) -> String {
    match provider_value {
        "minimax-cn"       => "MINIMAX_CN_API_KEY",
        "minimax"          => "MINIMAX_API_KEY",
        "deepseek"         => "DEEPSEEK_API_KEY",
        "kimi"             => "MOONSHOT_API_KEY",
        "bigmodel"         => "ZHIPU_API_KEY",
        "dashscope"        => "DASHSCOPE_API_KEY",
        "openai"           => "OPENAI_API_KEY",
        "anthropic"        => "ANTHROPIC_API_KEY",
        "google"           => "GEMINI_API_KEY",
        "openrouter"       => "OPENROUTER_API_KEY",
        "groq"             => "GROQ_API_KEY",
        "xai"              => "XAI_API_KEY",
        "custom-openai"    => "CUSTOM_OPENAI_API_KEY",
        "custom-anthropic" => "CUSTOM_ANTHROPIC_API_KEY",
        _                  => "",
    }.to_string()
}

fn base_url_env_name(provider_value: &str) -> String {
    match provider_value {
        "ollama"           => "OLLAMA_BASE_URL",
        "lmstudio"         => "LMSTUDIO_BASE_URL",
        "custom-openai"    => "CUSTOM_OPENAI_BASE_URL",
        "custom-anthropic" => "CUSTOM_ANTHROPIC_BASE_URL",
        _                  => "",
    }.to_string()
}

// ─── node 路径查找 ────────────────────────────────────────────────────────────

fn find_node_path() -> String {
    let candidates = [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
        "/opt/homebrew/opt/node/bin/node",
        "/usr/local/opt/node/bin/node",
    ];
    for path in &candidates {
        if std::path::Path::new(path).exists() {
            return path.to_string();
        }
    }
    if let Ok(output) = std::process::Command::new("which")
        .arg("node")
        .env("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")
        .output()
    {
        let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !path.is_empty() && std::path::Path::new(&path).exists() {
            return path;
        }
    }
    "node".to_string()
}

// ─── dist / working_dir 路径 ──────────────────────────────────────────────────

fn get_dist_path() -> std::path::PathBuf {
    if cfg!(debug_assertions) {
        std::path::PathBuf::from("/Users/tao/Workspace/tutorial/stupidClaw/dist")
    } else {
        // macOS .app: Contents/MacOS/<exe> → parent×2 = Contents → join Resources
        std::env::current_exe()
            .unwrap()
            .parent().unwrap() // MacOS/
            .parent().unwrap() // Contents/
            .join("Resources/stupidclaw_dist")
    }
}

// ─── 后端进程管理 ─────────────────────────────────────────────────────────────

pub struct StupidClawProcess {
    child: Arc<Mutex<Option<Child>>>,
    port: Arc<Mutex<u16>>,
}

impl StupidClawProcess {
    fn new() -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            port: Arc::new(Mutex::new(0)),
        }
    }

    async fn start(&self, config: &DesktopConfig) -> Result<u16, String> {
        let mut child_guard = self.child.lock().await;
        let mut port_guard = self.port.lock().await;

        // 幂等：已在运行则直接返回
        if child_guard.is_some() && *port_guard > 0 {
            return Ok(*port_guard);
        }

        // 杀掉旧进程（理论上不会走到这里，但作为保险）
        if let Some(mut old) = child_guard.take() {
            let _ = old.kill().await;
        }

        let dist_path = get_dist_path();
        let index_js = dist_path.join("index.js");
        if !index_js.exists() {
            return Err(format!("StupidClaw dist not found: {}", dist_path.display()));
        }

        // 工作目录 = dist 的父目录（项目根），保证 .stupidClaw/ 在正确位置
        let working_dir = dist_path.parent().unwrap_or(&dist_path).to_path_buf();

        let port_str = config.port.clone();
        let node_path = find_node_path();
        let model_envs = resolve_model_env(config);

        let mut cmd = Command::new(&node_path);
        cmd.arg(index_js.to_string_lossy().as_ref())
            // 使用 --no-env-file 屏蔽自动读取 .env，所有配置均由下方环境变量注入
            .arg("--no-env-file")
            // 不传 --config，直接用环境变量注入所有配置
            .current_dir(&working_dir)
            .env("PORT", &port_str)
            .env("STUPID_IM_TOKEN", &config.stupid_im_token)
            .env("TELEGRAM_BOT_TOKEN", &config.telegram_bot_token)
            .env("DEBUG_STUPIDCLAW", if config.debug_engine { "1" } else { "0" })
            .env("DEBUG_PROMPT", if config.debug_prompt { "1" } else { "0" })
            .env("PATH", "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/opt/homebrew/sbin")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        for (key, val) in &model_envs {
            cmd.env(key, val);
        }

        let child = cmd.spawn()
            .map_err(|e| format!("Failed to start node ({}): {}", node_path, e))?;

        let port: u16 = port_str.parse().unwrap_or(8080);
        *child_guard = Some(child);
        *port_guard = port;

        // 等待后端就绪
        tokio::time::sleep(tokio::time::Duration::from_secs(2)).await;

        Ok(port)
    }

    async fn stop(&self) {
        let mut child_guard = self.child.lock().await;
        let mut port_guard = self.port.lock().await;

        if let Some(mut child) = child_guard.take() {
            // 先 SIGTERM，让 node 自己清理 lock file
            #[cfg(unix)]
            if let Some(pid) = child.id() {
                unsafe { libc::kill(pid as i32, libc::SIGTERM); }
                tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
            }
            let _ = child.kill().await;
        }
        *port_guard = 0;

        // 备用清理 lock file
        let lock = get_dist_path()
            .parent()
            .unwrap_or(&get_dist_path())
            .join(".stupidClaw/polling.lock");
        let _ = std::fs::remove_file(&lock);
    }
}

// ─── Tauri 命令：后端控制 ─────────────────────────────────────────────────────

fn build_im_url(port: u16, token: &str) -> String {
    let chat_id = format!(
        "desktop_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    );
    let ws_url = format!("ws://localhost:{}", port);
    format!(
        "http://localhost:{}/?token={}&chatId={}&url={}",
        port, token, chat_id, ws_url
    )
}

#[tauri::command]
async fn start_backend(
    app: tauri::AppHandle,
    process: State<'_, StupidClawProcess>,
) -> Result<String, String> {
    let config = load_config(app)?;
    let port = process.start(&config).await?;
    Ok(build_im_url(port, &config.stupid_im_token))
}

#[tauri::command]
async fn restart_backend_with_config(
    app: tauri::AppHandle,
    process: State<'_, StupidClawProcess>,
) -> Result<String, String> {
    process.stop().await;

    // 重置幂等标记（stop 已清零 port_guard，下次 start 会重新启动）
    let config = load_config(app)?;
    let port = process.start(&config).await?;
    Ok(build_im_url(port, &config.stupid_im_token))
}

#[tauri::command]
async fn stop_backend(process: State<'_, StupidClawProcess>) -> Result<(), String> {
    process.stop().await;
    Ok(())
}

// ─── 系统托盘 ─────────────────────────────────────────────────────────────────

fn create_tray<R: Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<()> {
    let quit_i = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let show_i = MenuItem::with_id(app, "show", "显示窗口", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

    TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => app.exit(0),
            "show" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        })
        .build(app)?;

    Ok(())
}

// ─── 入口 ─────────────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .manage(StupidClawProcess::new())
        .invoke_handler(tauri::generate_handler![
            load_config,
            save_config,
            start_backend,
            restart_backend_with_config,
            stop_backend,
        ])
        .setup(|app| {
            create_tray(&app.handle())?;

            // 预先在后台启动后端，前端 invoke("start_backend") 时直接复用
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let process = app_handle.state::<StupidClawProcess>();
                let config = match load_config(app_handle.clone()) {
                    Ok(c) => c,
                    Err(e) => {
                        eprintln!("Failed to load config: {}", e);
                        DesktopConfig::default()
                    }
                };
                match process.start(&config).await {
                    Ok(port) => println!("StupidClaw backend started on port {}", port),
                    Err(e) => eprintln!("Failed to start backend: {}", e),
                }
            });

            Ok(())
        })
        .on_window_event(|app, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
                api.prevent_close();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
