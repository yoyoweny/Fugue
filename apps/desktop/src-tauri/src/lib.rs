use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::menu::{
    AboutMetadataBuilder, Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder,
    HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::webview::WebviewBuilder;
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};
use tauri_plugin_updater::{Update, UpdaterExt};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(debug_assertions)]
const ALLOWED_ORIGINS: &str =
    "tauri://localhost,http://tauri.localhost,https://tauri.localhost,http://127.0.0.1:1420,http://localhost:1420";
#[cfg(not(debug_assertions))]
const ALLOWED_ORIGINS: &str = "tauri://localhost,http://tauri.localhost,https://tauri.localhost";

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(3);
const SHUTDOWN_POLL_INTERVAL: Duration = Duration::from_millis(50);
const STDERR_RING_MAX_BYTES: usize = 8 * 1024;
const MIN_NODE_MAJOR: u32 = 22;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(unix)]
const SIGTERM: i32 = 15;

#[cfg(unix)]
extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
}

/// Single-line JSON readiness beacon printed by the local Node daemon on stdout.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct DaemonHandshakeBeacon {
    pub port: u16,
    pub status: String,
}

/// Connection descriptor returned to the Tauri WebView over IPC (`get_daemon_connection` / `restart_daemon`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonConnectionInfo {
    pub port: u16,
    pub daemon_token: String,
    pub base_url: String,
}

/// Metadata for an available application update returned by `check_for_update`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub version: String,
    pub current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

/// Download progress payload emitted over Tauri event `"updater://progress"`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterProgressEvent {
    pub downloaded: u64,
    pub total: Option<u64>,
}

struct PendingAppUpdate {
    update: Update,
    bytes: Option<Vec<u8>>,
}

#[derive(Default)]
struct UpdaterState {
    pending: Mutex<Option<PendingAppUpdate>>,
}

#[derive(Default)]
struct StderrRingBuffer {
    lines: VecDeque<String>,
    total_bytes: usize,
}

impl StderrRingBuffer {
    fn push_line(&mut self, line: String) {
        let len = line.len();
        self.lines.push_back(line);
        self.total_bytes += len;
        while self.total_bytes > STDERR_RING_MAX_BYTES && self.lines.len() > 1 {
            if let Some(oldest) = self.lines.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(oldest.len());
            }
        }
    }

    fn snapshot(&self) -> String {
        let mut out = String::with_capacity(self.total_bytes);
        for line in &self.lines {
            out.push_str(line);
        }
        out.trim().to_string()
    }
}

fn format_stderr_suffix(stderr_ring: &Arc<Mutex<StderrRingBuffer>>) -> String {
    let tail = stderr_ring
        .lock()
        .map(|ring| ring.snapshot())
        .unwrap_or_default();
    if tail.is_empty() {
        String::new()
    } else {
        format!("\nDaemon stderr:\n{tail}")
    }
}

/// Gracefully terminates a child process: on Unix sends `SIGTERM` first and polls `try_wait()`
/// up to `timeout` so SQLite WAL checkpoints and subprocess cleanup complete, then falls back
/// to `SIGKILL` (`child.kill()`).
pub fn terminate_child_gracefully(child: &mut Child, timeout: Duration) {
    if let Ok(Some(_)) = child.try_wait() {
        return;
    }

    #[cfg(unix)]
    {
        let pid = child.id();
        if pid > 0 && pid <= i32::MAX as u32 {
            // SAFETY: `pid` is the live OS PID of our owned `Child` process; sending SIGTERM
            // requests graceful shutdown without touching any Rust memory.
            unsafe {
                kill(pid as i32, SIGTERM);
            }
            let deadline = Instant::now() + timeout;
            while Instant::now() < deadline {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => thread::sleep(SHUTDOWN_POLL_INTERVAL),
                    Err(_) => break,
                }
            }
        }
    }

    #[cfg(not(unix))]
    let _ = timeout;

    let _ = child.kill();
    let _ = child.wait();
}

struct RunningDaemon {
    child: Child,
    info: DaemonConnectionInfo,
    stderr: Arc<Mutex<StderrRingBuffer>>,
}

struct DaemonManager {
    lifecycle_lock: Mutex<()>,
    running: Mutex<Option<RunningDaemon>>,
    last_error: Mutex<Option<String>>,
    exiting: AtomicBool,
}

impl DaemonManager {
    fn new() -> Self {
        Self {
            lifecycle_lock: Mutex::new(()),
            running: Mutex::new(None),
            last_error: Mutex::new(None),
            exiting: AtomicBool::new(false),
        }
    }

    fn ensure_started(&self, app_handle: &tauri::AppHandle) -> Result<DaemonConnectionInfo, String> {
        let _lifecycle = self
            .lifecycle_lock
            .lock()
            .map_err(|_| "Daemon lifecycle lock poisoned.".to_string())?;
        if self.exiting.load(Ordering::SeqCst) {
            return Err("Application is shutting down.".to_string());
        }
        if let Some(info) = self.check_alive_locked()? {
            return Ok(info);
        }
        self.start_locked(app_handle)
    }

    fn get_connection(&self, app_handle: &tauri::AppHandle) -> Result<DaemonConnectionInfo, String> {
        let _lifecycle = self
            .lifecycle_lock
            .lock()
            .map_err(|_| "Daemon lifecycle lock poisoned.".to_string())?;
        if self.exiting.load(Ordering::SeqCst) {
            return Err("Application is shutting down.".to_string());
        }
        if let Some(info) = self.check_alive_locked()? {
            return Ok(info);
        }
        if let Ok(err_guard) = self.last_error.lock() {
            if let Some(err) = err_guard.as_ref() {
                return Err(err.clone());
            }
        }
        self.start_locked(app_handle)
    }

    fn restart(&self, app_handle: &tauri::AppHandle) -> Result<DaemonConnectionInfo, String> {
        let _lifecycle = self
            .lifecycle_lock
            .lock()
            .map_err(|_| "Daemon lifecycle lock poisoned.".to_string())?;
        if self.exiting.load(Ordering::SeqCst) {
            return Err("Application is shutting down.".to_string());
        }
        self.stop_locked();
        if let Ok(mut err_guard) = self.last_error.lock() {
            *err_guard = None;
        }
        self.start_locked(app_handle)
    }

    fn terminate(&self) {
        self.exiting.store(true, Ordering::SeqCst);
        if let Ok(_lifecycle) = self.lifecycle_lock.lock() {
            self.stop_locked();
        } else {
            self.stop_locked();
        }
    }

    fn reset_exiting(&self) {
        self.exiting.store(false, Ordering::SeqCst);
    }

    fn stop_locked(&self) {
        if let Ok(mut guard) = self.running.lock() {
            if let Some(mut daemon) = guard.take() {
                terminate_child_gracefully(&mut daemon.child, GRACEFUL_SHUTDOWN_TIMEOUT);
            }
        }
    }

    /// Checks whether the currently tracked child is still running (`try_wait`).
    /// If the daemon exited unexpectedly, captures exit status + stderr ring and returns `Err`.
    fn check_alive_locked(&self) -> Result<Option<DaemonConnectionInfo>, String> {
        let mut guard = self
            .running
            .lock()
            .map_err(|_| "Daemon process lock poisoned.".to_string())?;

        let Some(daemon) = guard.as_mut() else {
            return Ok(None);
        };

        match daemon.child.try_wait() {
            Ok(None) => Ok(Some(daemon.info.clone())),
            Ok(Some(status)) => {
                let stderr_suffix = format_stderr_suffix(&daemon.stderr);
                let reason = format!(
                    "Fugue daemon sidecar exited unexpectedly ({status}).{stderr_suffix}"
                );
                *guard = None;
                if let Ok(mut err_guard) = self.last_error.lock() {
                    *err_guard = Some(reason.clone());
                }
                Err(reason)
            }
            Err(err) => {
                let stderr_suffix = format_stderr_suffix(&daemon.stderr);
                let reason = format!(
                    "Failed to inspect Fugue daemon sidecar status: {err}{stderr_suffix}"
                );
                *guard = None;
                if let Ok(mut err_guard) = self.last_error.lock() {
                    *err_guard = Some(reason.clone());
                }
                Err(reason)
            }
        }
    }

    fn start_locked(&self, app_handle: &tauri::AppHandle) -> Result<DaemonConnectionInfo, String> {
        let token = generate_daemon_token()?;
        match spawn_sidecar_daemon(app_handle, &token) {
            Ok((mut child, beacon, stderr_ring)) => {
                if self.exiting.load(Ordering::SeqCst) {
                    terminate_child_gracefully(&mut child, GRACEFUL_SHUTDOWN_TIMEOUT);
                    return Err("Application is shutting down.".to_string());
                }
                let info = DaemonConnectionInfo {
                    port: beacon.port,
                    base_url: format!("http://127.0.0.1:{}", beacon.port),
                    daemon_token: token,
                };
                if let Ok(mut guard) = self.running.lock() {
                    if let Some(mut previous) = guard.replace(RunningDaemon {
                        child,
                        info: info.clone(),
                        stderr: stderr_ring,
                    }) {
                        terminate_child_gracefully(&mut previous.child, GRACEFUL_SHUTDOWN_TIMEOUT);
                    }
                }
                if let Ok(mut err_guard) = self.last_error.lock() {
                    *err_guard = None;
                }
                Ok(info)
            }
            Err(err) => {
                if let Ok(mut err_guard) = self.last_error.lock() {
                    *err_guard = Some(err.clone());
                }
                Err(err)
            }
        }
    }
}

impl Drop for DaemonManager {
    fn drop(&mut self) {
        self.terminate();
    }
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

/// Parses version directory names or `node --version` output like `v22.14.0` or `22.13.1`
/// into `(major, minor, patch)`.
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

/// Returns true when the parsed Node.js version satisfies the daemon's `>= 22` requirement (`node:sqlite`).
pub fn is_supported_node_version(version: (u32, u32, u32)) -> bool {
    version.0 >= MIN_NODE_MAJOR
}

/// Validates an external URL strictly allowing `http://` and `https://` with a non-empty host.
pub fn validate_external_http_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("External URL must not be empty.".to_string());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("External URL contains invalid whitespace or control characters.".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    let after_scheme = if lower.starts_with("https://") {
        &trimmed[8..]
    } else if lower.starts_with("http://") {
        &trimmed[7..]
    } else {
        return Err(
            "Blocked external URL scheme: only http:// and https:// URLs are permitted."
                .to_string(),
        );
    };
    let host_part = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
    if host_part.is_empty() {
        return Err("External URL is missing a host.".to_string());
    }
    Ok(trimmed.to_string())
}

fn collect_versioned_nodes(base_dir: &Path, relative_bin: &[&str]) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(base_dir) else {
        return Vec::new();
    };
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
            candidates.push((
                (is_supported_node_version((major, minor, patch)), major, minor, patch),
                bin_path,
            ));
        }
    }

    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    candidates.into_iter().map(|(_, path)| path).collect()
}

fn probe_node_version(program: &str) -> Option<(u32, u32, u32)> {
    let mut cmd = Command::new(program);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_node_semver(&stdout)
}

fn collect_node_candidates() -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    let mut push_unique = |path: String| {
        if !path.is_empty() && !candidates.iter().any(|existing| existing == &path) {
            candidates.push(path);
        }
    };

    for static_path in [
        "/opt/homebrew/bin/node",
        "/opt/homebrew/opt/node@22/bin/node",
        "/usr/local/bin/node",
        "/usr/local/opt/node@22/bin/node",
    ] {
        if Path::new(static_path).is_file() {
            push_unique(static_path.to_string());
        }
    }

    if let Ok(home) = std::env::var("HOME") {
        let home_dir = PathBuf::from(home);

        // Scan explicit versioned installs first so a Node 22+ install wins even when a global shim defaults to Node 20.
        let versioned_roots: Vec<(PathBuf, &[&str])> = vec![
            (
                home_dir.join(".nvm").join("versions").join("node"),
                &["bin", "node"][..],
            ),
            (
                home_dir
                    .join("Library")
                    .join("Application Support")
                    .join("fnm")
                    .join("node-versions"),
                &["installation", "bin", "node"][..],
            ),
            (
                home_dir
                    .join(".local")
                    .join("share")
                    .join("fnm")
                    .join("node-versions"),
                &["installation", "bin", "node"][..],
            ),
            (
                home_dir.join(".fnm").join("node-versions"),
                &["installation", "bin", "node"][..],
            ),
            (
                home_dir
                    .join(".local")
                    .join("share")
                    .join("mise")
                    .join("installs")
                    .join("node"),
                &["bin", "node"][..],
            ),
            (
                home_dir.join(".volta").join("tools").join("image").join("node"),
                &["bin", "node"][..],
            ),
            (
                home_dir.join(".asdf").join("installs").join("nodejs"),
                &["bin", "node"][..],
            ),
        ];

        for (root, rel_bin) in versioned_roots {
            for bin_path in collect_versioned_nodes(&root, rel_bin) {
                push_unique(bin_path.to_string_lossy().into_owned());
            }
        }

        let volta = home_dir.join(".volta").join("bin").join("node");
        if volta.is_file() {
            push_unique(volta.to_string_lossy().into_owned());
        }

        let asdf = home_dir.join(".asdf").join("shims").join("node");
        if asdf.is_file() {
            push_unique(asdf.to_string_lossy().into_owned());
        }
    }

    let macports = Path::new("/opt/local/bin/node");
    if macports.is_file() {
        push_unique(macports.to_string_lossy().into_owned());
    }

    push_unique("node".to_string());
    candidates
}

/// Resolves a verified Node.js (`>= 22`) binary path even when launched from macOS Finder
/// without an interactive login shell `PATH`.
pub fn resolve_verified_node_binary() -> Result<String, String> {
    if let Ok(explicit) = std::env::var("FUGUE_NODE_BIN") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            if let Some(version) = probe_node_version(trimmed) {
                if !is_supported_node_version(version) {
                    return Err(format!(
                        "FUGUE_NODE_BIN ({trimmed}) is Node.js v{}.{}.{}, but Fugue requires Node.js >= {MIN_NODE_MAJOR}.",
                        version.0, version.1, version.2
                    ));
                }
            }
            return Ok(trimmed.to_string());
        }
    }

    let mut rejected: Vec<String> = Vec::new();
    for candidate in collect_node_candidates() {
        match probe_node_version(&candidate) {
            Some(version) if is_supported_node_version(version) => return Ok(candidate),
            Some(version) => {
                rejected.push(format!(
                    "{candidate} (v{}.{}.{})",
                    version.0, version.1, version.2
                ));
            }
            None => {}
        }
    }

    if !rejected.is_empty() {
        Err(format!(
            "Fugue requires Node.js >= {MIN_NODE_MAJOR} (for built-in node:sqlite). Found older installations: {}. Install Node.js {MIN_NODE_MAJOR}+ via Homebrew, nvm, fnm, or mise, or set FUGUE_NODE_BIN.",
            rejected.join(", ")
        ))
    } else {
        Err(format!(
            "Node.js >= {MIN_NODE_MAJOR} was not found on this machine. Install Node.js {MIN_NODE_MAJOR}+ via Homebrew, nvm, fnm, or mise, or set FUGUE_NODE_BIN."
        ))
    }
}

/// Resolves the best available Node.js binary path, falling back to `"node"` if none verify.
pub fn resolve_node_binary() -> String {
    resolve_verified_node_binary().unwrap_or_else(|_| "node".to_string())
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
            vec![".local", "share", "mise", "shims"],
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

    let node_bin = resolve_verified_node_binary()?;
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

fn resolve_data_dir_override(raw: Option<&str>) -> Option<PathBuf> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(PathBuf::from(trimmed))
    }
}

fn resolve_persistent_data_dir(app_handle: &tauri::AppHandle) -> Option<PathBuf> {
    if let Some(path) = resolve_data_dir_override(std::env::var("FUGUE_DATA_DIR").ok().as_deref()) {
        let _ = std::fs::create_dir_all(&path);
        return Some(path);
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
) -> Result<(Child, DaemonHandshakeBeacon, Arc<Mutex<StderrRingBuffer>>), String> {
    let spec = resolve_sidecar_launch_spec(app_handle)?;

    let mut command = Command::new(&spec.program);
    command
        .args(&spec.args)
        .env("FUGUE_DAEMON_TOKEN", daemon_token)
        .env("FUGUE_DAEMON_PORT", "0")
        .env("FUGUE_ALLOWED_ORIGINS", ALLOWED_ORIGINS)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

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
            terminate_child_gracefully(&mut child, GRACEFUL_SHUTDOWN_TIMEOUT);
            return Err("Daemon sidecar stdout pipe unavailable.".to_string());
        }
    };

    let stderr_ring = Arc::new(Mutex::new(StderrRingBuffer::default()));
    if let Some(stderr) = child.stderr.take() {
        let ring_clone = Arc::clone(&stderr_ring);
        thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        eprint!("[fugue-daemon] {line}");
                        if let Ok(mut ring) = ring_clone.lock() {
                            ring.push_line(line.clone());
                        }
                    }
                }
            }
        });
    }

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
        Ok(Ok(beacon)) => Ok((child, beacon, stderr_ring)),
        Ok(Err(reason)) => {
            terminate_child_gracefully(&mut child, GRACEFUL_SHUTDOWN_TIMEOUT);
            // Allow stderr drain thread a brief moment to collect final crash output.
            thread::sleep(Duration::from_millis(60));
            let stderr_suffix = format_stderr_suffix(&stderr_ring);
            Err(format!("{reason}{stderr_suffix}"))
        }
        Err(_) => {
            terminate_child_gracefully(&mut child, GRACEFUL_SHUTDOWN_TIMEOUT);
            thread::sleep(Duration::from_millis(60));
            let stderr_suffix = format_stderr_suffix(&stderr_ring);
            Err(format!(
                "Timed out waiting {}s for daemon sidecar JSON readiness beacon.{stderr_suffix}",
                HANDSHAKE_TIMEOUT.as_secs()
            ))
        }
    }
}

/// Tauri IPC command exposing the per-launch loopback daemon connection details to the WebView.
/// Verifies liveness via `child.try_wait()` so mid-session crashes are detected immediately.
#[tauri::command]
async fn get_daemon_connection(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<DaemonManager>>,
) -> Result<DaemonConnectionInfo, String> {
    let manager = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || manager.get_connection(&app))
        .await
        .map_err(|err| format!("Failed to join daemon connection task: {err}"))?
}

/// Tauri IPC command that cleanly shuts down any existing/dead daemon, respawns it with a fresh
/// 256-bit bearer token, and returns the new `DaemonConnectionInfo` (or descriptive stderr error).
#[tauri::command]
async fn restart_daemon(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<DaemonManager>>,
) -> Result<DaemonConnectionInfo, String> {
    let manager = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || manager.restart(&app))
        .await
        .map_err(|err| format!("Failed to join daemon restart task: {err}"))?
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

const MAX_KB_TEXT_FILE_BYTES: usize = 4 * 1024 * 1024;
const BINARY_SNIFF_MAX_BYTES: usize = 8192;

/// Native Knowledge Base file pick result returned by `pick_and_read_text_file`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PickedTextFileResult {
    pub path: String,
    pub file_name: String,
    pub content: String,
    pub size_bytes: usize,
    pub is_binary: bool,
}

/// Detects likely binary files (NUL bytes, PDF/ZIP/image magic headers, or excessive control bytes).
pub fn is_likely_binary_bytes(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    if bytes.starts_with(b"%PDF-")
        || bytes.starts_with(b"PK\x03\x04")
        || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"\xff\xd8\xff")
        || bytes.starts_with(b"GIF8")
        || bytes.starts_with(b"\x7fELF")
    {
        return true;
    }
    let sample_len = bytes.len().min(BINARY_SNIFF_MAX_BYTES);
    let sample = &bytes[..sample_len];
    let mut suspicious_ctrl = 0usize;
    for &b in sample {
        if b == 0 {
            return true;
        }
        if b < 0x09 || (0x0e..=0x1f).contains(&b) {
            suspicious_ctrl += 1;
        }
    }
    suspicious_ctrl * 10 > sample_len
}

pub fn read_text_file_for_kb(path: &Path) -> Result<PickedTextFileResult, String> {
    let meta = std::fs::metadata(path)
        .map_err(|err| format!("Failed to inspect file {}: {err}", path.display()))?;
    if !meta.is_file() {
        return Err("Selected path is not a regular file.".to_string());
    }
    if meta.len() > MAX_KB_TEXT_FILE_BYTES as u64 {
        return Err(format!(
            "File exceeds the 4 MB limit ({:.1} MB).",
            meta.len() as f64 / (1024.0 * 1024.0)
        ));
    }
    let bytes = std::fs::read(path)
        .map_err(|err| format!("Failed to read file {}: {err}", path.display()))?;
    let size_bytes = bytes.len();
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document.txt".to_string());
    let path_str = path.to_string_lossy().into_owned();

    if is_likely_binary_bytes(&bytes) {
        return Ok(PickedTextFileResult {
            path: path_str,
            file_name,
            content: String::new(),
            size_bytes,
            is_binary: true,
        });
    }

    let mut content = String::from_utf8_lossy(&bytes).into_owned();
    if content.starts_with('\u{feff}') {
        content = content.trim_start_matches('\u{feff}').to_string();
    }
    Ok(PickedTextFileResult {
        path: path_str,
        file_name,
        content,
        size_bytes,
        is_binary: false,
    })
}

/// Non-blocking native OS text/Markdown file picker IPC command for Knowledge Base ingestion.
#[tauri::command]
async fn pick_and_read_text_file(
    app: tauri::AppHandle,
) -> Result<Option<PickedTextFileResult>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = mpsc::channel::<Option<PathBuf>>();
    app.dialog().file().pick_file(move |file| {
        let selected = file.and_then(|fp| fp.into_path().ok());
        let _ = tx.send(selected);
    });
    let picked_path = tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|err| format!("Failed to await file dialog: {err}"))?;
    let Some(path) = picked_path else {
        return Ok(None);
    };
    let result = tauri::async_runtime::spawn_blocking(move || read_text_file_for_kb(&path))
        .await
        .map_err(|err| format!("Failed to read selected file: {err}"))??;
    Ok(Some(result))
}

// =============================================================================
// Real Native Multi-WebView Embedded Browser (Tauri 2 Child Webviews)
// =============================================================================

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserUrlChangedEvent {
    pub tab_id: String,
    pub url: String,
}

#[derive(Default)]
struct BrowserManager {
    tabs: Mutex<HashMap<String, String>>,
}

/// Sanitizes an arbitrary tab ID into a safe, collision-free child WebView label.
pub fn sanitize_browser_webview_label(tab_id: &str) -> Result<String, String> {
    let cleaned: String = tab_id
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(48)
        .collect();
    if cleaned.is_empty() {
        return Err("Browser tab ID must contain alphanumeric characters.".to_string());
    }
    Ok(format!("fg-browser-{cleaned}"))
}

/// Clamps browser child-webview logical coordinates and dimensions to valid finite bounds.
pub fn clamp_browser_bounds(x: f64, y: f64, width: f64, height: f64) -> (f64, f64, f64, f64) {
    let sx = if x.is_finite() { x.max(0.0) } else { 0.0 };
    let sy = if y.is_finite() { y.max(0.0) } else { 0.0 };
    let sw = if width.is_finite() { width.max(1.0) } else { 320.0 };
    let sh = if height.is_finite() { height.max(1.0) } else { 240.0 };
    (sx, sy, sw, sh)
}

#[tauri::command]
async fn browser_tab_open(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<BrowserManager>>,
    tab_id: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let safe_url = validate_external_http_url(&url)?;
    let parsed_url = Url::parse(&safe_url)
        .map_err(|err| format!("Invalid browser URL ({safe_url}): {err}"))?;
    let label = sanitize_browser_webview_label(&tab_id)?;
    let (bx, by, bw, bh) = clamp_browser_bounds(x, y, width, height);

    // Hide all other tracked browser child webviews before showing/creating this one.
    let other_labels: Vec<String> = {
        let guard = state
            .tabs
            .lock()
            .map_err(|_| "Browser manager lock poisoned.".to_string())?;
        guard
            .values()
            .filter(|existing| existing.as_str() != label.as_str())
            .cloned()
            .collect()
    };
    for other in other_labels {
        if let Some(wv) = app.get_webview(&other) {
            let _ = wv.hide();
        }
    }

    if let Some(existing) = app.get_webview(&label) {
        let _ = existing.set_position(LogicalPosition::new(bx, by));
        let _ = existing.set_size(LogicalSize::new(bw, bh));
        existing
            .navigate(parsed_url)
            .map_err(|err| format!("Failed to navigate browser tab: {err}"))?;
        existing
            .show()
            .map_err(|err| format!("Failed to show browser tab: {err}"))?;
    } else {
        let window = app
            .get_window("main")
            .ok_or_else(|| "Main application window is unavailable.".to_string())?;
        let nav_app = app.clone();
        let nav_tab_id = tab_id.clone();
        let builder = WebviewBuilder::new(label.clone(), WebviewUrl::External(parsed_url))
            .on_navigation(move |nav_url| {
                let scheme = nav_url.scheme();
                if scheme == "http" || scheme == "https" {
                    let _ = nav_app.emit(
                        "browser://url-changed",
                        BrowserUrlChangedEvent {
                            tab_id: nav_tab_id.clone(),
                            url: nav_url.as_str().to_string(),
                        },
                    );
                    true
                } else {
                    scheme == "about"
                }
            });
        window
            .add_child(
                builder,
                LogicalPosition::new(bx, by),
                LogicalSize::new(bw, bh),
            )
            .map_err(|err| format!("Failed to mount native browser tab: {err}"))?;
    }

    if let Ok(mut guard) = state.tabs.lock() {
        guard.insert(tab_id, label);
    }
    Ok(())
}

#[tauri::command]
async fn browser_tab_bounds(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<BrowserManager>>,
    tab_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    let label = {
        let guard = state
            .tabs
            .lock()
            .map_err(|_| "Browser manager lock poisoned.".to_string())?;
        guard.get(&tab_id).cloned()
    }
    .unwrap_or_else(|| sanitize_browser_webview_label(&tab_id).unwrap_or_default());

    if label.is_empty() {
        return Ok(());
    }
    let Some(webview) = app.get_webview(&label) else {
        return Ok(());
    };
    if visible && width >= 1.0 && height >= 1.0 {
        let (bx, by, bw, bh) = clamp_browser_bounds(x, y, width, height);
        let _ = webview.set_position(LogicalPosition::new(bx, by));
        let _ = webview.set_size(LogicalSize::new(bw, bh));
        let _ = webview.show();
    } else {
        let _ = webview.hide();
    }
    Ok(())
}

#[tauri::command]
async fn browser_tab_navigate(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<BrowserManager>>,
    tab_id: String,
    url: String,
) -> Result<(), String> {
    let safe_url = validate_external_http_url(&url)?;
    let parsed_url = Url::parse(&safe_url)
        .map_err(|err| format!("Invalid browser URL ({safe_url}): {err}"))?;
    let label = {
        let guard = state
            .tabs
            .lock()
            .map_err(|_| "Browser manager lock poisoned.".to_string())?;
        guard.get(&tab_id).cloned()
    }
    .ok_or_else(|| "Browser tab not found.".to_string())?;

    let webview = app
        .get_webview(&label)
        .ok_or_else(|| "Native browser view is no longer mounted.".to_string())?;
    webview
        .navigate(parsed_url)
        .map_err(|err| format!("Failed to navigate browser tab: {err}"))
}

#[tauri::command]
async fn browser_tab_action(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<BrowserManager>>,
    tab_id: String,
    action: String,
) -> Result<(), String> {
    let script = match action.trim() {
        "back" => "window.history.back();",
        "forward" => "window.history.forward();",
        "reload" => "window.location.reload();",
        other => return Err(format!("Unsupported browser action: {other}")),
    };
    let label = {
        let guard = state
            .tabs
            .lock()
            .map_err(|_| "Browser manager lock poisoned.".to_string())?;
        guard.get(&tab_id).cloned()
    };
    if let Some(lbl) = label {
        if let Some(webview) = app.get_webview(&lbl) {
            webview
                .eval(script)
                .map_err(|err| format!("Browser action failed: {err}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
async fn browser_tab_close(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<BrowserManager>>,
    tab_id: String,
) -> Result<(), String> {
    let label = {
        let mut guard = state
            .tabs
            .lock()
            .map_err(|_| "Browser manager lock poisoned.".to_string())?;
        guard.remove(&tab_id)
    };
    if let Some(lbl) = label {
        if let Some(webview) = app.get_webview(&lbl) {
            let _ = webview.hide();
            let _ = webview.close();
        }
    }
    Ok(())
}

#[tauri::command]
async fn browser_hide_all(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<BrowserManager>>,
) -> Result<(), String> {
    let labels: Vec<String> = {
        let guard = state
            .tabs
            .lock()
            .map_err(|_| "Browser manager lock poisoned.".to_string())?;
        guard.values().cloned().collect()
    };
    for lbl in labels {
        if let Some(webview) = app.get_webview(&lbl) {
            let _ = webview.hide();
        }
    }
    Ok(())
}

// =============================================================================
// Real Interactive PTY Terminal (`portable-pty`)
// =============================================================================

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtyOutputEvent {
    pub session_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtyExitEvent {
    pub session_id: String,
    pub code: Option<i32>,
}

/// Clamps terminal grid dimensions to safe POSIX / ConPTY bounds.
pub fn clamp_pty_dimensions(cols: u16, rows: u16) -> (u16, u16) {
    (cols.clamp(20, 400), rows.clamp(5, 200))
}

/// Decodes complete UTF-8 sequences from a streaming byte buffer while preserving trailing
/// incomplete multi-byte characters (such as CJK or emoji split across read boundaries).
pub fn drain_utf8_chunks(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    let mut offset = 0usize;
    while offset < pending.len() {
        match std::str::from_utf8(&pending[offset..]) {
            Ok(valid) => {
                out.push_str(valid);
                offset = pending.len();
                break;
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    if let Ok(prefix) = std::str::from_utf8(&pending[offset..offset + valid_len]) {
                        out.push_str(prefix);
                    }
                    offset += valid_len;
                }
                match err.error_len() {
                    Some(bad_len) => {
                        out.push('\u{fffd}');
                        offset += bad_len;
                    }
                    None => {
                        // Incomplete multi-byte UTF-8 sequence at end of chunk: retain for next read.
                        break;
                    }
                }
            }
        }
    }
    if offset > 0 {
        pending.drain(..offset);
    }
    out
}

fn resolve_default_shell() -> String {
    #[cfg(unix)]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            let trimmed = shell.trim();
            if !trimmed.is_empty() && Path::new(trimmed).exists() {
                return trimmed.to_string();
            }
        }
        for candidate in ["/bin/zsh", "/bin/bash", "/bin/sh"] {
            if Path::new(candidate).exists() {
                return candidate.to_string();
            }
        }
        "/bin/sh".to_string()
    }
    #[cfg(windows)]
    {
        "powershell.exe".to_string()
    }
}

fn resolve_pty_cwd(raw_cwd: &str) -> PathBuf {
    let trimmed = raw_cwd.trim();
    if !trimmed.is_empty() {
        let candidate = if let Some(rest) = trimmed.strip_prefix("~/") {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .map(|home| home.join(rest))
                .unwrap_or_else(|| PathBuf::from(trimmed))
        } else if trimmed == "~" {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(trimmed))
        } else {
            PathBuf::from(trimmed)
        };
        if candidate.is_dir() {
            return candidate;
        }
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home_path = PathBuf::from(home);
        if home_path.is_dir() {
            return home_path;
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

struct PtySession {
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

#[derive(Default)]
struct PtyManager {
    sessions: Mutex<HashMap<String, Arc<PtySession>>>,
}

impl PtyManager {
    fn kill_session(&self, session_id: &str) {
        let removed = self
            .sessions
            .lock()
            .ok()
            .and_then(|mut map| map.remove(session_id));
        if let Some(session) = removed {
            if let Ok(mut killer) = session.killer.lock() {
                let _ = killer.kill();
            }
        }
    }

    fn kill_all(&self) {
        let drained: Vec<Arc<PtySession>> = self
            .sessions
            .lock()
            .ok()
            .map(|mut map| map.drain().map(|(_, s)| s).collect())
            .unwrap_or_default();
        for session in drained {
            if let Ok(mut killer) = session.killer.lock() {
                let _ = killer.kill();
            }
        }
    }
}

#[tauri::command]
async fn pty_spawn(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<PtyManager>>,
    session_id: String,
    cwd: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let trimmed_id = session_id.trim().to_string();
    if trimmed_id.is_empty() {
        return Err("PTY session ID must not be empty.".to_string());
    }
    let manager = Arc::clone(state.inner());
    let (safe_cols, safe_rows) = clamp_pty_dimensions(cols, rows);

    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        // Terminate any prior session using the same ID cleanly before respawning.
        manager.kill_session(&trimmed_id);

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: safe_rows,
                cols: safe_cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| format!("Failed to open PTY: {err}"))?;

        let shell = resolve_default_shell();
        let resolved_cwd = resolve_pty_cwd(&cwd);
        let mut cmd = CommandBuilder::new(&shell);
        #[cfg(unix)]
        {
            if shell.ends_with("zsh") || shell.ends_with("bash") {
                cmd.arg("-l");
            }
        }
        cmd.cwd(&resolved_cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|err| format!("Failed to spawn shell ({shell}): {err}"))?;
        // Drop slave immediately so the master reader observes EOF cleanly on exit.
        drop(pair.slave);

        let killer = child.clone_killer();
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|err| format!("Failed to clone PTY reader: {err}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|err| format!("Failed to acquire PTY writer: {err}"))?;

        let session = Arc::new(PtySession {
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            killer: Mutex::new(killer),
        });

        {
            let mut map = manager
                .sessions
                .lock()
                .map_err(|_| "PTY manager lock poisoned.".to_string())?;
            map.insert(trimmed_id.clone(), Arc::clone(&session));
        }

        // Background output streaming thread
        let out_app = app.clone();
        let out_session_id = trimmed_id.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut pending = Vec::<u8>::new();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        pending.extend_from_slice(&buf[..n]);
                        let text = drain_utf8_chunks(&mut pending);
                        if !text.is_empty() {
                            let _ = out_app.emit(
                                "pty://output",
                                PtyOutputEvent {
                                    session_id: out_session_id.clone(),
                                    data: text,
                                },
                            );
                        }
                    }
                    Err(_) => break,
                }
            }
            if !pending.is_empty() {
                let tail = String::from_utf8_lossy(&pending).into_owned();
                if !tail.is_empty() {
                    let _ = out_app.emit(
                        "pty://output",
                        PtyOutputEvent {
                            session_id: out_session_id.clone(),
                            data: tail,
                        },
                    );
                }
            }
        });

        // Background child exit waiter thread
        let exit_app = app.clone();
        let exit_manager = Arc::clone(&manager);
        let exit_session_id = trimmed_id.clone();
        let exit_session_ref = Arc::clone(&session);
        thread::spawn(move || {
            let code = child.wait().ok().map(|status| status.exit_code() as i32);
            if let Ok(mut map) = exit_manager.sessions.lock() {
                if let Some(current) = map.get(&exit_session_id) {
                    if Arc::ptr_eq(current, &exit_session_ref) {
                        map.remove(&exit_session_id);
                    }
                }
            }
            let _ = exit_app.emit(
                "pty://exit",
                PtyExitEvent {
                    session_id: exit_session_id,
                    code,
                },
            );
        });

        Ok(())
    })
    .await
    .map_err(|err| format!("Failed to join PTY spawn task: {err}"))?
}

#[tauri::command]
fn pty_write(
    state: tauri::State<'_, Arc<PtyManager>>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let session = {
        let map = state
            .sessions
            .lock()
            .map_err(|_| "PTY manager lock poisoned.".to_string())?;
        map.get(&session_id).cloned()
    }
    .ok_or_else(|| "PTY session is not active.".to_string())?;

    let mut writer = session
        .writer
        .lock()
        .map_err(|_| "PTY writer lock poisoned.".to_string())?;
    writer
        .write_all(data.as_bytes())
        .map_err(|err| format!("Failed to write to PTY: {err}"))?;
    let _ = writer.flush();
    Ok(())
}

#[tauri::command]
fn pty_resize(
    state: tauri::State<'_, Arc<PtyManager>>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = {
        let map = state
            .sessions
            .lock()
            .map_err(|_| "PTY manager lock poisoned.".to_string())?;
        map.get(&session_id).cloned()
    };
    let Some(session) = session else {
        return Ok(());
    };
    let (safe_cols, safe_rows) = clamp_pty_dimensions(cols, rows);
    let master = session
        .master
        .lock()
        .map_err(|_| "PTY master lock poisoned.".to_string())?;
    master
        .resize(PtySize {
            rows: safe_rows,
            cols: safe_cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|err| format!("Failed to resize PTY: {err}"))
}

#[tauri::command]
fn pty_kill(state: tauri::State<'_, Arc<PtyManager>>, session_id: String) -> Result<(), String> {
    state.kill_session(&session_id);
    Ok(())
}

fn open_external_url_impl(url: &str) -> Result<(), String> {
    let safe_url = validate_external_http_url(url)?;

    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        c.arg(&safe_url);
        c
    };

    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(&safe_url);
        c
    };

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("rundll32");
        c.args(["url.dll,FileProtocolHandler", &safe_url])
            .creation_flags(CREATE_NO_WINDOW);
        c
    };

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("Failed to open external URL: {err}"))
}

fn open_directory_in_os_file_manager(dir: &Path) -> Result<(), String> {
    if !dir.exists() {
        std::fs::create_dir_all(dir)
            .map_err(|err| format!("Failed to create directory {}: {err}", dir.display()))?;
    }

    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        c.arg(dir);
        c
    };

    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(dir);
        c
    };

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("explorer");
        c.arg(dir).creation_flags(CREATE_NO_WINDOW);
        c
    };

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("Failed to reveal directory {}: {err}", dir.display()))
}

fn reveal_data_dir_impl(app: &tauri::AppHandle) -> Result<(), String> {
    let dir = resolve_persistent_data_dir(app)
        .ok_or_else(|| "Unable to resolve Fugue data directory.".to_string())?;
    open_directory_in_os_file_manager(&dir)
}

/// Opens a validated `http://` or `https://` URL in the user's default OS browser without extra plugins.
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    open_external_url_impl(&url)
}

/// Returns the resolved persistent Fugue data directory path (`FUGUE_DATA_DIR` or OS app data dir).
#[tauri::command]
fn get_data_dir_path(app: tauri::AppHandle) -> Result<String, String> {
    let dir = resolve_persistent_data_dir(&app)
        .ok_or_else(|| "Unable to resolve Fugue data directory.".to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Opens the persistent Fugue data directory in Finder / the OS file manager.
#[tauri::command]
fn reveal_data_dir(app: tauri::AppHandle) -> Result<(), String> {
    reveal_data_dir_impl(&app)
}

/// Routing target for native top-menu-bar item IDs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuActionTarget {
    OpenExternalUrl(&'static str),
    RevealDataDir,
    EmitFrontendAction(&'static str),
}

/// Maps native menu bar item IDs to either direct Rust actions or `"menu://action"` frontend events.
pub fn classify_menu_action(menu_id: &str) -> Option<MenuActionTarget> {
    match menu_id {
        "open-github" => Some(MenuActionTarget::OpenExternalUrl(
            "https://github.com/yoyoweny/Fugue",
        )),
        "open-releases" => Some(MenuActionTarget::OpenExternalUrl(
            "https://github.com/yoyoweny/Fugue/releases",
        )),
        "reveal-data-dir" => Some(MenuActionTarget::RevealDataDir),
        "check-updates" => Some(MenuActionTarget::EmitFrontendAction("check-updates")),
        "open-settings" => Some(MenuActionTarget::EmitFrontendAction("open-settings")),
        "new-chat" => Some(MenuActionTarget::EmitFrontendAction("new-chat")),
        "open-project" => Some(MenuActionTarget::EmitFrontendAction("open-project")),
        "toggle-sidebar" => Some(MenuActionTarget::EmitFrontendAction("toggle-sidebar")),
        "toggle-right-panel" => Some(MenuActionTarget::EmitFrontendAction("toggle-right-panel")),
        _ => None,
    }
}

fn handle_menu_event(app: &tauri::AppHandle, menu_id: &str) {
    match classify_menu_action(menu_id) {
        Some(MenuActionTarget::OpenExternalUrl(url)) => {
            let _ = open_external_url_impl(url);
        }
        Some(MenuActionTarget::RevealDataDir) => {
            let _ = reveal_data_dir_impl(app);
        }
        Some(MenuActionTarget::EmitFrontendAction(action_id)) => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            let _ = app.emit("menu://action", action_id);
        }
        None => {}
    }
}

/// Localized titles for the native desktop menu bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuLabels {
    pub app_name: &'static str,
    pub about: &'static str,
    pub check_updates: &'static str,
    pub settings: &'static str,
    pub services: &'static str,
    pub hide: &'static str,
    pub hide_others: &'static str,
    pub show_all: &'static str,
    pub quit: &'static str,
    pub file_menu: &'static str,
    pub new_chat: &'static str,
    pub open_project: &'static str,
    pub close_window: &'static str,
    pub edit_menu: &'static str,
    pub undo: &'static str,
    pub redo: &'static str,
    pub cut: &'static str,
    pub copy: &'static str,
    pub paste: &'static str,
    pub select_all: &'static str,
    pub view_menu: &'static str,
    pub toggle_sidebar: &'static str,
    pub toggle_right_panel: &'static str,
    pub fullscreen: &'static str,
    pub window_menu: &'static str,
    pub minimize: &'static str,
    pub zoom: &'static str,
    pub help_menu: &'static str,
    pub open_github: &'static str,
    pub open_releases: &'static str,
    pub reveal_data_dir: &'static str,
}

/// Returns true when the locale tag denotes Simplified/Traditional Chinese (`zh*`).
pub fn is_chinese_locale(locale: &str) -> bool {
    locale.trim().to_ascii_lowercase().starts_with("zh")
}

/// Resolves localized menu bar strings for `zh*` vs English (`en*`).
pub fn menu_labels_for_locale(locale: &str) -> MenuLabels {
    if is_chinese_locale(locale) {
        MenuLabels {
            app_name: "Fugue",
            about: "关于 Fugue",
            check_updates: "检查更新…",
            settings: "设置…",
            services: "服务",
            hide: "隐藏 Fugue",
            hide_others: "隐藏其他",
            show_all: "全部显示",
            quit: "退出 Fugue",
            file_menu: "文件",
            new_chat: "新建对话",
            open_project: "打开本地项目…",
            close_window: "关闭窗口",
            edit_menu: "编辑",
            undo: "撤销",
            redo: "重做",
            cut: "剪切",
            copy: "拷贝",
            paste: "粘贴",
            select_all: "全选",
            view_menu: "显示",
            toggle_sidebar: "切换侧边栏",
            toggle_right_panel: "切换右侧面板",
            fullscreen: "进入全屏",
            window_menu: "窗口",
            minimize: "最小化",
            zoom: "缩放",
            help_menu: "帮助",
            open_github: "GitHub 仓库",
            open_releases: "版本发布说明",
            #[cfg(target_os = "macos")]
            reveal_data_dir: "在访达中打开数据与日志目录",
            #[cfg(not(target_os = "macos"))]
            reveal_data_dir: "打开数据与日志目录",
        }
    } else {
        MenuLabels {
            app_name: "Fugue",
            about: "About Fugue",
            check_updates: "Check for Updates…",
            settings: "Settings…",
            services: "Services",
            hide: "Hide Fugue",
            hide_others: "Hide Others",
            show_all: "Show All",
            quit: "Quit Fugue",
            file_menu: "File",
            new_chat: "New Chat",
            open_project: "Open Local Project…",
            close_window: "Close Window",
            edit_menu: "Edit",
            undo: "Undo",
            redo: "Redo",
            cut: "Cut",
            copy: "Copy",
            paste: "Paste",
            select_all: "Select All",
            view_menu: "View",
            toggle_sidebar: "Toggle Sidebar",
            toggle_right_panel: "Toggle Right Panel",
            fullscreen: "Enter Full Screen",
            window_menu: "Window",
            minimize: "Minimize",
            zoom: "Zoom",
            help_menu: "Help",
            open_github: "Fugue on GitHub",
            open_releases: "Release Notes",
            reveal_data_dir: "Open Data & Logs Folder",
        }
    }
}

/// Parses raw locale strings (e.g. `"zh_CN.UTF-8"`, `"zh-Hans-CN"`, `"en_US"`) into `"zh-CN"` or `"en"`.
pub fn normalize_menu_locale(raw: &str) -> &'static str {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "en";
    }
    if is_chinese_locale(trimmed) {
        "zh-CN"
    } else {
        "en"
    }
}

fn detect_initial_os_locale() -> &'static str {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG", "APPLE_LOCALE"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("c") && !trimmed.eq_ignore_ascii_case("posix") {
                return normalize_menu_locale(trimmed);
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = Command::new("defaults")
            .args(["read", "-g", "AppleLanguages"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
        {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                for line in text.lines() {
                    let cleaned = line.trim().trim_matches(|c| c == '"' || c == ',' || c == '(' || c == ')').trim();
                    if !cleaned.is_empty() {
                        return normalize_menu_locale(cleaned);
                    }
                }
            }
        }
    }

    "en"
}

fn build_app_menu(app: &tauri::AppHandle, locale: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let labels = menu_labels_for_locale(locale);

    let about_meta = AboutMetadataBuilder::new()
        .name(Some(labels.app_name))
        .version(Some(env!("CARGO_PKG_VERSION")))
        .build();
    let about_item = PredefinedMenuItem::about(app, Some(labels.about), Some(about_meta))?;
    let check_updates_item = MenuItemBuilder::with_id("check-updates", labels.check_updates)
        .build(app)?;
    let settings_item = MenuItemBuilder::with_id("open-settings", labels.settings)
        .accelerator("CmdOrCtrl+,")
        .build(app)?;

    let new_chat_item = MenuItemBuilder::with_id("new-chat", labels.new_chat)
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let open_project_item = MenuItemBuilder::with_id("open-project", labels.open_project)
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let file_close_item = PredefinedMenuItem::close_window(app, Some(labels.close_window))?;

    #[cfg(target_os = "macos")]
    let app_submenu = {
        let services = PredefinedMenuItem::services(app, Some(labels.services))?;
        let hide = PredefinedMenuItem::hide(app, Some(labels.hide))?;
        let hide_others = PredefinedMenuItem::hide_others(app, Some(labels.hide_others))?;
        let show_all = PredefinedMenuItem::show_all(app, Some(labels.show_all))?;
        let quit = PredefinedMenuItem::quit(app, Some(labels.quit))?;
        SubmenuBuilder::new(app, labels.app_name)
            .item(&about_item)
            .separator()
            .item(&check_updates_item)
            .item(&settings_item)
            .separator()
            .item(&services)
            .separator()
            .item(&hide)
            .item(&hide_others)
            .item(&show_all)
            .separator()
            .item(&quit)
            .build()?
    };

    #[cfg(target_os = "macos")]
    let file_submenu = SubmenuBuilder::new(app, labels.file_menu)
        .item(&new_chat_item)
        .item(&open_project_item)
        .separator()
        .item(&file_close_item)
        .build()?;

    #[cfg(not(target_os = "macos"))]
    let file_submenu = {
        let quit = PredefinedMenuItem::quit(app, Some(labels.quit))?;
        SubmenuBuilder::new(app, labels.file_menu)
            .item(&new_chat_item)
            .item(&open_project_item)
            .separator()
            .item(&settings_item)
            .item(&check_updates_item)
            .separator()
            .item(&file_close_item)
            .item(&quit)
            .build()?
    };

    let edit_submenu = SubmenuBuilder::new(app, labels.edit_menu)
        .item(&PredefinedMenuItem::undo(app, Some(labels.undo))?)
        .item(&PredefinedMenuItem::redo(app, Some(labels.redo))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some(labels.cut))?)
        .item(&PredefinedMenuItem::copy(app, Some(labels.copy))?)
        .item(&PredefinedMenuItem::paste(app, Some(labels.paste))?)
        .item(&PredefinedMenuItem::select_all(app, Some(labels.select_all))?)
        .build()?;

    let toggle_sidebar_item = MenuItemBuilder::with_id("toggle-sidebar", labels.toggle_sidebar)
        .accelerator("CmdOrCtrl+B")
        .build(app)?;
    let toggle_right_panel_item =
        MenuItemBuilder::with_id("toggle-right-panel", labels.toggle_right_panel)
            .accelerator("CmdOrCtrl+I")
            .build(app)?;
    let view_submenu = SubmenuBuilder::new(app, labels.view_menu)
        .item(&toggle_sidebar_item)
        .item(&toggle_right_panel_item)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, Some(labels.fullscreen))?)
        .build()?;

    let window_submenu = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, labels.window_menu)
        .item(&PredefinedMenuItem::minimize(app, Some(labels.minimize))?)
        .item(&PredefinedMenuItem::maximize(app, Some(labels.zoom))?)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, Some(labels.close_window))?)
        .build()?;

    let open_github_item =
        MenuItemBuilder::with_id("open-github", labels.open_github).build(app)?;
    let open_releases_item =
        MenuItemBuilder::with_id("open-releases", labels.open_releases).build(app)?;
    let reveal_data_dir_item =
        MenuItemBuilder::with_id("reveal-data-dir", labels.reveal_data_dir).build(app)?;

    #[cfg(target_os = "macos")]
    let help_submenu = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, labels.help_menu)
        .item(&open_github_item)
        .item(&open_releases_item)
        .separator()
        .item(&reveal_data_dir_item)
        .build()?;

    #[cfg(not(target_os = "macos"))]
    let help_submenu = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, labels.help_menu)
        .item(&open_github_item)
        .item(&open_releases_item)
        .separator()
        .item(&reveal_data_dir_item)
        .separator()
        .item(&about_item)
        .build()?;

    #[cfg(target_os = "macos")]
    let menu = MenuBuilder::new(app)
        .items(&[
            &app_submenu,
            &file_submenu,
            &edit_submenu,
            &view_submenu,
            &window_submenu,
            &help_submenu,
        ])
        .build()?;

    #[cfg(not(target_os = "macos"))]
    let menu = MenuBuilder::new(app)
        .items(&[
            &file_submenu,
            &edit_submenu,
            &view_submenu,
            &window_submenu,
            &help_submenu,
        ])
        .build()?;

    Ok(menu)
}

/// Rebuilds and attaches the native top menu bar for the requested UI locale (`"zh-CN"` / `"en"`).
#[tauri::command]
fn set_menu_locale(app: tauri::AppHandle, locale: String) -> Result<(), String> {
    let menu = build_app_menu(&app, &locale)
        .map_err(|err| format!("Failed to build localized menu bar: {err}"))?;
    app.set_menu(menu)
        .map_err(|err| format!("Failed to apply localized menu bar: {err}"))?;
    Ok(())
}

/// Returns true when the executable resides inside a mounted macOS disk image (`/Volumes/...`)
/// or Gatekeeper App Translocation directory (`/AppTranslocation/`).
pub fn is_read_only_bundle_path(path: &Path) -> bool {
    let normalized = path.to_string_lossy();
    normalized.starts_with("/Volumes/") || normalized.contains("/AppTranslocation/")
}

fn is_current_bundle_read_only() -> bool {
    let Ok(exe_path) = std::env::current_exe() else {
        return false;
    };
    if is_read_only_bundle_path(&exe_path) {
        return true;
    }
    #[cfg(target_os = "macos")]
    {
        for ancestor in exe_path.ancestors() {
            if ancestor
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
            {
                if let Some(parent) = ancestor.parent() {
                    if let Ok(meta) = std::fs::metadata(parent) {
                        if meta.permissions().readonly() {
                            return true;
                        }
                    }
                }
                break;
            }
        }
    }
    false
}

fn format_install_error(err_msg: &str) -> String {
    let lower = err_msg.to_ascii_lowercase();
    if lower.contains("read-only")
        || lower.contains("read only")
        || lower.contains("permission denied")
        || lower.contains("operation not permitted")
        || lower.contains("erofs")
        || lower.contains("eacces")
    {
        format!(
            "READ_ONLY_VOLUME: Move Fugue.app to /Applications before installing in-app updates. ({err_msg})"
        )
    } else {
        format!("Failed to install update: {err_msg}")
    }
}

/// Returns the running desktop bundle version compiled into the Tauri host.
#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Checks GitHub Releases (`latest.json`) for a signed update newer than the running version.
#[tauri::command]
async fn check_for_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, UpdaterState>,
) -> Result<Option<AppUpdateInfo>, String> {
    let updater = app
        .updater()
        .map_err(|err| format!("Updater unavailable: {err}"))?;
    let maybe_update = updater
        .check()
        .await
        .map_err(|err| format!("Failed to check for updates: {err}"))?;

    let mut guard = state
        .pending
        .lock()
        .map_err(|_| "Updater state lock poisoned.".to_string())?;

    let Some(update) = maybe_update else {
        *guard = None;
        return Ok(None);
    };

    let date = update
        .raw_json
        .get("pub_date")
        .and_then(|v| v.as_str())
        .map(ToOwned::to_owned)
        .or_else(|| update.date.map(|d| d.to_string()));

    let info = AppUpdateInfo {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        body: update.body.clone(),
        date,
    };

    let existing_bytes = match guard.take() {
        Some(prev) if prev.update.version == update.version => prev.bytes,
        _ => None,
    };
    *guard = Some(PendingAppUpdate {
        update,
        bytes: existing_bytes,
    });

    Ok(Some(info))
}

/// Downloads and Ed25519-verifies the pending update payload while streaming throttled progress events.
#[tauri::command]
async fn download_app_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, UpdaterState>,
) -> Result<(), String> {
    let (update, already_downloaded_len) = {
        let guard = state
            .pending
            .lock()
            .map_err(|_| "Updater state lock poisoned.".to_string())?;
        let Some(pending) = guard.as_ref() else {
            return Err("No pending update available. Check for updates first.".to_string());
        };
        (
            pending.update.clone(),
            pending.bytes.as_ref().map(|b| b.len() as u64),
        )
    };

    if let Some(len) = already_downloaded_len {
        let _ = app.emit(
            "updater://progress",
            UpdaterProgressEvent {
                downloaded: len,
                total: Some(len),
            },
        );
        return Ok(());
    }

    let progress_app = app.clone();
    let mut downloaded: u64 = 0;
    let mut last_emit: Option<Instant> = None;

    let bytes = update
        .download(
            move |chunk_len, content_len| {
                downloaded = downloaded.saturating_add(chunk_len as u64);
                let now = Instant::now();
                let should_emit = match last_emit {
                    None => true,
                    Some(prev) => {
                        now.duration_since(prev) >= Duration::from_millis(80)
                            || content_len.is_some_and(|total| downloaded >= total)
                    }
                };
                if should_emit {
                    last_emit = Some(now);
                    let _ = progress_app.emit(
                        "updater://progress",
                        UpdaterProgressEvent {
                            downloaded,
                            total: content_len,
                        },
                    );
                }
            },
            || {},
        )
        .await
        .map_err(|err| format!("Failed to download update: {err}"))?;

    let total_bytes = bytes.len() as u64;
    {
        let mut guard = state
            .pending
            .lock()
            .map_err(|_| "Updater state lock poisoned.".to_string())?;
        *guard = Some(PendingAppUpdate {
            update,
            bytes: Some(bytes),
        });
    }

    let _ = app.emit(
        "updater://progress",
        UpdaterProgressEvent {
            downloaded: total_bytes,
            total: Some(total_bytes),
        },
    );

    Ok(())
}

/// Gracefully stops the local daemon (flushing SQLite WAL), installs the verified update bytes,
/// and relaunches the application.
#[tauri::command]
async fn install_downloaded_update(
    app: tauri::AppHandle,
    daemon_state: tauri::State<'_, Arc<DaemonManager>>,
    updater_state: tauri::State<'_, UpdaterState>,
) -> Result<(), String> {
    if is_current_bundle_read_only() {
        return Err(
            "READ_ONLY_VOLUME: Move Fugue.app to /Applications before installing in-app updates."
                .to_string(),
        );
    }

    let (update, bytes) = {
        let mut guard = updater_state
            .pending
            .lock()
            .map_err(|_| "Updater state lock poisoned.".to_string())?;
        let Some(mut pending) = guard.take() else {
            return Err("No downloaded update is ready to install.".to_string());
        };
        match pending.bytes.take() {
            Some(bytes) => (pending.update, bytes),
            None => {
                *guard = Some(pending);
                return Err(
                    "Update has not been downloaded yet. Download the update first.".to_string(),
                );
            }
        }
    };

    let daemon_manager = Arc::clone(daemon_state.inner());
    let stop_manager = Arc::clone(&daemon_manager);
    tauri::async_runtime::spawn_blocking(move || {
        stop_manager.terminate();
    })
    .await
    .map_err(|err| {
        daemon_manager.reset_exiting();
        format!("Failed to stop local daemon before update: {err}")
    })?;

    let install_update = update.clone();
    let install_result = tauri::async_runtime::spawn_blocking(move || {
        let res = install_update.install(&bytes);
        (res, bytes)
    })
    .await;

    match install_result {
        Ok((Ok(()), _)) => {
            app.restart();
        }
        Ok((Err(err), bytes)) => {
            if let Ok(mut guard) = updater_state.pending.lock() {
                *guard = Some(PendingAppUpdate {
                    update,
                    bytes: Some(bytes),
                });
            }
            daemon_manager.reset_exiting();
            Err(format_install_error(&err.to_string()))
        }
        Err(join_err) => {
            daemon_manager.reset_exiting();
            Err(format!("Update installer task failed: {join_err}"))
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let daemon_manager = Arc::new(DaemonManager::new());
    let browser_manager = Arc::new(BrowserManager::default());
    let pty_manager = Arc::new(PtyManager::default());
    let setup_manager = Arc::clone(&daemon_manager);
    let setup_browser = Arc::clone(&browser_manager);
    let setup_pty = Arc::clone(&pty_manager);
    let cleanup_manager = Arc::clone(&daemon_manager);
    let cleanup_pty = Arc::clone(&pty_manager);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            app.manage(Arc::clone(&setup_manager));
            app.manage(Arc::clone(&setup_browser));
            app.manage(Arc::clone(&setup_pty));
            app.manage(UpdaterState::default());

            let initial_locale = detect_initial_os_locale();
            let app_menu = build_app_menu(app.handle(), initial_locale)?;
            app.set_menu(app_menu)?;
            app.on_menu_event(|app_handle, event| {
                let menu_id: &str = event.id().as_ref();
                handle_menu_event(app_handle, menu_id);
            });

            // Spawn sidecar asynchronously so cold boot never blocks AppKit/window creation for up to 10s.
            let bg_manager = Arc::clone(&setup_manager);
            let bg_handle = app.handle().clone();
            thread::spawn(move || {
                let _ = bg_manager.ensure_started(&bg_handle);
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_daemon_connection,
            restart_daemon,
            pick_workspace_directory,
            pick_and_read_text_file,
            open_external_url,
            get_data_dir_path,
            reveal_data_dir,
            set_menu_locale,
            get_app_version,
            check_for_update,
            download_app_update,
            install_downloaded_update,
            browser_tab_open,
            browser_tab_bounds,
            browser_tab_navigate,
            browser_tab_action,
            browser_tab_close,
            browser_hide_all,
            pty_spawn,
            pty_write,
            pty_resize,
            pty_kill
        ])
        .build(tauri::generate_context!())
        .expect("Failed to build Fugue Tauri application");

    app.run(move |_app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            cleanup_pty.kill_all();
            cleanup_manager.terminate();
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
    fn parses_and_validates_node_semver_major_22_plus() {
        assert_eq!(parse_node_semver("v22.14.0"), Some((22, 14, 0)));
        assert_eq!(parse_node_semver("v23.1.2-nightly"), Some((23, 1, 2)));
        assert_eq!(parse_node_semver("20.18.1"), Some((20, 18, 1)));
        assert_eq!(parse_node_semver("default"), None);

        assert!(is_supported_node_version((22, 0, 0)));
        assert!(is_supported_node_version((22, 14, 0)));
        assert!(is_supported_node_version((24, 1, 0)));
        assert!(!is_supported_node_version((21, 7, 3)));
        assert!(!is_supported_node_version((20, 18, 1)));
        assert!(!is_supported_node_version((18, 20, 4)));
    }

    #[test]
    fn validates_external_http_urls_strictly() {
        assert_eq!(
            validate_external_http_url("https://docs.anthropic.com/en/docs?a=1&b=2"),
            Ok("https://docs.anthropic.com/en/docs?a=1&b=2".to_string())
        );
        assert_eq!(
            validate_external_http_url("  http://example.com/path#top  "),
            Ok("http://example.com/path#top".to_string())
        );
        assert!(validate_external_http_url("").is_err());
        assert!(validate_external_http_url("javascript:alert(1)").is_err());
        assert!(validate_external_http_url("file:///etc/passwd").is_err());
        assert!(validate_external_http_url("mailto:user@example.com").is_err());
        assert!(validate_external_http_url("https://").is_err());
        assert!(validate_external_http_url("https://example.com/bad url").is_err());
        assert!(validate_external_http_url("https://example.com/\nfoo").is_err());
    }

    #[test]
    fn stderr_ring_buffer_bounds_memory_and_keeps_tail() {
        let mut ring = StderrRingBuffer::default();
        for i in 0..400 {
            ring.push_line(format!("stderr-line-{i:04}-padding-0123456789abcdef\n"));
        }
        assert!(ring.total_bytes <= STDERR_RING_MAX_BYTES);
        let snap = ring.snapshot();
        assert!(snap.contains("stderr-line-0399"));
        assert!(!snap.contains("stderr-line-0000"));
    }

    #[cfg(unix)]
    #[test]
    fn graceful_termination_delivers_sigterm_before_sigkill() {
        // Spawn a shell process that catches SIGTERM and exits cleanly with code 0.
        let mut child = Command::new("sh")
            .args([
                "-c",
                "trap 'exit 0' TERM; printf 'ready\\n'; sleep 10 & wait $!",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn sh test child");

        // Wait until the trap is installed.
        let stdout = child.stdout.take().expect("stdout");
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        reader.read_line(&mut line).expect("read ready line");
        assert_eq!(line.trim(), "ready");

        let start = Instant::now();
        terminate_child_gracefully(&mut child, Duration::from_secs(2));
        let elapsed = start.elapsed();

        assert!(
            elapsed < Duration::from_secs(2),
            "expected graceful SIGTERM exit well before fallback timeout, took {elapsed:?}"
        );
        let status = child.try_wait().expect("try_wait").expect("reaped");
        assert!(
            status.success(),
            "expected clean exit code 0 from SIGTERM trap, got {status:?}"
        );
    }

    #[test]
    fn serializes_app_update_info_in_camel_case() {
        let info = AppUpdateInfo {
            version: "0.2.9".to_string(),
            current_version: "0.2.8".to_string(),
            body: Some("Native auto-updates".to_string()),
            date: Some("2026-12-15T20:00:00Z".to_string()),
        };
        let value = serde_json::to_value(&info).expect("serialize AppUpdateInfo");
        assert_eq!(value["version"], "0.2.9");
        assert_eq!(value["currentVersion"], "0.2.8");
        assert_eq!(value["body"], "Native auto-updates");
        assert_eq!(value["date"], "2026-12-15T20:00:00Z");
        assert!(value.get("current_version").is_none());

        let minimal = AppUpdateInfo {
            version: "0.2.9".to_string(),
            current_version: "0.2.8".to_string(),
            body: None,
            date: None,
        };
        let minimal_val = serde_json::to_value(&minimal).expect("serialize minimal AppUpdateInfo");
        assert!(minimal_val.get("body").is_none());
        assert!(minimal_val.get("date").is_none());
    }

    #[test]
    fn detects_read_only_bundle_paths() {
        assert!(is_read_only_bundle_path(Path::new(
            "/Volumes/Fugue/Fugue.app/Contents/MacOS/fugue-desktop"
        )));
        assert!(is_read_only_bundle_path(Path::new(
            "/private/var/folders/ab/cd/T/AppTranslocation/12345/d/Fugue.app/Contents/MacOS/fugue-desktop"
        )));
        assert!(!is_read_only_bundle_path(Path::new(
            "/Applications/Fugue.app/Contents/MacOS/fugue-desktop"
        )));
        assert!(!is_read_only_bundle_path(Path::new(
            "/Applications/Utilities/Fugue.app/Contents/MacOS/fugue-desktop"
        )));

        assert!(format_install_error("Read-only file system (os error 30)")
            .starts_with("READ_ONLY_VOLUME:"));
        assert!(format_install_error("Permission denied (os error 13)")
            .starts_with("READ_ONLY_VOLUME:"));
        assert!(!format_install_error("invalid signature").starts_with("READ_ONLY_VOLUME:"));
    }

    #[test]
    fn routes_native_menu_action_ids_and_data_dir_override() {
        assert_eq!(
            classify_menu_action("open-github"),
            Some(MenuActionTarget::OpenExternalUrl(
                "https://github.com/yoyoweny/Fugue"
            ))
        );
        assert_eq!(
            classify_menu_action("open-releases"),
            Some(MenuActionTarget::OpenExternalUrl(
                "https://github.com/yoyoweny/Fugue/releases"
            ))
        );
        assert_eq!(
            classify_menu_action("reveal-data-dir"),
            Some(MenuActionTarget::RevealDataDir)
        );
        for action_id in [
            "check-updates",
            "open-settings",
            "new-chat",
            "open-project",
            "toggle-sidebar",
            "toggle-right-panel",
        ] {
            assert_eq!(
                classify_menu_action(action_id),
                Some(MenuActionTarget::EmitFrontendAction(action_id))
            );
        }
        assert_eq!(classify_menu_action("unknown-menu-item"), None);

        assert_eq!(resolve_data_dir_override(None), None);
        assert_eq!(resolve_data_dir_override(Some("   ")), None);
        assert_eq!(
            resolve_data_dir_override(Some(" /var/tmp/fugue-data ")),
            Some(PathBuf::from("/var/tmp/fugue-data"))
        );
    }

    #[test]
    fn maps_menu_labels_for_chinese_and_english_locales() {
        assert_eq!(normalize_menu_locale("zh-CN"), "zh-CN");
        assert_eq!(normalize_menu_locale("zh_CN.UTF-8"), "zh-CN");
        assert_eq!(normalize_menu_locale("zh-Hans-CN"), "zh-CN");
        assert_eq!(normalize_menu_locale("en-US"), "en");
        assert_eq!(normalize_menu_locale(""), "en");

        let zh = menu_labels_for_locale("zh-CN");
        assert_eq!(zh.file_menu, "文件");
        assert_eq!(zh.edit_menu, "编辑");
        assert_eq!(zh.view_menu, "显示");
        assert_eq!(zh.window_menu, "窗口");
        assert_eq!(zh.help_menu, "帮助");
        assert_eq!(zh.about, "关于 Fugue");
        assert_eq!(zh.settings, "设置…");
        assert_eq!(zh.new_chat, "新建对话");
        assert_eq!(zh.toggle_right_panel, "切换右侧面板");

        let en = menu_labels_for_locale("en-US");
        assert_eq!(en.file_menu, "File");
        assert_eq!(en.edit_menu, "Edit");
        assert_eq!(en.view_menu, "View");
        assert_eq!(en.window_menu, "Window");
        assert_eq!(en.help_menu, "Help");
        assert_eq!(en.about, "About Fugue");
        assert_eq!(en.settings, "Settings…");
        assert_eq!(en.new_chat, "New Chat");
        assert_eq!(en.toggle_right_panel, "Toggle Right Panel");
    }

    #[test]
    fn detects_binary_vs_utf8_text_for_kb_file_picker() {
        assert!(!is_likely_binary_bytes(b"# Fugue Architecture\n\n\xe4\xb8\xad\xe6\x96\x87\xe6\x96\x87\xe6\xa1\xa3\n"));
        assert!(!is_likely_binary_bytes(b""));
        assert!(is_likely_binary_bytes(b"%PDF-1.7\n..."));
        assert!(is_likely_binary_bytes(b"PK\x03\x04docx-archive"));
        assert!(is_likely_binary_bytes(b"\x89PNG\r\n\x1a\npng-data"));
        assert!(is_likely_binary_bytes(b"hello\x00world"));
    }

    #[test]
    fn sanitizes_browser_labels_and_clamps_bounds_and_pty_sizes() {
        assert_eq!(
            sanitize_browser_webview_label("tab-1_abc"),
            Ok("fg-browser-tab-1_abc".to_string())
        );
        assert_eq!(
            sanitize_browser_webview_label("  tab/../../bad?1  "),
            Ok("fg-browser-tabbad1".to_string())
        );
        assert!(sanitize_browser_webview_label("   ///   ").is_err());

        assert_eq!(
            clamp_browser_bounds(-10.0, f64::NAN, 0.0, 500.0),
            (0.0, 0.0, 1.0, 500.0)
        );
        assert_eq!(clamp_pty_dimensions(4, 2), (20, 5));
        assert_eq!(clamp_pty_dimensions(120, 40), (120, 40));
        assert_eq!(clamp_pty_dimensions(999, 999), (400, 200));

        // Verify split multi-byte UTF-8 character across two reads decodes losslessly.
        let mut pending = vec![b'A', 0xe4, 0xb8];
        assert_eq!(drain_utf8_chunks(&mut pending), "A");
        assert_eq!(pending, vec![0xe4, 0xb8]);
        pending.extend_from_slice(&[0xad, b'!']);
        assert_eq!(drain_utf8_chunks(&mut pending), "中!");
        assert!(pending.is_empty());
    }
}
