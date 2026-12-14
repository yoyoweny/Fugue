use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::Manager;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const ALLOWED_ORIGINS: &str = "tauri://localhost,http://tauri.localhost,https://tauri.localhost";
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Single-line JSON readiness beacon printed by the local Node daemon on stdout.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct DaemonHandshakeBeacon {
    pub port: u16,
    pub status: String,
}

/// Connection descriptor returned to the Tauri WebView over IPC (`get_daemon_connection`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonConnectionInfo {
    pub port: u16,
    pub daemon_token: String,
    pub base_url: String,
}

struct DaemonProcessGuard {
    child: Mutex<Option<Child>>,
}

impl DaemonProcessGuard {
    fn new(child: Option<Child>) -> Self {
        Self {
            child: Mutex::new(child),
        }
    }

    fn set_child(&self, child: Child) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut previous) = guard.replace(child) {
                let _ = previous.kill();
                let _ = previous.wait();
            }
        }
    }

    fn terminate(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl Drop for DaemonProcessGuard {
    fn drop(&mut self) {
        self.terminate();
    }
}

struct DaemonState {
    connection: Mutex<Result<DaemonConnectionInfo, String>>,
    _process: Arc<DaemonProcessGuard>,
}

/// Generates a per-launch 256-bit cryptographically secure random bearer token (64 lowercase hex chars).
pub fn generate_daemon_token() -> Result<String, String> {
    let mut entropy = [0u8; 32];
    getrandom::getrandom(&mut entropy)
        .map_err(|err| format!("Failed to gather 256-bit OS entropy for daemon token: {err}"))?;

    let mut hex = String::with_capacity(64);
    for byte in entropy {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

/// Parses a single stdout line emitted by the sidecar daemon into a validated `DaemonHandshakeBeacon`.
pub fn parse_handshake_beacon(line: &str) -> Option<DaemonHandshakeBeacon> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return None;
    }
    let beacon: DaemonHandshakeBeacon = serde_json::from_str(trimmed).ok()?;
    if beacon.status == "ready" && beacon.port > 0 {
        Some(beacon)
    } else {
        None
    }
}

/// Parses version directory names like `v22.14.0` or `22.13.1` into `(major, minor, patch)`.
pub fn parse_node_semver(dir_name: &str) -> Option<(u32, u32, u32)> {
    let trimmed = dir_name.trim().strip_prefix('v').unwrap_or(dir_name.trim());
    let mut parts = trimmed.split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next().and_then(|p| p.parse::<u32>().ok()).unwrap_or(0);
    let patch_raw = parts.next().unwrap_or("0");
    let patch_digits: String = patch_raw.chars().take_while(|c| c.is_ascii_digit()).collect();
    let patch = if patch_digits.is_empty() {
        0
    } else {
        patch_digits.parse::<u32>().ok().unwrap_or(0)
    };
    Some((major, minor, patch))
}

fn pick_best_versioned_node(base_dir: &Path, relative_bin: &[&str]) -> Option<PathBuf> {
    let entries = std::fs::read_dir(base_dir).ok()?;
    let mut candidates: Vec<((bool, u32, u32, u32), PathBuf)> = Vec::new();

    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name_str) = file_name.to_str() else {
            continue;
        };
        let Some((major, minor, patch)) = parse_node_semver(name_str) else {
            continue;
        };

        let mut bin_path = entry.path();
        for segment in relative_bin {
            bin_path.push(segment);
        }
        if bin_path.is_file() {
            candidates.push(((major >= 22, major, minor, patch), bin_path));
        }
    }

    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    candidates.into_iter().next().map(|(_, path)| path)
}

/// Resolves the Node.js (>=22) binary path even when launched from macOS Finder without an
/// interactive login shell `PATH`.
pub fn resolve_node_binary() -> String {
    if let Ok(explicit) = std::env::var("FUGUE_NODE_BIN") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    let static_candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node"];
    for candidate in static_candidates {
        if Path::new(candidate).is_file() {
            return candidate.to_string();
        }
    }

    if let Ok(home) = std::env::var("HOME") {
        let home_dir = PathBuf::from(home);

        let volta = home_dir.join(".volta").join("bin").join("node");
        if volta.is_file() {
            return volta.to_string_lossy().into_owned();
        }

        let nvm_versions = home_dir.join(".nvm").join("versions").join("node");
        if let Some(best_nvm) = pick_best_versioned_node(&nvm_versions, &["bin", "node"]) {
            return best_nvm.to_string_lossy().into_owned();
        }

        let fnm_versions = home_dir.join(".fnm").join("node-versions");
        if let Some(best_fnm) =
            pick_best_versioned_node(&fnm_versions, &["installation", "bin", "node"])
        {
            return best_fnm.to_string_lossy().into_owned();
        }

        let asdf = home_dir.join(".asdf").join("shims").join("node");
        if asdf.is_file() {
            return asdf.to_string_lossy().into_owned();
        }
    }

    let macports = Path::new("/opt/local/bin/node");
    if macports.is_file() {
        return macports.to_string_lossy().into_owned();
    }

    "node".to_string()
}

#[cfg(unix)]
fn build_enriched_unix_path(node_program: &str) -> String {
    let mut dirs: Vec<String> = Vec::new();
    let mut push_unique = |dir: String| {
        if !dir.is_empty() && !dirs.iter().any(|existing| existing == &dir) {
            dirs.push(dir);
        }
    };

    if let Some(parent) = Path::new(node_program).parent() {
        if parent.is_dir() {
            push_unique(parent.to_string_lossy().into_owned());
        }
    }

    for common in ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"] {
        if Path::new(common).is_dir() {
            push_unique(common.to_string());
        }
    }

    if let Ok(home) = std::env::var("HOME") {
        let home_dir = PathBuf::from(home);
        for rel in [
            vec![".local", "bin"],
            vec![".volta", "bin"],
            vec![".asdf", "shims"],
            vec![".npm-global", "bin"],
        ] {
            let mut p = home_dir.clone();
            for seg in rel {
                p.push(seg);
            }
            if p.is_dir() {
                push_unique(p.to_string_lossy().into_owned());
            }
        }
    }

    if let Ok(existing_path) = std::env::var("PATH") {
        for segment in existing_path.split(':') {
            push_unique(segment.to_string());
        }
    }

    dirs.join(":")
}

struct SidecarLaunchSpec {
    program: String,
    args: Vec<String>,
    working_dir: Option<PathBuf>,
}

fn resolve_sidecar_launch_spec(app_handle: &tauri::AppHandle) -> Result<SidecarLaunchSpec, String> {
    if let Ok(bin_path) = std::env::var("FUGUE_DAEMON_BIN") {
        let trimmed = bin_path.trim();
        if !trimmed.is_empty() {
            return Ok(SidecarLaunchSpec {
                program: trimmed.to_string(),
                args: Vec::new(),
                working_dir: None,
            });
        }
    }

    let node_bin = resolve_node_binary();
    let mut candidates: Vec<(PathBuf, Vec<String>)> = Vec::new();

    if let Ok(script_path) = std::env::var("FUGUE_DAEMON_SCRIPT") {
        let trimmed = script_path.trim();
        if !trimmed.is_empty() {
            candidates.push((PathBuf::from(trimmed), Vec::new()));
        }
    }

    // 1. Packaged Tauri 2 resource_dir single-file daemon bundle
    if let Ok(resource_dir) = app_handle.path().resource_dir() {
        candidates.push((resource_dir.join("daemon.mjs"), Vec::new()));
        candidates.push((resource_dir.join("resources").join("daemon.mjs"), Vec::new()));
        candidates.push((resource_dir.join("daemon.js"), Vec::new()));
        candidates.push((resource_dir.join("cli").join("daemon.js"), Vec::new()));
        candidates.push((
            resource_dir.join("cli").join("index.js"),
            vec!["daemon".to_string()],
        ));
    }

    // 2. Monorepo dev fallback paths (orchestrator daemon-main.js prioritized first)
    if let Ok(cwd) = std::env::current_dir() {
        for base in [
            cwd.clone(),
            cwd.join(".."),
            cwd.join("..").join(".."),
            cwd.join("..").join("..").join(".."),
        ] {
            candidates.push((
                base.join("packages")
                    .join("orchestrator")
                    .join("dist")
                    .join("daemon-main.js"),
                Vec::new(),
            ));
            candidates.push((
                base.join("apps")
                    .join("desktop")
                    .join("src-tauri")
                    .join("resources")
                    .join("daemon.mjs"),
                Vec::new(),
            ));
            candidates.push((
                base.join("packages").join("cli").join("dist").join("daemon.js"),
                Vec::new(),
            ));
            candidates.push((
                base.join("packages").join("cli").join("dist").join("index.js"),
                vec!["daemon".to_string()],
            ));
        }
    }

    for (script_path, extra_args) in candidates {
        if script_path.is_file() {
            let mut args = Vec::with_capacity(1 + extra_args.len());
            args.push(script_path.to_string_lossy().into_owned());
            args.extend(extra_args);
            let working_dir = script_path.parent().map(PathBuf::from);
            return Ok(SidecarLaunchSpec {
                program: node_bin,
                args,
                working_dir,
            });
        }
    }

    Err(
        "Fugue sidecar daemon entrypoint not found (bundle daemon.mjs or build @fugue/orchestrator)."
            .to_string(),
    )
}

fn resolve_persistent_data_dir(app_handle: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("FUGUE_DATA_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            let _ = std::fs::create_dir_all(&path);
            return Some(path);
        }
    }

    if let Ok(app_data_dir) = app_handle.path().app_data_dir() {
        let _ = std::fs::create_dir_all(&app_data_dir);
        return Some(app_data_dir);
    }

    None
}

fn spawn_sidecar_daemon(
    app_handle: &tauri::AppHandle,
    daemon_token: &str,
) -> Result<(Child, DaemonHandshakeBeacon), String> {
    let spec = resolve_sidecar_launch_spec(app_handle)?;

    let mut command = Command::new(&spec.program);
    command
        .args(&spec.args)
        .env("FUGUE_DAEMON_TOKEN", daemon_token)
        .env("FUGUE_DAEMON_PORT", "0")
        .env("FUGUE_ALLOWED_ORIGINS", ALLOWED_ORIGINS)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());

    if let Some(data_dir) = resolve_persistent_data_dir(app_handle) {
        command.env("FUGUE_DATA_DIR", data_dir);
    }

    #[cfg(unix)]
    {
        let enriched_path = build_enriched_unix_path(&spec.program);
        if !enriched_path.is_empty() {
            command.env("PATH", enriched_path);
        }
    }

    if let Some(dir) = spec.working_dir {
        command.current_dir(dir);
    }

    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command.spawn().map_err(|err| {
        format!(
            "Failed to spawn Fugue daemon sidecar ({}): {err}",
            spec.program
        )
    })?;

    let stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Daemon sidecar stdout pipe unavailable.".to_string());
        }
    };

    let (tx, rx) = mpsc::channel::<Result<DaemonHandshakeBeacon, String>>();

    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let mut signaled = false;

        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => {
                    if !signaled {
                        let _ = tx.send(Err(
                            "Daemon sidecar closed stdout before emitting readiness beacon."
                                .to_string(),
                        ));
                    }
                    break;
                }
                Ok(_) => {
                    if !signaled {
                        if let Some(beacon) = parse_handshake_beacon(&line) {
                            signaled = true;
                            let _ = tx.send(Ok(beacon));
                        }
                    }
                    // Keep draining stdout after handshake so child never blocks on a full pipe.
                }
                Err(err) => {
                    if !signaled {
                        let _ = tx.send(Err(format!(
                            "Error reading daemon sidecar stdout: {err}"
                        )));
                    }
                    break;
                }
            }
        }
    });

    match rx.recv_timeout(HANDSHAKE_TIMEOUT) {
        Ok(Ok(beacon)) => Ok((child, beacon)),
        Ok(Err(reason)) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(reason)
        }
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(format!(
                "Timed out waiting {}s for daemon sidecar JSON readiness beacon.",
                HANDSHAKE_TIMEOUT.as_secs()
            ))
        }
    }
}

/// Tauri IPC command exposing the per-launch loopback daemon connection details to the WebView.
#[tauri::command]
fn get_daemon_connection(
    state: tauri::State<'_, DaemonState>,
) -> Result<DaemonConnectionInfo, String> {
    let guard = state
        .connection
        .lock()
        .map_err(|_| "Daemon connection state lock poisoned.".to_string())?;
    guard.clone()
}

/// Non-blocking native OS folder picker IPC command (avoids AppKit main-thread deadlock on macOS).
#[tauri::command]
async fn pick_workspace_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = mpsc::channel::<Option<String>>();
    app.dialog().file().pick_folder(move |folder| {
        let selected = folder
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned());
        let _ = tx.send(selected);
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|err| format!("Failed to await folder dialog: {err}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let process_guard = Arc::new(DaemonProcessGuard::new(None));
    let cleanup_guard = Arc::clone(&process_guard);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let connection_result = match generate_daemon_token() {
                Ok(token) => match spawn_sidecar_daemon(app.handle(), &token) {
                    Ok((child, beacon)) => {
                        process_guard.set_child(child);
                        Ok(DaemonConnectionInfo {
                            port: beacon.port,
                            base_url: format!("http://127.0.0.1:{}", beacon.port),
                            daemon_token: token,
                        })
                    }
                    Err(err) => Err(err),
                },
                Err(err) => Err(err),
            };

            app.manage(DaemonState {
                connection: Mutex::new(connection_result),
                _process: Arc::clone(&process_guard),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_daemon_connection,
            pick_workspace_directory
        ])
        .build(tauri::generate_context!())
        .expect("Failed to build Fugue Tauri application");

    app.run(move |_app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            cleanup_guard.terminate();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_64_char_hex_256_bit_token() {
        let token_a = generate_daemon_token().expect("token A");
        let token_b = generate_daemon_token().expect("token B");
        assert_eq!(token_a.len(), 64);
        assert!(token_a
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_ne!(token_a, token_b);
    }

    #[test]
    fn parses_valid_handshake_beacon_line() {
        let beacon = parse_handshake_beacon(r#"{"port":54321,"status":"ready"}"#);
        assert_eq!(
            beacon,
            Some(DaemonHandshakeBeacon {
                port: 54321,
                status: "ready".to_string()
            })
        );
        assert_eq!(
            parse_handshake_beacon(r#"{"port":0,"status":"ready"}"#),
            None
        );
        assert_eq!(
            parse_handshake_beacon(r#"{"port":54321,"status":"starting"}"#),
            None
        );
        assert_eq!(parse_handshake_beacon("plain log line"), None);
    }

    #[test]
    fn parses_node_semver_directories() {
        assert_eq!(parse_node_semver("v22.14.0"), Some((22, 14, 0)));
        assert_eq!(parse_node_semver("v23.1.2-nightly"), Some((23, 1, 2)));
        assert_eq!(parse_node_semver("20.18.1"), Some((20, 18, 1)));
        assert_eq!(parse_node_semver("default"), None);
    }
}
