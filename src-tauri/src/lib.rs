mod diagnostics;
mod tablet_pressure;
mod user_fonts;
mod webp_decoder;
mod webp_encoder;
mod window_appearance;

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Emitter;
use user_fonts::{
  delete_user_font, list_system_fonts, list_user_fonts, read_user_font, save_user_font,
};

static ALLOW_EXIT: AtomicBool = AtomicBool::new(false);

pub(crate) fn decode_percent(input: &str) -> Result<String, String> {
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
fn encode_animated_webp(request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {
  let encoded_meta = request
    .headers()
    .get("x-pryma-webp-meta")
    .and_then(|v| v.to_str().ok())
    .ok_or_else(|| "Missing x-pryma-webp-meta header".to_string())?;
  let meta_json = decode_percent(encoded_meta)?;
  let meta: webp_encoder::WebpExportMeta =
    serde_json::from_str(&meta_json).map_err(|e| format!("Invalid WebP metadata: {e}"))?;
  match request.body() {
    tauri::ipc::InvokeBody::Raw(data) => {
      let bytes = webp_encoder::encode_webp(data, &meta)?;
      Ok(tauri::ipc::Response::new(bytes))
    }
    tauri::ipc::InvokeBody::Json(_) => {
      Err("Expected raw binary body for encode_animated_webp".to_string())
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
fn write_clipboard_image(
  app: tauri::AppHandle,
  request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
  let bytes = match request.body() {
    tauri::ipc::InvokeBody::Raw(data) => data,
    tauri::ipc::InvokeBody::Json(_) => {
      return Err("Expected raw binary PNG body for write_clipboard_image".to_string());
    }
  };
  if bytes.is_empty() {
    return Ok(());
  }

  #[cfg(target_os = "macos")]
  {
    let owned = bytes.to_vec();
    let (tx, rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);
    app
      .run_on_main_thread(move || {
        use objc2::runtime::ProtocolObject;
        use objc2::AnyThread;
        use objc2_app_kit::{
          NSImage, NSPasteboard, NSPasteboardItem, NSPasteboardTypePNG, NSPasteboardTypeTIFF,
        };
        use objc2_foundation::{NSArray, NSData};

        let png_data = NSData::with_bytes(&owned);
        let item = NSPasteboardItem::new();
        let wrote_png = item.setData_forType(&png_data, unsafe { NSPasteboardTypePNG });
        // Also provide TIFF representation for maximum compatibility with older macOS apps (e.g. Photoshop).
        if let Some(image) = NSImage::initWithData(NSImage::alloc(), &png_data) {
          if let Some(tiff_data) = image.TIFFRepresentation() {
            let _ = item.setData_forType(&tiff_data, unsafe { NSPasteboardTypeTIFF });
          }
        }
        let objects = NSArray::from_retained_slice(&[ProtocolObject::from_retained(item)]);
        let pasteboard = NSPasteboard::generalPasteboard();
        pasteboard.clearContents();
        let ok = wrote_png && pasteboard.writeObjects(&objects);
        let res = if ok {
          Ok(())
        } else {
          Err("Failed to write image to macOS pasteboard".to_string())
        };
        let _ = tx.send(res);
      })
      .map_err(|e| format!("Failed to dispatch clipboard write: {e}"))?;
    return rx
      .recv()
      .map_err(|e| format!("Clipboard write channel failed: {e}"))?;
  }

  #[cfg(not(target_os = "macos"))]
  {
    let _ = app;
    let _ = bytes;
    Err("Native clipboard image write is not supported on this platform yet".to_string())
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
fn get_window_controls_side() -> &'static str {
  window_appearance::controls_side()
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
  ALLOW_EXIT.store(true, Ordering::SeqCst);
  diagnostics::mark_clean_exit("quit_app");
  app.exit(0);
}

#[tauri::command]
fn restart_app(app: tauri::AppHandle) {
  ALLOW_EXIT.store(true, Ordering::SeqCst);
  diagnostics::mark_clean_exit("restart_app");
  app.restart();
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
  if !(url.starts_with("https://") || url.starts_with("http://")) {
    return Err("Only http:// and https:// URLs are allowed".to_string());
  }

  #[cfg(target_os = "macos")]
  {
    std::process::Command::new("open")
      .arg(&url)
      .spawn()
      .map_err(|e| format!("Failed to open URL: {e}"))?;
    return Ok(());
  }

  #[cfg(target_os = "windows")]
  {
    std::process::Command::new("rundll32")
      .arg("url.dll,FileProtocolHandler")
      .arg(&url)
      .spawn()
      .map_err(|e| format!("Failed to open URL: {e}"))?;
    return Ok(());
  }

  #[cfg(not(any(target_os = "macos", target_os = "windows")))]
  {
    std::process::Command::new("xdg-open")
      .arg(&url)
      .spawn()
      .map_err(|e| format!("Failed to open URL: {e}"))?;
    return Ok(());
  }
}

#[derive(serde::Serialize)]
struct FileStatInfo {
  modified_ms: u64,
  size: u64,
}

#[tauri::command]
fn stat_file(path: String) -> Result<Option<FileStatInfo>, String> {
  match std::fs::metadata(&path) {
    Ok(meta) => {
      if !meta.is_file() {
        return Ok(None);
      }
      let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
      Ok(Some(FileStatInfo {
        modified_ms,
        size: meta.len(),
      }))
    }
    Err(_) => Ok(None),
  }
}

#[tauri::command]
fn decode_webp_frames(path: String) -> Result<tauri::ipc::Response, String> {
  let bytes = std::fs::read(&path).map_err(|e| format!("Failed to read WebP file: {e}"))?;
  let packet = webp_decoder::decode_webp_packet(&bytes)?;
  Ok(tauri::ipc::Response::new(packet))
}

#[tauri::command]
fn open_file_externally(path: String) -> Result<(), String> {
  #[cfg(target_os = "macos")]
  {
    std::process::Command::new("open")
      .arg(&path)
      .spawn()
      .map_err(|e| format!("Failed to open file: {e}"))?;
    return Ok(());
  }
  #[cfg(target_os = "windows")]
  {
    std::process::Command::new("cmd")
      .args(["/C", "start", "", &path])
      .spawn()
      .map_err(|e| format!("Failed to open file: {e}"))?;
    return Ok(());
  }
  #[cfg(not(any(target_os = "macos", target_os = "windows")))]
  {
    std::process::Command::new("xdg-open")
      .arg(&path)
      .spawn()
      .map_err(|e| format!("Failed to open file: {e}"))?;
    return Ok(());
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let app = tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .invoke_handler(tauri::generate_handler![
      write_pryma_file,
      write_binary_file,
      encode_animated_webp,
      decode_webp_frames,
      read_pryma_file,
      stat_file,
      open_file_externally,
      read_clipboard_image,
      write_clipboard_image,
      list_user_fonts,
      list_system_fonts,
      save_user_font,
      read_user_font,
      delete_user_font,
      path_exists,
      reveal_in_file_manager,
      get_window_controls_side,
      quit_app,
      restart_app,
      open_external_url,
      diagnostics::log_client_event,
      diagnostics::record_heartbeat,
      diagnostics::get_pending_crash_report,
      diagnostics::dismiss_pending_crash_report,
      diagnostics::create_issue_report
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
      diagnostics::init(app.handle());

      #[cfg(target_os = "macos")]
      {
        use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu};

        let handle = app.handle();
        let about_meta = AboutMetadata {
          name: Some("Pryma".to_string()),
          version: Some(env!("CARGO_PKG_VERSION").to_string()),
          authors: Some(vec!["Artem Vodoriz".to_string()]),
          copyright: Some("Copyright © 2026 Artem Vodoriz".to_string()),
          license: Some("GPL-3.0-only + Pryma Plugin Exception".to_string()),
          website: Some("https://github.com/artemvodoriz/Pryma".to_string()),
          website_label: Some("GitHub Repository".to_string()),
          comments: Some(
            "Lightweight, modular pixel-art and frame-by-frame animation editor."
              .to_string(),
          ),
          ..Default::default()
        };
        let app_menu = Submenu::with_items(
          handle,
          "Pryma",
          true,
          &[
            &PredefinedMenuItem::about(handle, None, Some(about_meta))?,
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

      let mut window_builder = tauri::WebviewWindowBuilder::new(
        app,
        "main",
        tauri::WebviewUrl::App("index.html".into()),
      )
      .title("Pryma")
      .inner_size(1280.0, 800.0)
      .min_inner_size(800.0, 600.0)
      .resizable(true)
      .fullscreen(false)
      .theme(Some(tauri::Theme::Dark))
      .background_color(tauri::window::Color(0x14, 0x14, 0x18, 0xff));

      #[cfg(target_os = "macos")]
      {
        window_builder = window_builder
          .decorations(true)
          .title_bar_style(tauri::TitleBarStyle::Overlay)
          .hidden_title(true)
          .traffic_light_position(tauri::LogicalPosition::new(12.0, 19.0));
      }

      #[cfg(not(target_os = "macos"))]
      {
        window_builder = window_builder
          .decorations(false)
          .shadow(true);
      }

      let main_window = window_builder.build()?;
      window_appearance::apply(&main_window);
      tablet_pressure::install(main_window);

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
    match event {
      tauri::RunEvent::ExitRequested { api, .. } => {
        if !ALLOW_EXIT.load(Ordering::SeqCst) {
          api.prevent_exit();
          let _ = app_handle.emit("app:close-requested", ());
        }
      }
      tauri::RunEvent::Exit => {
        diagnostics::mark_clean_exit("run_exit");
      }
      _ => {}
    }
  });
}
