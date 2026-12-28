use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(serde::Serialize)]
pub struct UserFontEntry {
  pub file_name: String,
  pub size_bytes: u64,
}

fn is_allowed_font_ext(name: &str) -> bool {
  let lower = name.to_ascii_lowercase();
  lower.ends_with(".ttf")
    || lower.ends_with(".otf")
    || lower.ends_with(".woff")
    || lower.ends_with(".woff2")
}

fn sanitize_font_file_name(raw: &str) -> Result<String, String> {
  let base = Path::new(raw)
    .file_name()
    .and_then(|n| n.to_str())
    .ok_or_else(|| "Invalid font file name".to_string())?;
  let trimmed = base.trim();
  if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
    return Err("Invalid font file name".to_string());
  }
  if trimmed.contains('/') || trimmed.contains('\\') {
    return Err("Font file name must not contain path separators".to_string());
  }
  if !is_allowed_font_ext(trimmed) {
    return Err("Only .ttf, .otf, .woff, and .woff2 fonts are supported".to_string());
  }
  Ok(trimmed.to_string())
}

fn user_fonts_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let dir = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("Failed to resolve app data directory: {e}"))?
    .join("fonts");
  if !dir.exists() {
    std::fs::create_dir_all(&dir)
      .map_err(|e| format!("Failed to create fonts directory: {e}"))?;
  }
  Ok(dir)
}

#[tauri::command]
pub fn list_user_fonts(app: tauri::AppHandle) -> Result<Vec<UserFontEntry>, String> {
  let dir = user_fonts_dir(&app)?;
  let mut out = Vec::new();
  let entries = std::fs::read_dir(&dir)
    .map_err(|e| format!("Failed to read fonts directory: {e}"))?;
  for entry in entries.flatten() {
    let path = entry.path();
    if !path.is_file() {
      continue;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
      continue;
    };
    if !is_allowed_font_ext(name) {
      continue;
    }
    let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
    out.push(UserFontEntry {
      file_name: name.to_string(),
      size_bytes,
    });
  }
  out.sort_by(|a, b| a.file_name.to_lowercase().cmp(&b.file_name.to_lowercase()));
  Ok(out)
}

#[tauri::command]
pub fn save_user_font(
  app: tauri::AppHandle,
  request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
  let encoded_name = request
    .headers()
    .get("x-pryma-font-name")
    .and_then(|v| v.to_str().ok())
    .ok_or_else(|| "Missing x-pryma-font-name header".to_string())?;
  let raw_name = crate::decode_percent(encoded_name)?;
  let clean_name = sanitize_font_file_name(&raw_name)?;
  let dir = user_fonts_dir(&app)?;
  let dest = dir.join(&clean_name);

  match request.body() {
    tauri::ipc::InvokeBody::Raw(data) => {
      if data.is_empty() {
        return Err("Font file is empty".to_string());
      }
      std::fs::write(&dest, data)
        .map_err(|e| format!("Failed to save font file: {e}"))?;
      Ok(clean_name)
    }
    tauri::ipc::InvokeBody::Json(_) => {
      Err("Expected raw binary body for save_user_font".to_string())
    }
  }
}

#[tauri::command]
pub fn read_user_font(
  app: tauri::AppHandle,
  file_name: String,
) -> Result<tauri::ipc::Response, String> {
  let clean_name = sanitize_font_file_name(&file_name)?;
  let path = user_fonts_dir(&app)?.join(&clean_name);
  let bytes = std::fs::read(&path)
    .map_err(|e| format!("Failed to read font file: {e}"))?;
  Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn delete_user_font(app: tauri::AppHandle, file_name: String) -> Result<(), String> {
  let clean_name = sanitize_font_file_name(&file_name)?;
  let path = user_fonts_dir(&app)?.join(&clean_name);
  if path.exists() {
    std::fs::remove_file(&path)
      .map_err(|e| format!("Failed to remove font file: {e}"))?;
  }
  Ok(())
}

/// Returns sorted unique OS-installed font family names.
/// Only invoked when the user explicitly enables "Show System Fonts" in Settings.
#[tauri::command]
pub fn list_system_fonts() -> Result<Vec<String>, String> {
  let mut set = std::collections::BTreeSet::new();

  #[cfg(target_os = "macos")]
  {
    let script = r#"ObjC.import("AppKit"); const arr = $.NSFontManager.sharedFontManager.availableFontFamilies; const out = []; for (let i = 0; i < arr.count; i++) { out.push(arr.objectAtIndex(i).js); } JSON.stringify(out);"#;
    if let Ok(output) = std::process::Command::new("osascript")
      .arg("-l")
      .arg("JavaScript")
      .arg("-e")
      .arg(script)
      .output()
    {
      if output.status.success() {
        if let Ok(names) = serde_json::from_slice::<Vec<String>>(&output.stdout) {
          for name in names {
            let trimmed = name.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('.') {
              set.insert(trimmed.to_string());
            }
          }
        }
      }
    }
  }

  #[cfg(target_os = "linux")]
  {
    if let Ok(output) = std::process::Command::new("fc-list")
      .args([":", "family"])
      .output()
    {
      if output.status.success() {
        let text = String::from_utf8_lossy(&output.stdout);
        for line in text.lines() {
          for part in line.split(',') {
            let trimmed = part.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('.') {
              set.insert(trimmed.to_string());
            }
          }
        }
      }
    }
  }

  #[cfg(target_os = "windows")]
  {
    let ps = "Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }";
    if let Ok(output) = std::process::Command::new("powershell")
      .args(["-NoProfile", "-Command", ps])
      .output()
    {
      if output.status.success() {
        let text = String::from_utf8_lossy(&output.stdout);
        for line in text.lines() {
          let trimmed = line.trim();
          if !trimmed.is_empty() && !trimmed.starts_with('.') {
            set.insert(trimmed.to_string());
          }
        }
      }
    }
  }

  let mut families: Vec<String> = set.into_iter().collect();
  families.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
  Ok(families)
}
