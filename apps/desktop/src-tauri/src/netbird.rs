//! NetBird control from inside the app: read the status, install the client,
//! join with a setup key, turn it on/off.
//!
//! Like tailscale.rs this drives the official `netbird` CLI, which already
//! knows how to reach the NetBird daemon on every desktop OS. Status is
//! reported in the same shape as Tailscale's so the UI and the startup checks
//! treat both networks alike.

use crate::tailscale::{command, run, text, TailscaleActionResult as ActionResult, TailscaleStatus as Status};
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

/// Locate the CLI: well-known install paths first, then PATH.
pub fn find_cli() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "macos")]
    candidates.extend(
        [
            "/Applications/NetBird.app/Contents/MacOS/netbird",
            "/usr/local/bin/netbird",
            "/opt/homebrew/bin/netbird",
        ]
        .map(PathBuf::from),
    );
    #[cfg(windows)]
    for var in ["ProgramFiles", "ProgramW6432"] {
        if let Some(dir) = std::env::var_os(var) {
            candidates.push(PathBuf::from(dir).join("Netbird").join("netbird.exe"));
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    candidates.extend(["/usr/bin/netbird", "/usr/local/bin/netbird", "/usr/sbin/netbird"].map(PathBuf::from));
    if let Some(found) = candidates.into_iter().find(|p| p.is_file()) {
        return Some(found);
    }
    let exe = if cfg!(windows) { "netbird.exe" } else { "netbird" };
    std::env::var_os("PATH")
        .and_then(|paths| std::env::split_paths(&paths).map(|dir| dir.join(exe)).find(|p| p.is_file()))
}

fn blank(state: &str, installed: bool, error: Option<String>) -> Status {
    Status {
        installed,
        state: state.into(),
        ips: vec![],
        dns_name: None,
        auth_url: None,
        health: vec![],
        error,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Raw {
    #[serde(default)]
    daemon_status: String,
    #[serde(default)]
    netbird_ip: String,
    #[serde(default)]
    fqdn: String,
    management: Option<Endpoint>,
}

#[derive(Deserialize)]
struct Endpoint {
    #[serde(default)]
    connected: bool,
    #[serde(default)]
    error: String,
}

/// Map `netbird status --json` onto the shared states: Running, NeedsLogin,
/// Starting, Stopped.
pub fn parse_status(json: &str) -> Result<Status, String> {
    let raw: Raw = serde_json::from_str(json).map_err(|e| format!("unreadable NetBird status: {e}"))?;
    let state = match raw.daemon_status.as_str() {
        "Connected" => "Running",
        "NeedsLogin" | "SessionExpired" | "LoginFailed" => "NeedsLogin",
        "Connecting" => "Starting",
        _ => "Stopped",
    };
    let mut s = blank(state, true, None);
    if let Some(ip) = raw.netbird_ip.split('/').next().filter(|ip| !ip.is_empty()) {
        s.ips.push(ip.to_string());
    }
    s.dns_name = Some(raw.fqdn.trim_end_matches('.').to_string()).filter(|d| !d.is_empty());
    if let Some(m) = raw.management.filter(|m| !m.connected && !m.error.is_empty()) {
        s.health.push(plain_error(&m.error));
    }
    Ok(s)
}

/// gRPC errors are long; keep the part after "desc = ".
fn plain_error(e: &str) -> String {
    e.rsplit("desc = ").next().unwrap_or(e).trim().to_string()
}

pub fn status() -> Status {
    let Some(cli) = find_cli() else { return blank("NotInstalled", false, None) };
    let mut cmd = command(&cli);
    cmd.args(["status", "--json"]);
    match run(cmd, Duration::from_secs(10)) {
        Ok(out) if out.status.success() => parse_status(&String::from_utf8_lossy(&out.stdout))
            .unwrap_or_else(|e| blank("Unknown", true, Some(e))),
        Ok(out) => {
            let t = text(&out);
            if t.contains("daemon") || t.contains("connect") {
                blank("DaemonDown", true, Some("The NetBird service isn't running.".into()))
            } else {
                blank("Unknown", true, Some(first_line(&t)))
            }
        }
        Err(e) => blank("Unknown", true, Some(e.to_string())),
    }
}

fn first_line(t: &str) -> String {
    t.lines().next().unwrap_or("").to_string()
}

fn fail(status: Status, message: impl Into<String>) -> ActionResult {
    ActionResult { ok: false, status, message: Some(message.into()) }
}

/// Only https management servers: the setup key travels to it.
fn valid_management_url(u: &str) -> bool {
    u.starts_with("https://") && u.len() > 8 && !u.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'')
}

/// Join (or reconnect). With a setup key the device joins without a browser;
/// without one, a device that needs to sign in gets NetBird's own browser
/// login, left running in the background until it completes.
pub fn up(setup_key: Option<String>, management_url: Option<String>) -> ActionResult {
    let Some(cli) = find_cli() else {
        return fail(blank("NotInstalled", false, None), "NetBird isn't installed on this computer.");
    };
    let before = status();
    if before.state == "Running" && setup_key.is_none() {
        return ActionResult { ok: true, status: before, message: None };
    }
    if before.state == "DaemonDown" {
        return fail(before, "The NetBird service isn't running. Restart NetBird (or this computer) and try again.");
    }

    let mut cmd = command(&cli);
    cmd.arg("up");
    if let Some(url) = management_url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
        if !valid_management_url(url) {
            return fail(before, "The NetBird server address must start with https://.");
        }
        cmd.args(["--management-url", url]);
    }

    let key = setup_key.as_deref().map(str::trim).filter(|k| !k.is_empty());
    let Some(key) = key else {
        if before.state == "NeedsLogin" {
            // `netbird up` opens the browser itself and waits for the login.
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
            return match cmd.spawn() {
                Ok(_) => ActionResult {
                    ok: true,
                    status: blank("Starting", true, None),
                    message: Some("Finish signing in to NetBird in your browser.".into()),
                },
                Err(e) => fail(before, e.to_string()),
            };
        }
        return finish(run(cmd, Duration::from_secs(45)));
    };
    if !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return fail(before, "That setup key doesn't look right. Copy it again from your invite.");
    }

    // Pass the key in a private file so it never shows in the process list.
    let path = std::env::temp_dir().join(format!("vault-netbird-{}.key", std::process::id()));
    if let Err(e) = write_private(&path, key) {
        return fail(before, format!("Couldn't prepare the setup key: {e}"));
    }
    cmd.arg("--setup-key-file").arg(&path);
    let out = run(cmd, Duration::from_secs(45));
    let _ = std::fs::remove_file(&path);
    finish(out)
}

fn write_private(path: &std::path::Path, contents: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)?.write_all(contents.as_bytes())
}

fn finish(out: std::io::Result<std::process::Output>) -> ActionResult {
    let after = status();
    match out {
        Ok(o) if o.status.success() => ActionResult { ok: true, status: after, message: None },
        Ok(o) => {
            let t = text(&o);
            let msg = if t.contains("setup key") || t.contains("invalid") {
                "NetBird didn't accept that setup key. It may have expired or been used up; ask for a new invite.".into()
            } else {
                plain_error(&first_line(&t))
            };
            fail(after, msg)
        }
        Err(e) => fail(after, e.to_string()),
    }
}

pub fn down() -> ActionResult {
    let Some(cli) = find_cli() else {
        return fail(blank("NotInstalled", false, None), "NetBird isn't installed on this computer.");
    };
    let mut cmd = command(&cli);
    cmd.arg("down");
    finish(run(cmd, Duration::from_secs(20)))
}

/// Official installers from NetBird's own download service.
#[cfg(windows)]
const INSTALLER: (&str, &str) = (
    if cfg!(target_arch = "aarch64") { "https://pkgs.netbird.io/windows/msi/arm64" } else { "https://pkgs.netbird.io/windows/msi/x64" },
    "netbird.msi",
);
#[cfg(target_os = "macos")]
const INSTALLER: (&str, &str) = ("https://pkgs.netbird.io/macos/universal", "netbird.pkg");
#[cfg(target_os = "linux")]
const INSTALLER: (&str, &str) = ("https://pkgs.netbird.io/install.sh", "netbird-install.sh");

/// Download NetBird's official installer and run it with the system's own
/// administrator prompt (UAC, macOS password dialog, polkit). The VPN adapter
/// needs admin rights once; after that the app drives NetBird as a normal user.
pub async fn install() -> ActionResult {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    {
        if find_cli().is_some() {
            return ActionResult { ok: true, status: status(), message: None };
        }
        let (url, name) = INSTALLER;
        let dir = std::env::temp_dir().join(format!("vault-netbird-{}", std::process::id()));
        let path = dir.join(name);
        let bytes = match download(url).await {
            Ok(b) => b,
            Err(e) => return fail(blank("NotInstalled", false, None), format!("Couldn't download NetBird: {e}")),
        };
        if let Err(e) = std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&path, &bytes)) {
            return fail(blank("NotInstalled", false, None), format!("Couldn't save the NetBird installer: {e}"));
        }
        let result = tauri::async_runtime::spawn_blocking(move || run_installer(&path)).await;
        let _ = std::fs::remove_dir_all(&dir);
        let after = tauri::async_runtime::spawn_blocking(status).await.unwrap_or_else(|_| blank("Unknown", false, None));
        match result {
            Ok(Ok(())) if after.installed => ActionResult { ok: true, status: after, message: None },
            Ok(Ok(())) => fail(after, "The installer finished, but NetBird wasn't found. Try restarting the app."),
            Ok(Err(e)) => fail(after, e),
            Err(e) => fail(after, e.to_string()),
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    fail(blank("NotInstalled", false, None), "Install the NetBird app from your app store.")
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
async fn download(url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("the download server answered {}", resp.status()));
    }
    resp.bytes().await.map(|b| b.to_vec()).map_err(|e| e.to_string())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn elevated(cmd: std::process::Command) -> Result<(), String> {
    let out = run(cmd, Duration::from_secs(600)).map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        let t = text(&out);
        Err(if t.to_lowercase().contains("cancel") || out.status.code() == Some(126) {
            "Installing NetBird was cancelled.".into()
        } else {
            format!("The NetBird installer didn't finish: {}", first_line(&t))
        })
    }
}

#[cfg(windows)]
fn run_installer(path: &std::path::Path) -> Result<(), String> {
    // Start-Process -Verb RunAs shows the UAC prompt; msiexec /qn installs
    // and starts the NetBird service without further questions.
    let p = path.to_string_lossy().replace('\'', "''");
    let mut cmd = command(std::path::Path::new("powershell.exe"));
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        &format!(
            "$p = Start-Process msiexec.exe -ArgumentList '/i','\"{p}\"','/qn','/norestart' -Verb RunAs -Wait -PassThru; exit $p.ExitCode"
        ),
    ]);
    elevated(cmd)
}

#[cfg(target_os = "macos")]
fn run_installer(path: &std::path::Path) -> Result<(), String> {
    let p = path.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"").replace('\'', "'\\''");
    let script = format!(
        "do shell script \"/usr/sbin/installer -pkg '{p}' -target /\" with prompt \"Vault Finance is installing NetBird to reach your server securely.\" with administrator privileges"
    );
    let mut cmd = command(std::path::Path::new("/usr/bin/osascript"));
    cmd.args(["-e", &script]);
    elevated(cmd)
}

#[cfg(target_os = "linux")]
fn run_installer(path: &std::path::Path) -> Result<(), String> {
    // pkexec shows the desktop's own password prompt. NetBird's install.sh
    // adds its package repository and installs + starts the service.
    let mut cmd = command(std::path::Path::new("pkexec"));
    cmd.arg("/bin/sh").arg(path);
    elevated(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connected_status_maps_to_running() {
        let s = parse_status(
            r#"{"daemonStatus":"Connected","netbirdIp":"10.99.0.3/16","fqdn":"laptop.netbird.selfhosted.",
               "management":{"connected":true,"error":""}}"#,
        )
        .unwrap();
        assert_eq!(s.state, "Running");
        assert_eq!(s.ips, ["10.99.0.3"]);
        assert_eq!(s.dns_name.as_deref(), Some("laptop.netbird.selfhosted"));
        assert!(s.health.is_empty());
    }

    #[test]
    fn expired_login_needs_login_with_plain_error() {
        let s = parse_status(
            r#"{"daemonStatus":"NeedsLogin","netbirdIp":"","fqdn":"",
               "management":{"connected":false,"error":"rpc error: code = PermissionDenied desc = peer login has expired, please log in once more"}}"#,
        )
        .unwrap();
        assert_eq!(s.state, "NeedsLogin");
        assert_eq!(s.health, ["peer login has expired, please log in once more"]);
    }

    #[test]
    fn idle_is_stopped_and_connecting_is_starting() {
        assert_eq!(parse_status(r#"{"daemonStatus":"Idle"}"#).unwrap().state, "Stopped");
        assert_eq!(parse_status(r#"{"daemonStatus":"Connecting"}"#).unwrap().state, "Starting");
    }

    #[test]
    fn management_url_must_be_https() {
        assert!(valid_management_url("https://netbird.example.com"));
        assert!(!valid_management_url("http://netbird.example.com"));
        assert!(!valid_management_url("https://x y"));
    }
}
