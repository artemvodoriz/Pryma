#[tauri::command]
fn write_pryma_file(path: String, data: Vec<u8>) -> Result<(), String> {
  std::fs::write(&path, &data).map_err(|e| format!("Failed to write file: {e}"))
}

#[tauri::command]
fn read_pryma_file(path: String) -> Result<Vec<u8>, String> {
  std::fs::read(&path).map_err(|e| format!("Failed to read file: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .invoke_handler(tauri::generate_handler![write_pryma_file, read_pryma_file])
    .setup(|app| {
      #[cfg(target_os = "macos")]
      {
        use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
        use tauri::Emitter;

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

        let file_new = MenuItem::with_id(handle, "file-new", "New Canvas...", true, Some("CmdOrCtrl+Shift+N"))?;
        let file_open = MenuItem::with_id(handle, "file-open", "Open...", true, Some("CmdOrCtrl+O"))?;
        let file_save = MenuItem::with_id(handle, "file-save", "Save", true, Some("CmdOrCtrl+S"))?;
        let file_save_as = MenuItem::with_id(handle, "file-save-as", "Save As...", true, Some("CmdOrCtrl+Shift+S"))?;
        let file_menu = Submenu::with_items(
          handle,
          "File",
          true,
          &[
            &file_new,
            &file_open,
            &PredefinedMenuItem::separator(handle)?,
            &file_save,
            &file_save_as,
          ],
        )?;

        let edit_undo = MenuItem::with_id(handle, "edit-undo", "Undo", true, Some("CmdOrCtrl+Z"))?;
        let edit_redo = MenuItem::with_id(handle, "edit-redo", "Redo", true, Some("CmdOrCtrl+Shift+Z"))?;
        let edit_menu = Submenu::with_items(
          handle,
          "Edit",
          true,
          &[
            &edit_undo,
            &edit_redo,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::cut(handle, None)?,
            &PredefinedMenuItem::copy(handle, None)?,
            &PredefinedMenuItem::paste(handle, None)?,
            &PredefinedMenuItem::select_all(handle, None)?,
          ],
        )?;

        let menu = Menu::with_items(handle, &[&app_menu, &file_menu, &edit_menu])?;
        app.set_menu(menu)?;

        app.on_menu_event(|app_handle, event| {
          let _ = app_handle.emit("menu-action", event.id().as_ref());
        });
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
