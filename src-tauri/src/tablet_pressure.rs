//! macOS AppKit local NSEvent monitor for stylus/tablet pressure and scroll device type.
//!
//! WKWebView on macOS drops hardware stylus metadata when translating AppKit
//! `NSEvent` into DOM `PointerEvent`, reporting `pointerType = "mouse"` and a
//! constant `pressure = 0.5`. This monitor observes raw `NSEvent`s directly and
//! mirrors stylus state into `window.__prymaTablet`, as well as whether scroll
//! events come from a precise trackpad/Magic Mouse (`hasPreciseScrollingDeltas`)
//! into `window.__prymaScroll`.
//!
//! All Objective-C `NSEvent` property reads go through `tablet_pressure_bridge.m`
//! so any AppKit `NSException` is caught inside pure Objective-C (even when Rust
//! is built with `panic = "abort"`), logged once per `(event_type, field)`, and
//! skipped safely without crashing the app.

#[cfg(target_os = "macos")]
mod macos_bridge {
  use std::ffi::{c_char, CStr};
  use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
  use std::time::{SystemTime, UNIX_EPOCH};

  pub const EV_FIELD_TYPE: u8 = 1 << 0;

  static LOGGED_TYPE_ERROR: AtomicBool = AtomicBool::new(false);
  static ANY_DISABLED: AtomicBool = AtomicBool::new(false);
  static DISABLED_FIELDS: [AtomicU8; 64] = [const { AtomicU8::new(0) }; 64];
  static SEQ: AtomicU64 = AtomicU64::new(0);
  static LAST_EVAL_MS: AtomicU64 = AtomicU64::new(0);

  #[repr(C)]
  #[derive(Clone, Copy)]
  pub struct PrymaEventSnapshot {
    pub ok: i32,
    pub ev_type: u64,
    pub subtype: i16,
    pub has_subtype: i32,
    pub pressure: f32,
    pub has_pressure: i32,
    pub pointing_device: u64,
    pub has_pointing_device: i32,
    pub is_entering_prox: i32,
    pub has_entering_prox: i32,
    pub has_precise_scroll: i32,
    pub has_scroll_info: i32,
    pub phase: u64,
    pub momentum_phase: u64,
    pub failed_mask: u8,
    pub err_field: [c_char; 32],
    pub exc_name: [c_char; 128],
    pub exc_reason: [c_char; 384],
    pub event_desc: [c_char; 384],
  }

  impl Default for PrymaEventSnapshot {
    fn default() -> Self {
      Self {
        ok: 1,
        ev_type: 0,
        subtype: 0,
        has_subtype: 0,
        pressure: 0.0,
        has_pressure: 0,
        pointing_device: 0,
        has_pointing_device: 0,
        is_entering_prox: 0,
        has_entering_prox: 0,
        has_precise_scroll: 0,
        has_scroll_info: 0,
        phase: 0,
        momentum_phase: 0,
        failed_mask: 0,
        err_field: [0; 32],
        exc_name: [0; 128],
        exc_reason: [0; 384],
        event_desc: [0; 384],
      }
    }
  }

  fn cbuf_to_string(buf: &[c_char]) -> String {
    let bytes = unsafe {
      std::slice::from_raw_parts(buf.as_ptr().cast::<u8>(), buf.len())
    };
    CStr::from_bytes_until_nul(bytes)
      .map(|c| c.to_string_lossy().into_owned())
      .unwrap_or_else(|_| String::from_utf8_lossy(bytes).into_owned())
  }

  pub fn record_bridge_error(window: &tauri::WebviewWindow, snap: &PrymaEventSnapshot) {
    if snap.ok != 0 || snap.failed_mask == 0 {
      return;
    }

    let is_type_err = (snap.failed_mask & EV_FIELD_TYPE) != 0;
    let should_log = if is_type_err {
      !LOGGED_TYPE_ERROR.swap(true, Ordering::Relaxed)
    } else if (snap.ev_type as usize) < DISABLED_FIELDS.len() {
      let prev = DISABLED_FIELDS[snap.ev_type as usize]
        .fetch_or(snap.failed_mask, Ordering::Relaxed);
      ANY_DISABLED.store(true, Ordering::Relaxed);
      (prev & snap.failed_mask) != snap.failed_mask
    } else {
      false
    };

    if should_log {
      let field = cbuf_to_string(&snap.err_field);
      let exc_name = cbuf_to_string(&snap.exc_name);
      let exc_reason = cbuf_to_string(&snap.exc_reason);
      let event_desc = cbuf_to_string(&snap.event_desc);
      let detail = format!(
        "caught NSException on NSEvent (type={}, field={}, mask=0x{:x}, name={}, reason={}, event={})",
        snap.ev_type, field, snap.failed_mask, exc_name, exc_reason, event_desc
      );
      crate::diagnostics::log("warn", "tablet", &detail);
      if !field.is_empty() && is_type_err {
        crate::diagnostics::log(
          "warn",
          "tablet",
          &format!("skipped event because reading '{field}' raised an exception"),
        );
      }
      let summary = if field.is_empty() {
        format!("macOS input event error on type {}", snap.ev_type)
      } else {
        format!("macOS input event error: {field} on type {}", snap.ev_type)
      };
      crate::diagnostics::emit_recoverable_error(window, "tablet", &summary, &detail);
    }
  }

  pub fn snapshot_disabled(buf: &mut [u8; 64]) -> *const u8 {
    if !ANY_DISABLED.load(Ordering::Relaxed) {
      return std::ptr::null();
    }
    for (slot, atom) in buf.iter_mut().zip(DISABLED_FIELDS.iter()) {
      *slot = atom.load(Ordering::Relaxed);
    }
    buf.as_ptr()
  }

  fn now_ms() -> u64 {
    SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .map(|d| d.as_millis() as u64)
      .unwrap_or(0)
  }

  pub fn push_state(
    win: &tauri::WebviewWindow,
    pen: bool,
    p: f32,
    src: &str,
    sub: i16,
    ev_type: usize,
    force: bool,
  ) {
    let ts = now_ms();
    if !force {
      let prev = LAST_EVAL_MS.load(Ordering::Relaxed);
      if ts.saturating_sub(prev) < 6 {
        return;
      }
    }
    LAST_EVAL_MS.store(ts, Ordering::Relaxed);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    let clamped = if p.is_finite() { p.clamp(0.0, 1.0) } else { 0.0 };
    let script = format!(
      "window.__prymaTablet={{pen:{pen},p:{clamped:.4},src:\"{src}\",sub:{sub},ev:{ev_type},seq:{seq}}};"
    );
    let _ = win.eval(&script);
  }

  pub fn read_pressure_safe(
    window: &tauri::WebviewWindow,
    event_ptr: std::ptr::NonNull<objc2_app_kit::NSEvent>,
    ev_type: u64,
  ) -> Option<f32> {
    let mut disabled_buf = [0u8; 64];
    let disabled_ptr = snapshot_disabled(&mut disabled_buf);
    let mut p_snap = PrymaEventSnapshot::default();
    unsafe {
      pryma_read_nsevent_pressure(event_ptr.as_ptr().cast(), ev_type, disabled_ptr, &mut p_snap);
    }
    if p_snap.ok == 0 {
      record_bridge_error(window, &p_snap);
    }
    if p_snap.has_pressure != 0 && p_snap.pressure.is_finite() {
      Some(p_snap.pressure.clamp(0.0, 1.0))
    } else {
      None
    }
  }

  unsafe extern "C" {
    pub fn pryma_read_nsevent(
      event_ptr: *const std::ffi::c_void,
      disabled_by_type: *const u8,
      out: *mut PrymaEventSnapshot,
    );
    pub fn pryma_read_nsevent_pressure(
      event_ptr: *const std::ffi::c_void,
      ev_type: u64,
      disabled_by_type: *const u8,
      out: *mut PrymaEventSnapshot,
    );
  }
}

#[cfg(target_os = "macos")]
pub fn install(window: tauri::WebviewWindow) {
  use block2::RcBlock;
  use macos_bridge::{
    pryma_read_nsevent, push_state, read_pressure_safe, record_bridge_error, snapshot_disabled,
    PrymaEventSnapshot, EV_FIELD_TYPE,
  };
  use objc2_app_kit::{
    NSEvent, NSEventMask, NSEventSubtype, NSEventType, NSPointingDeviceType,
  };
  use std::ptr::NonNull;
  use std::sync::atomic::{AtomicBool, AtomicI8, AtomicU32, Ordering};
  use std::sync::OnceLock;

  static INSTALLED: OnceLock<()> = OnceLock::new();
  if INSTALLED.set(()).is_err() {
    return;
  }
  crate::diagnostics::log("info", "tablet", "macOS NSEvent local monitor installed");

  static LOGGED_FIRST_STYLUS: AtomicBool = AtomicBool::new(false);
  static LOGGED_FIRST_SCROLL: AtomicBool = AtomicBool::new(false);

  static IN_PROXIMITY: AtomicBool = AtomicBool::new(false);
  static PEN_ACTIVE: AtomicBool = AtomicBool::new(false);
  static LAST_PRESSURE_BITS: AtomicU32 = AtomicU32::new(0);
  static LAST_PRECISE_SCROLL: AtomicI8 = AtomicI8::new(-1);

  let mask = NSEventMask::LeftMouseDown
    | NSEventMask::LeftMouseDragged
    | NSEventMask::LeftMouseUp
    | NSEventMask::MouseMoved
    | NSEventMask::TabletPoint
    | NSEventMask::TabletProximity
    | NSEventMask::ScrollWheel;

  let block = RcBlock::new(move |event_ptr: NonNull<NSEvent>| -> *mut NSEvent {
    let mut disabled_buf = [0u8; 64];
    let disabled_ptr = snapshot_disabled(&mut disabled_buf);
    let mut snap = PrymaEventSnapshot::default();
    unsafe {
      pryma_read_nsevent(event_ptr.as_ptr().cast(), disabled_ptr, &mut snap);
    }
    if snap.ok == 0 {
      record_bridge_error(&window, &snap);
      if (snap.failed_mask & EV_FIELD_TYPE) != 0 {
        return event_ptr.as_ptr();
      }
    }

    let ev_type_raw = snap.ev_type as usize;
    let ev_type = NSEventType(ev_type_raw);

    if ev_type == NSEventType::ScrollWheel {
      if snap.has_scroll_info == 0 {
        return event_ptr.as_ptr();
      }
      // Require an active gesture or momentum phase so smooth-scroll mouse drivers
      // (which set hasPreciseScrollingDeltas = true without touch phases) still zoom.
      let precise = snap.has_precise_scroll != 0;
      let has_phase = snap.phase != 0 || snap.momentum_phase != 0;
      let is_trackpad = precise && has_phase;
      let next_val: i8 = if is_trackpad { 1 } else { 0 };
      if LAST_PRECISE_SCROLL.swap(next_val, Ordering::Relaxed) != next_val {
        if !LOGGED_FIRST_SCROLL.swap(true, Ordering::Relaxed) {
          crate::diagnostics::log(
            "info",
            "tablet",
            &format!("first scroll state change: is_trackpad={is_trackpad}"),
          );
        }
        let script = format!("window.__prymaScroll={{precise:{is_trackpad}}};");
        let _ = window.eval(&script);
      }
      return event_ptr.as_ptr();
    }

    let sub = NSEventSubtype(snap.subtype);

    if ev_type == NSEventType::TabletProximity {
      if snap.has_pointing_device == 0 || snap.has_entering_prox == 0 {
        return event_ptr.as_ptr();
      }
      let dev = NSPointingDeviceType(snap.pointing_device as usize);
      let is_stylus = dev == NSPointingDeviceType::Pen || dev == NSPointingDeviceType::Eraser;
      if is_stylus {
        let entering = snap.is_entering_prox != 0;
        if entering && !LOGGED_FIRST_STYLUS.swap(true, Ordering::Relaxed) {
          crate::diagnostics::log(
            "info",
            "tablet",
            &format!("first stylus proximity detected (device={dev:?})"),
          );
        }
        IN_PROXIMITY.store(entering, Ordering::Relaxed);
        PEN_ACTIVE.store(entering, Ordering::Relaxed);
        if !entering {
          LAST_PRESSURE_BITS.store(0f32.to_bits(), Ordering::Relaxed);
        }
        push_state(&window, entering, 0.0, "prox", sub.0, ev_type.0, true);
      }
      return event_ptr.as_ptr();
    }

    if ev_type == NSEventType::TabletPoint {
      if snap.has_pressure == 0 || !snap.pressure.is_finite() {
        return event_ptr.as_ptr();
      }
      let p = snap.pressure.clamp(0.0, 1.0);
      PEN_ACTIVE.store(true, Ordering::Relaxed);
      LAST_PRESSURE_BITS.store(p.to_bits(), Ordering::Relaxed);
      push_state(&window, true, p, "tablet", sub.0, ev_type.0, false);
      return event_ptr.as_ptr();
    }

    let is_tablet_sub = snap.has_subtype != 0 && sub == NSEventSubtype::TabletPoint;
    let is_prox_sub = snap.has_subtype != 0 && sub == NSEventSubtype::TabletProximity;
    if is_tablet_sub {
      PEN_ACTIVE.store(true, Ordering::Relaxed);
    }

    let in_prox = IN_PROXIMITY.load(Ordering::Relaxed);
    let was_pen = PEN_ACTIVE.load(Ordering::Relaxed);

    if ev_type == NSEventType::MouseMoved || ev_type == NSEventType::LeftMouseDown {
      if !is_tablet_sub && !is_prox_sub && !in_prox && was_pen {
        PEN_ACTIVE.store(false, Ordering::Relaxed);
        LAST_PRESSURE_BITS.store(0f32.to_bits(), Ordering::Relaxed);
        push_state(&window, false, 0.0, "mouse", sub.0, ev_type.0, true);
        return event_ptr.as_ptr();
      }
    }

    if !PEN_ACTIVE.load(Ordering::Relaxed) && !is_tablet_sub {
      return event_ptr.as_ptr();
    }

    if ev_type == NSEventType::LeftMouseDown {
      let raw_p = read_pressure_safe(&window, event_ptr, snap.ev_type).unwrap_or(0.0);
      let cached = f32::from_bits(LAST_PRESSURE_BITS.load(Ordering::Relaxed));
      let p = if raw_p > 0.0 { raw_p } else { cached };
      LAST_PRESSURE_BITS.store(p.to_bits(), Ordering::Relaxed);
      push_state(&window, true, p, "down", sub.0, ev_type.0, true);
    } else if ev_type == NSEventType::LeftMouseDragged {
      if let Some(raw_p) = read_pressure_safe(&window, event_ptr, snap.ev_type) {
        LAST_PRESSURE_BITS.store(raw_p.to_bits(), Ordering::Relaxed);
        push_state(&window, true, raw_p, "drag", sub.0, ev_type.0, false);
      }
    } else if ev_type == NSEventType::LeftMouseUp {
      LAST_PRESSURE_BITS.store(0f32.to_bits(), Ordering::Relaxed);
      push_state(&window, true, 0.0, "up", sub.0, ev_type.0, true);
    }

    event_ptr.as_ptr()
  });

  if let Some(monitor) = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block) }
  {
    // Keep the monitor alive for the lifetime of the application.
    std::mem::forget(monitor);
  }
}

#[cfg(not(target_os = "macos"))]
pub fn install(_window: tauri::WebviewWindow) {}
