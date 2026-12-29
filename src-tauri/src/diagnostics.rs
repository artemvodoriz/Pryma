//! Lightweight runtime logging and panic crash-report writer.
//!
//! Writes logs to the platform app log directory (`~/Library/Logs/com.pryma.editor/`
//! on macOS) in both debug and release builds so field crashes can be diagnosed:
//! - `pryma.log` (rotated to `pryma.log.prev` above 5 MB)
//! - `crash-<unix_ms>.log` (created by the Rust panic hook with backtrace and recent breadcrumbs)
//! - `session-active.log` (removed on clean exit; presence on next launch flags an unclean exit)

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;

const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
const MAX_BREADCRUMBS: usize = 120;
const MAX_MESSAGE_CHARS: usize = 4000;

const LOG_FILE_NAME: &str = "pryma.log";
const PREV_LOG_FILE_NAME: &str = "pryma.log.prev";
const SESSION_MARKER_NAME: &str = "session-active.log";
const REPORTED_CRASHES_NAME: &str = "reported-crashes.txt";
const REPORTS_DIR_NAME: &str = "reports";
const MAX_TAIL_LINES: usize = 300;
const MAX_IPS_BYTES: usize = 40 * 1024;
const MAX_IPS_AGE_SECS: u64 = 30 * 60;

struct DiagnosticsState {
  log_dir: PathBuf,
  log_file: Option<File>,
  log_size: u64,
  started_at: Instant,
  breadcrumbs: VecDeque<String>,
  session_id: u64,
  pending_crash_report: Option<String>,
}

static STATE: OnceLock<Mutex<DiagnosticsState>> = OnceLock::new();

fn unix_ms() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

/// Formats a UTC timestamp (`YYYY-MM-DDTHH:MM:SS.mmmZ`) without external crates.
fn format_utc_timestamp() -> String {
  let ms_total = unix_ms();
  let secs = ms_total / 1000;
  let millis = ms_total % 1000;

  let days = (secs / 86_400) as i64;
  let tod = secs % 86_400;
  let hour = tod / 3600;
  let minute = (tod % 3600) / 60;
  let second = tod % 60;

  // Howard Hinnant civil-from-days algorithm (days since 1970-01-01).
  let z = days + 719_468;
  let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
  let doe = (z - era * 146_097) as u64;
  let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
  let mut y = yoe as i64 + era * 400;
  let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  let mp = (5 * doy + 2) / 153;
  let d = doy - (153 * mp + 2) / 5 + 1;
  let m = if mp < 10 { mp + 3 } else { mp - 9 };
  if m <= 2 {
    y += 1;
  }

  format!("{y:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn sanitize_single_line(input: &str) -> String {
  let mut out = String::with_capacity(input.len().min(MAX_MESSAGE_CHARS));
  for (idx, ch) in input.chars().enumerate() {
    if idx >= MAX_MESSAGE_CHARS {
      out.push_str("...[truncated]");
      break;
    }
    match ch {
      '\r' => {}
      '\n' => out.push_str("\\n"),
      _ => out.push(ch),
    }
  }
  out
}

fn format_compact_utc_timestamp() -> String {
  format_utc_timestamp()
    .replace(['-', ':'], "")
    .replace('T', "-")
    .split('.')
    .next()
    .unwrap_or("unknown")
    .to_string()
}

fn read_log_tail(log_dir: &PathBuf, max_lines: usize) -> String {
  let path = log_dir.join(LOG_FILE_NAME);
  let Ok(content) = fs::read_to_string(path) else {
    return String::new();
  };
  let lines: Vec<&str> = content.lines().collect();
  let start = lines.len().saturating_sub(max_lines);
  lines[start..].join("\n")
}

fn find_new_crash_files(log_dir: &PathBuf) -> Vec<PathBuf> {
  let reported_raw = fs::read_to_string(log_dir.join(REPORTED_CRASHES_NAME)).unwrap_or_default();
  let reported: std::collections::HashSet<&str> = reported_raw.lines().collect();
  let mut found = Vec::new();
  if let Ok(entries) = fs::read_dir(log_dir) {
    for entry in entries.flatten() {
      let name = entry.file_name();
      let name_str = name.to_string_lossy();
      if name_str.starts_with("crash-")
        && name_str.ends_with(".log")
        && !reported.contains(name_str.as_ref())
      {
        found.push(entry.path());
      }
    }
  }
  found.sort();
  found
}

fn mark_crash_files_reported(log_dir: &PathBuf, files: &[PathBuf]) {
  if files.is_empty() {
    return;
  }
  let path = log_dir.join(REPORTED_CRASHES_NAME);
  if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
    for item in files {
      if let Some(name) = item.file_name().and_then(|n| n.to_str()) {
        let _ = writeln!(file, "{name}");
      }
    }
  }
}

#[cfg(target_os = "macos")]
fn collect_recent_macos_crash_reports() -> Vec<(String, String)> {
  let Some(home) = std::env::var_os("HOME") else {
    return Vec::new();
  };
  let diag_dir = PathBuf::from(home).join("Library/Logs/DiagnosticReports");
  let Ok(entries) = fs::read_dir(diag_dir) else {
    return Vec::new();
  };
  let now = SystemTime::now();
  let mut candidates: Vec<(SystemTime, PathBuf)> = Vec::new();
  for entry in entries.flatten() {
    let path = entry.path();
    let name = entry.file_name().to_string_lossy().to_string();
    let matches_app = name.starts_with("Pryma")
      || name.starts_with("app-")
      || name.starts_with("com.apple.WebKit.WebContent");
    if !matches_app || !(name.ends_with(".ips") || name.ends_with(".crash")) {
      continue;
    }
    let Ok(meta) = entry.metadata() else {
      continue;
    };
    let Ok(modified) = meta.modified() else {
      continue;
    };
    let age_ok = now
      .duration_since(modified)
      .map(|d| d.as_secs() <= MAX_IPS_AGE_SECS)
      .unwrap_or(false);
    if age_ok {
      candidates.push((modified, path));
    }
  }
  candidates.sort_by(|a, b| b.0.cmp(&a.0));
  let mut out = Vec::new();
  for (_, path) in candidates.into_iter().take(2) {
    if let Ok(mut text) = fs::read_to_string(&path) {
      if text.len() > MAX_IPS_BYTES {
        let mut cut = MAX_IPS_BYTES;
        while cut > 0 && !text.is_char_boundary(cut) {
          cut -= 1;
        }
        text.truncate(cut);
        text.push_str("\n...[truncated]\n");
      }
      let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("report.ips")
        .to_string();
      out.push((name, text));
    }
  }
  out
}

#[cfg(not(target_os = "macos"))]
fn collect_recent_macos_crash_reports() -> Vec<(String, String)> {
  Vec::new()
}

fn build_combined_crash_report(
  log_dir: &PathBuf,
  previous_marker: Option<&str>,
  new_crash_files: &[PathBuf],
  log_tail: &str,
) -> Option<String> {
  if previous_marker.is_none() && new_crash_files.is_empty() {
    return None;
  }

  let reports_dir = log_dir.join(REPORTS_DIR_NAME);
  let _ = fs::create_dir_all(&reports_dir);

  let mut out = String::new();
  out.push_str("=== PRYMA CRASH REPORT BUNDLE ===\n");
  out.push_str(&format!("generated_at: {}\n", format_utc_timestamp()));
  out.push_str(&format!("version: {}\n", env!("CARGO_PKG_VERSION")));
  out.push_str(&format!(
    "platform: {} / {}\n\n",
    std::env::consts::OS,
    std::env::consts::ARCH
  ));

  if let Some(marker) = previous_marker {
    out.push_str("--- PREVIOUS SESSION MARKER (UNCLEAN EXIT) ---\n");
    out.push_str(marker.trim());
    out.push_str("\n\n");
  }

  for crash_path in new_crash_files {
    let name = crash_path
      .file_name()
      .and_then(|n| n.to_str())
      .unwrap_or("crash.log");
    out.push_str(&format!("--- RUST PANIC REPORT: {name} ---\n"));
    if let Ok(content) = fs::read_to_string(crash_path) {
      out.push_str(&content);
    }
    out.push_str("\n\n");
  }

  if !log_tail.is_empty() {
    out.push_str("--- RECENT PRYMA LOG (LAST LINES) ---\n");
    out.push_str(log_tail);
    out.push_str("\n\n");
  }

  for (name, text) in collect_recent_macos_crash_reports() {
    out.push_str(&format!("--- MACOS DIAGNOSTIC REPORT: {name} ---\n"));
    out.push_str(&text);
    out.push_str("\n\n");
  }

  let report_name = format!("Pryma-crash-{}.txt", format_compact_utc_timestamp());
  let report_path = reports_dir.join(report_name);
  if fs::write(&report_path, out.as_bytes()).is_ok() {
    mark_crash_files_reported(log_dir, new_crash_files);
    return Some(report_path.to_string_lossy().to_string());
  }
  None
}

fn open_log_file(log_dir: &PathBuf) -> (Option<File>, u64) {
  let path = log_dir.join(LOG_FILE_NAME);
  let existing_len = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
  if existing_len >= MAX_LOG_BYTES {
    let prev = log_dir.join(PREV_LOG_FILE_NAME);
    let _ = fs::remove_file(&prev);
    let _ = fs::rename(&path, &prev);
  }

  let file = OpenOptions::new()
    .create(true)
    .append(true)
    .open(&path)
    .ok();
  let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
  (file, size)
}

fn write_line_locked(state: &mut DiagnosticsState, level: &str, source: &str, message: &str) {
  let ts = format_utc_timestamp();
  let lvl = level.to_ascii_uppercase();
  let clean_src = sanitize_single_line(source);
  let clean_msg = sanitize_single_line(message);
  let line = format!("[{ts}] [{lvl}] [{clean_src}] {clean_msg}\n");

  if state.breadcrumbs.len() >= MAX_BREADCRUMBS {
    state.breadcrumbs.pop_front();
  }
  state.breadcrumbs.push_back(line.trim_end().to_string());

  if state.log_size >= MAX_LOG_BYTES {
    state.log_file = None;
    let (file, size) = open_log_file(&state.log_dir);
    state.log_file = file;
    state.log_size = size;
  }

  if let Some(file) = state.log_file.as_mut() {
    if file.write_all(line.as_bytes()).is_ok() {
      state.log_size += line.len() as u64;
      let _ = file.flush();
    }
  }
}

fn write_session_marker(log_dir: &PathBuf, session_id: u64, uptime_s: u64, summary: &str) {
  let path = log_dir.join(SESSION_MARKER_NAME);
  let ts = format_utc_timestamp();
  let content = format!(
    "session_id={session_id}\nupdated_at={ts}\nuptime_s={uptime_s}\nversion={}\nos={} arch={}\nsummary={}\n",
    env!("CARGO_PKG_VERSION"),
    std::env::consts::OS,
    std::env::consts::ARCH,
    sanitize_single_line(summary)
  );
  let _ = fs::write(path, content);
}

fn install_panic_hook(log_dir: PathBuf) {
  let prev_hook = std::panic::take_hook();
  std::panic::set_hook(Box::new(move |info| {
    let ts = format_utc_timestamp();
    let ms = unix_ms();
    let backtrace = std::backtrace::Backtrace::force_capture();
    let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
      (*s).to_string()
    } else if let Some(s) = info.payload().downcast_ref::<String>() {
      s.clone()
    } else {
      "non-string panic payload".to_string()
    };
    let location = info
      .location()
      .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
      .unwrap_or_else(|| "unknown location".to_string());
    let thread_name = std::thread::current()
      .name()
      .unwrap_or("unnamed")
      .to_string();

    let mut report = String::new();
    report.push_str("=== PRYMA CRASH REPORT (RUST PANIC) ===\n");
    report.push_str(&format!("timestamp: {ts}\n"));
    report.push_str(&format!("version: {}\n", env!("CARGO_PKG_VERSION")));
    report.push_str(&format!(
      "platform: {} / {}\n",
      std::env::consts::OS,
      std::env::consts::ARCH
    ));
    report.push_str(&format!("thread: {thread_name}\n"));
    report.push_str(&format!("location: {location}\n"));
    report.push_str(&format!("panic: {payload}\n\n"));

    if let Some(lock) = STATE.get() {
      if let Ok(mut state) = lock.try_lock() {
        write_line_locked(
          &mut state,
          "fatal",
          "panic",
          &format!("{payload} at {location} (thread={thread_name})"),
        );
        report.push_str("--- RECENT LOG BREADCRUMBS ---\n");
        for item in &state.breadcrumbs {
          report.push_str(item);
          report.push('\n');
        }
        report.push('\n');
      }
    }

    report.push_str("--- BACKTRACE ---\n");
    report.push_str(&format!("{backtrace}\n"));

    let crash_path = log_dir.join(format!("crash-{ms}.log"));
    let _ = fs::write(&crash_path, report.as_bytes());
    let _ = OpenOptions::new()
      .create(true)
      .append(true)
      .open(log_dir.join(LOG_FILE_NAME))
      .and_then(|mut f| {
        let _ = writeln!(f, "[{ts}] [FATAL] [panic] Wrote crash report to {}", crash_path.display());
        f.flush()
      });

    prev_hook(info);
  }));
}

/// Initializes file logging, previous-session unclean-exit detection, and panic crash reports.
pub fn init(app: &tauri::AppHandle) {
  if STATE.get().is_some() {
    return;
  }

  let log_dir = app
    .path()
    .app_log_dir()
    .unwrap_or_else(|_| std::env::temp_dir().join("com.pryma.editor").join("logs"));
  let _ = fs::create_dir_all(&log_dir);

  let previous_marker = fs::read_to_string(log_dir.join(SESSION_MARKER_NAME)).ok();
  let new_crash_files = find_new_crash_files(&log_dir);
  let previous_log_tail = if previous_marker.is_some() || !new_crash_files.is_empty() {
    read_log_tail(&log_dir, MAX_TAIL_LINES)
  } else {
    String::new()
  };
  let pending_crash_report = build_combined_crash_report(
    &log_dir,
    previous_marker.as_deref(),
    &new_crash_files,
    &previous_log_tail,
  );

  let (log_file, log_size) = open_log_file(&log_dir);
  let session_id = unix_ms();

  let mut state = DiagnosticsState {
    log_dir: log_dir.clone(),
    log_file,
    log_size,
    started_at: Instant::now(),
    breadcrumbs: VecDeque::with_capacity(MAX_BREADCRUMBS),
    session_id,
    pending_crash_report,
  };

  write_line_locked(
    &mut state,
    "info",
    "session",
    &format!(
      "=== Pryma v{} started (session={session_id}, os={}, arch={}, debug={}, log_dir={}) ===",
      env!("CARGO_PKG_VERSION"),
      std::env::consts::OS,
      std::env::consts::ARCH,
      cfg!(debug_assertions),
      log_dir.display()
    ),
  );

  if let Some(marker) = previous_marker {
    write_line_locked(
      &mut state,
      "warn",
      "session",
      &format!("Previous session ended uncleanly (possible crash or force-quit): {marker}"),
    );
  }
  if let Some(report_path) = state.pending_crash_report.clone() {
    write_line_locked(
      &mut state,
      "info",
      "session",
      &format!("Created ready-to-send crash report: {report_path}"),
    );
  }

  write_session_marker(&log_dir, session_id, 0, "startup");
  let _ = STATE.set(Mutex::new(state));
  install_panic_hook(log_dir);
}

/// Writes a structured diagnostic line to `pryma.log`.
pub fn log(level: &str, source: &str, message: &str) {
  let Some(lock) = STATE.get() else {
    return;
  };
  if let Ok(mut state) = lock.lock() {
    write_line_locked(&mut state, level, source, message);
  }
}

#[derive(Clone, serde::Serialize)]
struct RecoverableErrorPayload {
  source: String,
  summary: String,
  details: String,
}

/// Emits a one-off recoverable error notification to the frontend so the user
/// can choose to export and share a ready-to-send issue report.
pub fn emit_recoverable_error(
  window: &tauri::WebviewWindow,
  source: &str,
  summary: &str,
  details: &str,
) {
  use tauri::Emitter;
  let _ = window.emit(
    "diagnostics:recoverable-error",
    RecoverableErrorPayload {
      source: source.to_string(),
      summary: summary.to_string(),
      details: details.to_string(),
    },
  );
}

fn build_issue_report(source: &str, summary: &str, details: &str) -> Result<String, String> {
  let log_dir = {
    let lock = STATE
      .get()
      .ok_or_else(|| "Diagnostics are not initialized".to_string())?;
    let state = lock
      .lock()
      .map_err(|_| "Diagnostics state lock failed".to_string())?;
    state.log_dir.clone()
  };

  let reports_dir = log_dir.join(REPORTS_DIR_NAME);
  fs::create_dir_all(&reports_dir).map_err(|e| format!("Failed to create reports directory: {e}"))?;

  let log_tail = read_log_tail(&log_dir, MAX_TAIL_LINES);
  let mut out = String::new();
  out.push_str("=== PRYMA ISSUE REPORT (RECOVERED ERROR) ===\n");
  out.push_str(&format!("generated_at: {}\n", format_utc_timestamp()));
  out.push_str(&format!("version: {}\n", env!("CARGO_PKG_VERSION")));
  out.push_str(&format!(
    "platform: {} / {}\n\n",
    std::env::consts::OS,
    std::env::consts::ARCH
  ));
  out.push_str("--- ERROR DETAILS ---\n");
  out.push_str(&format!("source: {source}\n"));
  out.push_str(&format!("summary: {summary}\n"));
  out.push_str(&format!("details: {details}\n\n"));

  if !log_tail.is_empty() {
    out.push_str("--- RECENT PRYMA LOG (LAST LINES) ---\n");
    out.push_str(&log_tail);
    out.push('\n');
  }

  let report_name = format!("Pryma-issue-{}.txt", format_compact_utc_timestamp());
  let report_path = reports_dir.join(report_name);
  fs::write(&report_path, out.as_bytes())
    .map_err(|e| format!("Failed to write issue report: {e}"))?;
  Ok(report_path.to_string_lossy().to_string())
}

/// Marks the active session as cleanly exited and removes the crash-detection marker.
pub fn mark_clean_exit(reason: &str) {
  let Some(lock) = STATE.get() else {
    return;
  };
  if let Ok(mut state) = lock.lock() {
    let uptime_s = state.started_at.elapsed().as_secs();
    write_line_locked(
      &mut state,
      "info",
      "session",
      &format!("Clean exit (reason={reason}, uptime_s={uptime_s})"),
    );
    let _ = fs::remove_file(state.log_dir.join(SESSION_MARKER_NAME));
  }
}

#[tauri::command]
pub fn log_client_event(level: String, source: String, message: String) {
  log(&level, &source, &message);
}

#[tauri::command]
pub fn record_heartbeat(summary: String) {
  let Some(lock) = STATE.get() else {
    return;
  };
  if let Ok(mut state) = lock.lock() {
    let uptime_s = state.started_at.elapsed().as_secs();
    write_line_locked(
      &mut state,
      "info",
      "heartbeat",
      &format!("uptime_s={uptime_s} {summary}"),
    );
    write_session_marker(&state.log_dir, state.session_id, uptime_s, &summary);
  }
}

#[tauri::command]
pub fn get_pending_crash_report() -> Option<String> {
  let lock = STATE.get()?;
  lock.lock().ok()?.pending_crash_report.clone()
}

#[tauri::command]
pub fn dismiss_pending_crash_report() {
  if let Some(lock) = STATE.get() {
    if let Ok(mut state) = lock.lock() {
      state.pending_crash_report = None;
    }
  }
}

#[tauri::command]
pub fn create_issue_report(
  source: String,
  summary: String,
  details: String,
) -> Result<String, String> {
  build_issue_report(&source, &summary, &details)
}
