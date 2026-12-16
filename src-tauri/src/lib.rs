#[tauri::command]
fn write_pryma_file(path: String, data: Vec<u8>) -> Result<(), String> {
  std::fs::write(&path, &data).map_err(|e| format!("Failed to write file: {e}"))
}

#[tauri::command]
fn read_pryma_file(path: String) -> Result<Vec<u8>, String> {
  std::fs::read(&path).map_err(|e| format!("Failed to read file: {e}"))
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
fn quit_app(app: tauri::AppHandle) {
  app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .invoke_handler(tauri::generate_handler![
      write_pryma_file,
      read_pryma_file,
      read_clipboard_image,
      path_exists,
      quit_app
    ])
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
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
