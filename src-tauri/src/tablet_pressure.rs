//! macOS AppKit local NSEvent monitor for stylus/tablet pressure and scroll device type.
//!
//! WKWebView on macOS drops hardware stylus metadata when translating AppKit
//! `NSEvent` into DOM `PointerEvent`, reporting `pointerType = "mouse"` and a
//! constant `pressure = 0.5`. This monitor observes raw `NSEvent`s directly and
//! mirrors stylus state into `window.__prymaTablet`, as well as whether scroll
//! events come from a precise trackpad/Magic Mouse (`hasPreciseScrollingDeltas`)
//! into `window.__prymaScroll`.

#[cfg(target_os = "macos")]
pub fn install(window: tauri::WebviewWindow) {
  use block2::RcBlock;
  use objc2_app_kit::{
    NSEvent, NSEventMask, NSEventSubtype, NSEventType, NSPointingDeviceType,
  };
  use std::ptr::NonNull;
  use std::sync::atomic::{AtomicBool, AtomicI8, AtomicU32, AtomicU64, Ordering};
  use std::sync::OnceLock;
  use std::time::{SystemTime, UNIX_EPOCH};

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
  static SEQ: AtomicU64 = AtomicU64::new(0);
  static LAST_EVAL_MS: AtomicU64 = AtomicU64::new(0);

  let now_ms = || -> u64 {
    SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .map(|d| d.as_millis() as u64)
      .unwrap_or(0)
  };

  let push_state = move |win: &tauri::WebviewWindow,
                         pen: bool,
                         p: f32,
                         src: &str,
                         sub: i16,
                         ev_type: usize,
                         force: bool| {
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
  };

  let mask = NSEventMask::LeftMouseDown
    | NSEventMask::LeftMouseDragged
    | NSEventMask::LeftMouseUp
    | NSEventMask::MouseMoved
    | NSEventMask::TabletPoint
    | NSEventMask::TabletProximity
    | NSEventMask::ScrollWheel;

  let block = RcBlock::new(move |event_ptr: NonNull<NSEvent>| -> *mut NSEvent {
    let event = unsafe { event_ptr.as_ref() };
    let ev_type = event.r#type();
    if ev_type == NSEventType::ScrollWheel {
      // Require an active gesture or momentum phase so smooth-scroll mouse drivers
      // (which set hasPreciseScrollingDeltas = true without touch phases) still zoom.
      let precise = event.hasPreciseScrollingDeltas();
      let has_phase = event.phase().0 != 0 || event.momentumPhase().0 != 0;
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

    let sub = event.subtype();

    if ev_type == NSEventType::TabletProximity {
      let dev = event.pointingDeviceType();
      let is_stylus = dev == NSPointingDeviceType::Pen || dev == NSPointingDeviceType::Eraser;
      if is_stylus {
        let entering = event.isEnteringProximity();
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
      let p = event.pressure().clamp(0.0, 1.0);
      PEN_ACTIVE.store(true, Ordering::Relaxed);
      LAST_PRESSURE_BITS.store(p.to_bits(), Ordering::Relaxed);
      push_state(&window, true, p, "tablet", sub.0, ev_type.0, false);
      return event_ptr.as_ptr();
    }

    let is_tablet_sub = sub == NSEventSubtype::TabletPoint;
    let is_prox_sub = sub == NSEventSubtype::TabletProximity;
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
      let raw_p = event.pressure().clamp(0.0, 1.0);
      let cached = f32::from_bits(LAST_PRESSURE_BITS.load(Ordering::Relaxed));
      let p = if raw_p > 0.0 { raw_p } else { cached };
      LAST_PRESSURE_BITS.store(p.to_bits(), Ordering::Relaxed);
      push_state(&window, true, p, "down", sub.0, ev_type.0, true);
    } else if ev_type == NSEventType::LeftMouseDragged {
      let raw_p = event.pressure().clamp(0.0, 1.0);
      LAST_PRESSURE_BITS.store(raw_p.to_bits(), Ordering::Relaxed);
      push_state(&window, true, raw_p, "drag", sub.0, ev_type.0, false);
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
