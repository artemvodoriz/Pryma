use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Emitter;

static ALLOW_EXIT: AtomicBool = AtomicBool::new(false);

fn decode_percent(input: &str) -> Result<String, String> {
  let bytes = input.as_bytes();
  let mut out = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    if bytes[i] == b'%' && i + 2 < bytes.len() {
      let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
        .map_err(|_| "Invalid percent-encoding in path header".to_string())?;
      let byte = u8::from_str_radix(hex, 16)
        .map_err(|_| "Invalid hex escape in path header".to_string())?;
      out.push(byte);
      i += 3;
    } else {
      out.push(bytes[i]);
      i += 1;
    }
  }
  String::from_utf8(out).map_err(|e| format!("Invalid UTF-8 path: {e}"))
}

#[tauri::command]
fn write_pryma_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
  let encoded_path = request
    .headers()
    .get("x-pryma-path")
    .and_then(|v| v.to_str().ok())
    .ok_or_else(|| "Missing x-pryma-path header".to_string())?;
  let path = decode_percent(encoded_path)?;
  match request.body() {
    tauri::ipc::InvokeBody::Raw(data) => {
      std::fs::write(&path, data).map_err(|e| format!("Failed to write file: {e}"))
    }
    tauri::ipc::InvokeBody::Json(_) => {
      Err("Expected raw binary body for write_pryma_file".to_string())
    }
  }
}

#[tauri::command]
fn write_binary_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
  let encoded_path = request
    .headers()
    .get("x-pryma-path")
    .and_then(|v| v.to_str().ok())
    .ok_or_else(|| "Missing x-pryma-path header".to_string())?;
  let path_str = decode_percent(encoded_path)?;
  let path = std::path::Path::new(&path_str);
  if let Some(parent) = path.parent() {
    if !parent.as_os_str().is_empty() {
      std::fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory: {e}"))?;
    }
  }
  match request.body() {
    tauri::ipc::InvokeBody::Raw(data) => {
      std::fs::write(path, data).map_err(|e| format!("Failed to write file: {e}"))
    }
    tauri::ipc::InvokeBody::Json(_) => {
      Err("Expected raw binary body for write_binary_file".to_string())
    }
  }
}

#[tauri::command]
fn read_pryma_file(path: String) -> Result<tauri::ipc::Response, String> {
  let bytes = std::fs::read(&path).map_err(|e| format!("Failed to read file: {e}"))?;
  Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn read_clipboard_image() -> Result<Option<String>, String> {
  #[cfg(target_os = "macos")]
  {
    let script = r#"ObjC.import("AppKit"); const pb = $.NSPasteboard.generalPasteboard; const img = $.NSImage.alloc.initWithPasteboard(pb); img && !img.isNil() ? $.NSBitmapImageRep.imageRepWithData(img.TIFFRepresentation).representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $()).base64EncodedStringWithOptions(0).js : """#;
    let output = std::process::Command::new("osascript")
      .arg("-l")
      .arg("JavaScript")
      .arg("-e")
      .arg(script)
      .output()
      .map_err(|e| format!("Failed to read clipboard: {e}"))?;
    if !output.status.success() {
      return Ok(None);
    }
    let b64 = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if b64.is_empty() {
      Ok(None)
    } else {
      Ok(Some(b64))
    }
  }
  #[cfg(not(target_os = "macos"))]
  {
    Ok(None)
  }
}

#[tauri::command]
fn path_exists(path: String) -> bool {
  std::path::Path::new(&path).exists()
}

#[tauri::command]
fn reveal_in_file_manager(path: String) -> Result<(), String> {
  let target = std::path::Path::new(&path);
  if !target.exists() {
    return Err("Path does not exist".to_string());
  }

  #[cfg(target_os = "macos")]
  {
    let mut cmd = std::process::Command::new("open");
    if target.is_file() {
      cmd.arg("-R").arg(target);
    } else {
      cmd.arg(target);
    }
    cmd.spawn().map_err(|e| format!("Failed to reveal path: {e}"))?;
    return Ok(());
  }

  #[cfg(target_os = "windows")]
  {
    let mut cmd = std::process::Command::new("explorer");
    if target.is_file() {
      cmd.arg(format!("/select,{}", target.display()));
    } else {
      cmd.arg(target);
    }
    cmd.spawn().map_err(|e| format!("Failed to reveal path: {e}"))?;
    return Ok(());
  }

  #[cfg(not(any(target_os = "macos", target_os = "windows")))]
  {
    let dir = if target.is_file() {
      target.parent().unwrap_or(target)
    } else {
      target
    };
    std::process::Command::new("xdg-open")
      .arg(dir)
      .spawn()
      .map_err(|e| format!("Failed to reveal path: {e}"))?;
    return Ok(());
  }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
  ALLOW_EXIT.store(true, Ordering::SeqCst);
  app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let app = tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .invoke_handler(tauri::generate_handler![
      write_pryma_file,
      write_binary_file,
      read_pryma_file,
      read_clipboard_image,
      path_exists,
      reveal_in_file_manager,
      quit_app
    ])
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        if !ALLOW_EXIT.load(Ordering::SeqCst) {
          api.prevent_close();
          let _ = window.emit("app:close-requested", ());
        }
      }
    })
    .setup(|app| {
      #[cfg(target_os = "macos")]
      {
        use tauri::menu::{Menu, PredefinedMenuItem, Submenu};

        let handle = app.handle();
        let app_menu = Submenu::with_items(
          handle,
          "Pryma",
          true,
          &[
            &PredefinedMenuItem::about(handle, None, None)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::hide_others(handle, None)?,
            &PredefinedMenuItem::show_all(handle, None)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::quit(handle, None)?,
          ],
        )?;

        let edit_menu = Submenu::with_items(
          handle,
          "Edit",
          true,
          &[
            &PredefinedMenuItem::cut(handle, None)?,
            &PredefinedMenuItem::copy(handle, None)?,
            &PredefinedMenuItem::paste(handle, None)?,
            &PredefinedMenuItem::select_all(handle, None)?,
          ],
        )?;

        let menu = Menu::with_items(handle, &[&app_menu, &edit_menu])?;
        app.set_menu(menu)?;
      }

      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application");

  app.run(|app_handle, event| {
    if let tauri::RunEvent::ExitRequested { api, .. } = event {
      if !ALLOW_EXIT.load(Ordering::SeqCst) {
        api.prevent_exit();
        let _ = app_handle.emit("app:close-requested", ());
      }
    }
  });
}
