#[cfg(target_os = "linux")]
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::WebviewWindow;

#[cfg(target_os = "linux")]
static LINUX_CONTROLS_LEFT: AtomicBool = AtomicBool::new(false);

/// Exact color of Pryma's top bar (`.pryma-menubar`: `#141418`).
const TITLEBAR_BG: (u8, u8, u8) = (0x14, 0x14, 0x18);
/// Exact primary text color (`--text-primary`: `#e4e4e7`).
#[cfg(any(target_os = "windows", target_os = "linux"))]
const TITLEBAR_TEXT: (u8, u8, u8) = (0xe4, 0xe4, 0xe7);
/// Muted text color for unfocused titlebar on GTK (`--text-muted`: `#9ca3af`).
#[cfg(target_os = "linux")]
const TITLEBAR_TEXT_MUTED: (u8, u8, u8) = (0x9c, 0xa3, 0xaf);
/// Subtle bottom border color matching `--border-subtle` (`#32323a`).
#[cfg(target_os = "linux")]
const TITLEBAR_BORDER: (u8, u8, u8) = (0x32, 0x32, 0x3a);

/// Returns `"left"` or `"right"` indicating which side window control buttons belong on for the current OS/DE.
pub fn controls_side() -> &'static str {
  #[cfg(target_os = "macos")]
  {
    "left"
  }

  #[cfg(target_os = "windows")]
  {
    "right"
  }

  #[cfg(target_os = "linux")]
  {
    if LINUX_CONTROLS_LEFT.load(Ordering::Relaxed) {
      "left"
    } else {
      "right"
    }
  }
}

/// Applies a forced dark native appearance and tints the OS titlebar to match Pryma's top bar.
pub fn apply(window: &WebviewWindow) {
  let _ = window.set_theme(Some(tauri::Theme::Dark));

  #[cfg(target_os = "macos")]
  apply_macos(window);

  #[cfg(target_os = "windows")]
  apply_windows(window);

  #[cfg(target_os = "linux")]
  apply_linux(window);
}

#[cfg(target_os = "macos")]
fn apply_macos(window: &WebviewWindow) {
  use objc2_app_kit::{NSColor, NSWindow};

  let Ok(ns_ptr) = window.ns_window() else {
    return;
  };
  if ns_ptr.is_null() {
    return;
  }

  // SAFETY: Called from Tauri `setup` on the main thread with a valid live `NSWindow` pointer.
  unsafe {
    let ns_window = &*(ns_ptr as *const NSWindow);
    let bg = NSColor::colorWithSRGBRed_green_blue_alpha(
      TITLEBAR_BG.0 as f64 / 255.0,
      TITLEBAR_BG.1 as f64 / 255.0,
      TITLEBAR_BG.2 as f64 / 255.0,
      1.0,
    );
    // `TitleBarStyle::Overlay` with `hidden_title(true)` is set in `lib.rs` so native traffic
    // lights sit centered inside Pryma's 34px `.pryma-titlebar` while `.pryma-menubar` sits below it.
    ns_window.setBackgroundColor(Some(&bg));
  }
}

#[cfg(target_os = "windows")]
fn apply_windows(window: &WebviewWindow) {
  use std::ffi::c_void;

  const DWMWA_USE_IMMERSIVE_DARK_MODE_OLD: u32 = 19;
  const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
  const DWMWA_CAPTION_COLOR: u32 = 35;
  const DWMWA_TEXT_COLOR: u32 = 36;

  #[link(name = "dwmapi")]
  unsafe extern "system" {
    fn DwmSetWindowAttribute(
      hwnd: *mut c_void,
      dw_attribute: u32,
      pv_attribute: *const c_void,
      cb_attribute: u32,
    ) -> i32;
  }

  fn to_colorref(rgb: (u8, u8, u8)) -> u32 {
    ((rgb.2 as u32) << 16) | ((rgb.1 as u32) << 8) | (rgb.0 as u32)
  }

  let Ok(hwnd) = window.hwnd() else {
    return;
  };
  let raw_hwnd = hwnd.0 as *mut c_void;
  if raw_hwnd.is_null() {
    return;
  }

  let dark_mode: i32 = 1;
  let caption_color: u32 = to_colorref(TITLEBAR_BG);
  let text_color: u32 = to_colorref(TITLEBAR_TEXT);

  // SAFETY: `raw_hwnd` is the live window handle and attribute pointers match the documented 4-byte types.
  unsafe {
    let hr = DwmSetWindowAttribute(
      raw_hwnd,
      DWMWA_USE_IMMERSIVE_DARK_MODE,
      (&dark_mode as *const i32).cast(),
      std::mem::size_of::<i32>() as u32,
    );
    if hr != 0 {
      let _ = DwmSetWindowAttribute(
        raw_hwnd,
        DWMWA_USE_IMMERSIVE_DARK_MODE_OLD,
        (&dark_mode as *const i32).cast(),
        std::mem::size_of::<i32>() as u32,
      );
    }
    // Supported on Windows 11 (build 22000+); ignored gracefully on older Windows 10 builds.
    let _ = DwmSetWindowAttribute(
      raw_hwnd,
      DWMWA_CAPTION_COLOR,
      (&caption_color as *const u32).cast(),
      std::mem::size_of::<u32>() as u32,
    );
    let _ = DwmSetWindowAttribute(
      raw_hwnd,
      DWMWA_TEXT_COLOR,
      (&text_color as *const u32).cast(),
      std::mem::size_of::<u32>() as u32,
    );
  }
}

#[cfg(target_os = "linux")]
fn apply_linux(window: &WebviewWindow) {
  use gtk::prelude::*;

  if let Some(settings) = gtk::Settings::default() {
    settings.set_gtk_application_prefer_dark_theme(true);
    if let Some(layout) = settings.gtk_decoration_layout() {
      let mut parts = layout.as_str().splitn(2, ':');
      let left = parts.next().unwrap_or("");
      let right = parts.next().unwrap_or("");
      let has_btn = |s: &str| {
        s.contains("close") || s.contains("minimize") || s.contains("maximize")
      };
      LINUX_CONTROLS_LEFT.store(has_btn(left) && !has_btn(right), Ordering::Relaxed);
    }
  }

  let Ok(gtk_win) = window.gtk_window() else {
    return;
  };
  gtk_win.style_context().add_class("pryma-window");

  let bg = format!(
    "#{:02x}{:02x}{:02x}",
    TITLEBAR_BG.0, TITLEBAR_BG.1, TITLEBAR_BG.2
  );
  let text = format!(
    "#{:02x}{:02x}{:02x}",
    TITLEBAR_TEXT.0, TITLEBAR_TEXT.1, TITLEBAR_TEXT.2
  );
  let text_muted = format!(
    "#{:02x}{:02x}{:02x}",
    TITLEBAR_TEXT_MUTED.0, TITLEBAR_TEXT_MUTED.1, TITLEBAR_TEXT_MUTED.2
  );
  let border = format!(
    "#{:02x}{:02x}{:02x}",
    TITLEBAR_BORDER.0, TITLEBAR_BORDER.1, TITLEBAR_BORDER.2
  );

  let css = format!(
    "window.pryma-window headerbar,
     window.pryma-window headerbar:backdrop,
     window.pryma-window .titlebar,
     window.pryma-window .titlebar:backdrop {{
       background-color: {bg};
       background-image: none;
       color: {text};
       border-bottom: 1px solid {border};
       box-shadow: none;
     }}
     window.pryma-window headerbar .title,
     window.pryma-window headerbar .subtitle,
     window.pryma-window headerbar button,
     window.pryma-window .titlebar .title,
     window.pryma-window .titlebar button {{
       color: {text};
     }}
     window.pryma-window headerbar:backdrop .title,
     window.pryma-window headerbar:backdrop button,
     window.pryma-window .titlebar:backdrop .title,
     window.pryma-window .titlebar:backdrop button {{
       color: {text_muted};
     }}"
  );

  let provider = gtk::CssProvider::new();
  let _ = provider.load_from_data(css.as_bytes());
  if let Some(screen) = gtk::prelude::GtkWindowExt::screen(&gtk_win) {
    gtk::StyleContext::add_provider_for_screen(
      &screen,
      &provider,
      gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
    );
  }
}
