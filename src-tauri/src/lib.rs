use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, LogicalSize, Manager, RunEvent, State, UserAttentionType, WebviewWindow};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

type PendingMap = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>>;

enum SidecarHandle {
    Tauri(CommandChild),
    DevNode { child: Child, stdin: ChildStdin },
}

struct SidecarState {
    next_id: AtomicU64,
    pending: PendingMap,
    handle: Mutex<Option<SidecarHandle>>,
    mode: Mutex<String>,
    last_error: Mutex<Option<String>>,
}

#[derive(Serialize)]
struct SidecarInfo {
    mode: String,
    connected: bool,
    error: Option<String>,
}

fn handle_stdout_line(line: &str, pending: &PendingMap) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return;
    }

    let parsed: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(err) => {
            eprintln!("[vmg-sidecar] invalid JSON line: {err} | raw={trimmed}");
            return;
        }
    };

    let Some(id) = parsed.get("id").and_then(|v| v.as_u64()) else {
        return;
    };

    let sender = {
        let mut map = pending.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&id)
    };

    if let Some(tx) = sender {
        let ok = parsed.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        let result = if ok {
            Ok(parsed.get("data").cloned().unwrap_or(Value::Null))
        } else {
            let msg = parsed
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Sidecar error")
                .to_string();
            Err(msg)
        };
        let _ = tx.send(result);
    }
}

fn fail_all_pending(pending: &PendingMap, reason: &str) {
    let mut map = pending.lock().unwrap_or_else(|e| e.into_inner());
    for (_, tx) in map.drain() {
        let _ = tx.send(Err(reason.to_string()));
    }
}

fn dev_sidecar_script_path() -> Option<PathBuf> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let candidate = manifest_dir.parent()?.join("sidecar").join("index.cjs");
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

fn spawn_bundled_sidecar(app: &AppHandle, state: &SidecarState) -> Result<(), String> {
    let cmd = app
        .shell()
        .sidecar("vmg-sidecar")
        .map_err(|e| format!("Failed to locate bundled sidecar: {e}"))?;

    let (mut rx, child) = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn bundled sidecar: {e}"))?;

    {
        let mut handle_guard = state.handle.lock().unwrap_or_else(|e| e.into_inner());
        *handle_guard = Some(SidecarHandle::Tauri(child));
        *state.mode.lock().unwrap_or_else(|e| e.into_inner()) = "bundled-sidecar".to_string();
        *state.last_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    let pending = Arc::clone(&state.pending);
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                // tauri-plugin-shell v2 emits line-delimited Vec<u8> with trailing newline stripped.
                CommandEvent::Stdout(bytes) => {
                    let line = String::from_utf8_lossy(&bytes);
                    handle_stdout_line(&line, &pending);
                }
                CommandEvent::Stderr(bytes) => {
                    let line = String::from_utf8_lossy(&bytes);
                    eprintln!("[vmg-sidecar stderr] {line}");
                }
                CommandEvent::Error(err) => {
                    eprintln!("[vmg-sidecar error] {err}");
                }
                CommandEvent::Terminated(payload) => {
                    fail_all_pending(
                        &pending,
                        &format!("Sidecar terminated (code: {:?})", payload.code),
                    );
                    break;
                }
                _ => {}
            }
        }
    });

    Ok(())
}

fn spawn_dev_node_sidecar(state: &SidecarState) -> Result<(), String> {
    let script = dev_sidecar_script_path()
        .ok_or_else(|| "Dev fallback script sidecar/index.cjs not found".to_string())?;

    let mut cmd = Command::new("node");
    cmd.arg(&script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn `node sidecar/index.cjs`: {e}"))?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to open sidecar stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to open sidecar stdout".to_string())?;
    let stderr = child.stderr.take();

    {
        let mut handle_guard = state.handle.lock().unwrap_or_else(|e| e.into_inner());
        *handle_guard = Some(SidecarHandle::DevNode { child, stdin });
        *state.mode.lock().unwrap_or_else(|e| e.into_inner()) = "dev-node-sidecar".to_string();
        *state.last_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    let pending = Arc::clone(&state.pending);
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            match line {
                Ok(text) => handle_stdout_line(&text, &pending),
                Err(_) => break,
            }
        }
        fail_all_pending(&pending, "Node.js sidecar exited");
    });

    if let Some(err_stream) = stderr {
        thread::spawn(move || {
            let reader = BufReader::new(err_stream);
            for line in reader.lines().flatten() {
                eprintln!("[vmg-sidecar stderr] {line}");
            }
        });
    }

    Ok(())
}

fn start_sidecar(app: &AppHandle, state: &SidecarState) {
    let bundled_result = spawn_bundled_sidecar(app, state);
    if bundled_result.is_ok() {
        return;
    }

    // Fallback to `node sidecar/index.cjs` during development or if binary hasn't been built yet.
    if cfg!(debug_assertions) {
        if let Err(dev_err) = spawn_dev_node_sidecar(state) {
            let combined = format!(
                "{} | Fallback failed: {}",
                bundled_result.unwrap_err(),
                dev_err
            );
            *state.mode.lock().unwrap_or_else(|e| e.into_inner()) = "unavailable".to_string();
            *state.last_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(combined.clone());
            eprintln!("[vmg-sidecar] {combined}");
        }
    } else {
        let err = bundled_result.unwrap_err();
        *state.mode.lock().unwrap_or_else(|e| e.into_inner()) = "unavailable".to_string();
        *state.last_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(err.clone());
        eprintln!("[vmg-sidecar] {err}");
    }
}

fn shutdown_sidecar(state: &SidecarState) {
    let handle = state
        .handle
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take();

    if let Some(h) = handle {
        match h {
            SidecarHandle::Tauri(child) => {
                let _ = child.kill();
            }
            SidecarHandle::DevNode { mut child, stdin } => {
                drop(stdin);
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
    fail_all_pending(&state.pending, "App shutting down");
}

#[tauri::command]
fn sidecar_info(state: State<'_, SidecarState>) -> SidecarInfo {
    let connected = state
        .handle
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some();
    let mode = state
        .mode
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let error = state
        .last_error
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    SidecarInfo {
        mode,
        connected,
        error,
    }
}

/// Restores the window from minimized/hidden state, flashes the Windows taskbar,
/// optionally focuses it, and re-asserts always-on-top.
#[tauri::command]
fn reveal_window(
    window: WebviewWindow,
    auto_restore: Option<bool>,
    flash_taskbar: Option<bool>,
    always_on_top: Option<bool>,
) -> Result<(), String> {
    if auto_restore.unwrap_or(true) {
        let _ = window.unminimize();
        let _ = window.show();
        if let Some(pin) = always_on_top {
            let _ = window.set_always_on_top(pin);
        }
        let _ = window.set_focus();
    }
    if flash_taskbar.unwrap_or(true) {
        let _ = window.request_user_attention(Some(UserAttentionType::Critical));
    }
    Ok(())
}

/// Resizes window cleanly between Mini HUD and Full panel using logical pixels.
#[tauri::command]
fn set_window_logical_size(window: WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    let safe_w = width.clamp(156.0, 1400.0);
    let safe_h = height.clamp(72.0, 1200.0);
    window
        .set_size(LogicalSize::new(safe_w, safe_h))
        .map_err(|e| format!("Failed to resize window: {e}"))
}

#[tauri::command]
fn set_window_decorations(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    window
        .set_decorations(enabled)
        .map_err(|e| format!("Failed to update window decorations: {e}"))
}

#[tauri::command]
async fn sidecar_call(
    state: State<'_, SidecarState>,
    cmd: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel::<Result<Value, String>>();

    {
        let mut pending = state.pending.lock().unwrap_or_else(|e| e.into_inner());
        pending.insert(id, tx);
    }

    let wire = json!({
        "id": id,
        "cmd": cmd,
        "payload": payload.unwrap_or_else(|| json!({}))
    });
    let mut line = wire.to_string();
    line.push('\n');

    let write_result = {
        let mut guard = state.handle.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_mut() {
            Some(SidecarHandle::Tauri(child)) => child
                .write(line.as_bytes())
                .map_err(|e| format!("Write to bundled sidecar failed: {e}")),
            Some(SidecarHandle::DevNode { stdin, .. }) => stdin
                .write_all(line.as_bytes())
                .and_then(|_| stdin.flush())
                .map_err(|e| format!("Write to node sidecar failed: {e}")),
            None => Err("Sidecar process is not running".to_string()),
        }
    };

    if let Err(err) = write_result {
        let mut pending = state.pending.lock().unwrap_or_else(|e| e.into_inner());
        pending.remove(&id);
        return Err(err);
    }

    let pending_ref = Arc::clone(&state.pending);
    tauri::async_runtime::spawn_blocking(move || match rx.recv_timeout(Duration::from_secs(10)) {
        Ok(res) => res,
        Err(_) => {
            let mut map = pending_ref.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&id);
            Err("Sidecar request timed out".to_string())
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .manage(SidecarState {
            next_id: AtomicU64::new(1),
            pending: Arc::new(Mutex::new(HashMap::new())),
            handle: Mutex::new(None),
            mode: Mutex::new("initializing".to_string()),
            last_error: Mutex::new(None),
        })
        .setup(|app| {
            let handle = app.handle();
            let state = handle.state::<SidecarState>();
            start_sidecar(handle, &state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sidecar_call,
            sidecar_info,
            reveal_window,
            set_window_logical_size,
            set_window_decorations
        ])
        .build(tauri::generate_context!())
        .expect("error while building VMG TS Rotation Timer");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            let state = app_handle.state::<SidecarState>();
            shutdown_sidecar(&state);
        }
    });
}
