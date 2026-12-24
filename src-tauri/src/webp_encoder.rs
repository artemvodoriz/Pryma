use image_webp::{ColorType, WebPEncoder};
use serde::Deserialize;

const WEBP_MAX_DIMENSION: u32 = 16383;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebpExportMeta {
  pub width: u32,
  pub height: u32,
  /// `0` for infinite loop, `1` to play once (per WebP ANIM spec).
  pub loop_count: u16,
  pub transparent: bool,
  /// Background color `[r, g, b, a]` stored in the ANIM chunk when opaque.
  #[serde(default = "default_bg_rgba")]
  pub bg_color: [u8; 4],
  pub delays_ms: Vec<u32>,
}

fn default_bg_rgba() -> [u8; 4] {
  [0, 0, 0, 255]
}

fn push_u24_le(out: &mut Vec<u8>, value: u32) {
  out.push((value & 0xff) as u8);
  out.push(((value >> 8) & 0xff) as u8);
  out.push(((value >> 16) & 0xff) as u8);
}

fn push_chunk(out: &mut Vec<u8>, fourcc: &[u8; 4], payload: &[u8]) {
  out.extend_from_slice(fourcc);
  out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
  out.extend_from_slice(payload);
  if payload.len() % 2 == 1 {
    out.push(0);
  }
}

/// Extracts the raw payload of the `VP8L` chunk from a single-frame lossless WebP file.
fn extract_vp8l_payload(webp: &[u8]) -> Result<&[u8], String> {
  if webp.len() < 12 || &webp[0..4] != b"RIFF" || &webp[8..12] != b"WEBP" {
    return Err("Encoded frame is not a valid WebP RIFF container".to_string());
  }
  let mut offset = 12usize;
  while offset + 8 <= webp.len() {
    let fourcc = &webp[offset..offset + 4];
    let size = u32::from_le_bytes([
      webp[offset + 4],
      webp[offset + 5],
      webp[offset + 6],
      webp[offset + 7],
    ]) as usize;
    let payload_start = offset + 8;
    let payload_end = payload_start
      .checked_add(size)
      .ok_or_else(|| "Corrupted WebP chunk size".to_string())?;
    if payload_end > webp.len() {
      return Err("Truncated WebP chunk payload".to_string());
    }
    if fourcc == b"VP8L" {
      return Ok(&webp[payload_start..payload_end]);
    }
    offset = payload_end + (size % 2);
  }
  Err("Missing VP8L chunk in encoded lossless WebP frame".to_string())
}

fn encode_single_frame_vp8l(
  rgba: &[u8],
  width: u32,
  height: u32,
  use_alpha: bool,
) -> Result<Vec<u8>, String> {
  let mut encoded = Vec::new();
  let encoder = WebPEncoder::new(&mut encoded);
  if use_alpha {
    encoder
      .encode(rgba, width, height, ColorType::Rgba8)
      .map_err(|e| format!("Failed to encode lossless WebP frame: {e}"))?;
  } else {
    let pixel_count = (width as usize)
      .checked_mul(height as usize)
      .ok_or_else(|| "Frame dimensions overflow".to_string())?;
    let mut rgb = Vec::with_capacity(pixel_count * 3);
    for px in rgba.chunks_exact(4) {
      rgb.push(px[0]);
      rgb.push(px[1]);
      rgb.push(px[2]);
    }
    encoder
      .encode(&rgb, width, height, ColorType::Rgb8)
      .map_err(|e| format!("Failed to encode lossless WebP frame: {e}"))?;
  }
  Ok(encoded)
}

/// Encodes one or more RGBA frames into a lossless WebP file (static `VP8L` for
/// a single frame, or `VP8X` + `ANIM` + `ANMF` + `VP8L` for animations).
pub fn encode_webp(raw_rgba: &[u8], meta: &WebpExportMeta) -> Result<Vec<u8>, String> {
  let width = meta.width;
  let height = meta.height;
  if width == 0 || height == 0 {
    return Err("WebP dimensions must be greater than zero".to_string());
  }
  if width > WEBP_MAX_DIMENSION || height > WEBP_MAX_DIMENSION {
    return Err(format!(
      "WebP dimensions ({width}×{height}) exceed maximum {WEBP_MAX_DIMENSION}×{WEBP_MAX_DIMENSION}"
    ));
  }
  let frame_count = meta.delays_ms.len();
  if frame_count == 0 {
    return Err("No frames to encode for WebP".to_string());
  }
  let frame_len = (width as usize)
    .checked_mul(height as usize)
    .and_then(|px| px.checked_mul(4))
    .ok_or_else(|| "WebP frame size overflow".to_string())?;
  let expected_len = frame_len
    .checked_mul(frame_count)
    .ok_or_else(|| "WebP total buffer size overflow".to_string())?;
  if raw_rgba.len() != expected_len {
    return Err(format!(
      "WebP buffer length mismatch: expected {expected_len}, got {}",
      raw_rgba.len()
    ));
  }

  let has_alpha = meta.transparent
    && raw_rgba.chunks_exact(4).any(|px| px[3] < 255);

  // Single frame: emit a standard static lossless VP8L WebP for broad compatibility.
  if frame_count == 1 {
    return encode_single_frame_vp8l(raw_rgba, width, height, has_alpha);
  }

  let mut body = Vec::new();
  body.extend_from_slice(b"WEBP");

  // VP8X extended header (10 bytes payload).
  let mut vp8x = [0u8; 10];
  let mut flags = 0x02u8; // Animation bit
  if has_alpha {
    flags |= 0x10; // Alpha bit
  }
  vp8x[0] = flags;
  let w_m1 = width - 1;
  let h_m1 = height - 1;
  vp8x[4] = (w_m1 & 0xff) as u8;
  vp8x[5] = ((w_m1 >> 8) & 0xff) as u8;
  vp8x[6] = ((w_m1 >> 16) & 0xff) as u8;
  vp8x[7] = (h_m1 & 0xff) as u8;
  vp8x[8] = ((h_m1 >> 8) & 0xff) as u8;
  vp8x[9] = ((h_m1 >> 16) & 0xff) as u8;
  push_chunk(&mut body, b"VP8X", &vp8x);

  // ANIM global animation header (6 bytes payload): BGRA background + u16 LE loop count.
  let bg = if meta.transparent {
    [0u8, 0u8, 0u8, 0u8]
  } else {
    [meta.bg_color[2], meta.bg_color[1], meta.bg_color[0], 255u8]
  };
  let loop_bytes = meta.loop_count.to_le_bytes();
  let anim = [bg[0], bg[1], bg[2], bg[3], loop_bytes[0], loop_bytes[1]];
  push_chunk(&mut body, b"ANIM", &anim);

  // ANMF chunks wrapping each frame's lossless VP8L payload.
  for i in 0..frame_count {
    let start = i * frame_len;
    let frame_rgba = &raw_rgba[start..start + frame_len];
    let frame_webp = encode_single_frame_vp8l(frame_rgba, width, height, has_alpha)?;
    let vp8l_payload = extract_vp8l_payload(&frame_webp)?;
    let duration_ms = meta.delays_ms[i].clamp(1, 0x00ff_ffff);

    let padded_vp8l_len = vp8l_payload.len() + (vp8l_payload.len() % 2);
    let mut anmf = Vec::with_capacity(16 + 8 + padded_vp8l_len);
    // Frame X / 2 = 0, Frame Y / 2 = 0
    push_u24_le(&mut anmf, 0);
    push_u24_le(&mut anmf, 0);
    // Frame width - 1, height - 1
    push_u24_le(&mut anmf, w_m1);
    push_u24_le(&mut anmf, h_m1);
    // Duration in milliseconds
    push_u24_le(&mut anmf, duration_ms);
    // Flags: bit 0 = dispose to background, bit 1 = do not blend (overwrite frame cleanly)
    anmf.push(0x03);
    push_chunk(&mut anmf, b"VP8L", vp8l_payload);

    push_chunk(&mut body, b"ANMF", &anmf);
  }

  let mut out = Vec::with_capacity(8 + body.len());
  out.extend_from_slice(b"RIFF");
  out.extend_from_slice(&(body.len() as u32).to_le_bytes());
  out.extend_from_slice(&body);
  Ok(out)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn encodes_static_single_frame_webp() {
    let rgba = vec![255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 0, 0, 0, 0];
    let meta = WebpExportMeta {
      width: 2,
      height: 2,
      loop_count: 0,
      transparent: true,
      bg_color: [0, 0, 0, 0],
      delays_ms: vec![100],
    };
    let bytes = encode_webp(&rgba, &meta).expect("static webp should encode");
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WEBP");
    assert_eq!(
      u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize,
      bytes.len() - 8
    );
    assert!(extract_vp8l_payload(&bytes).is_ok());
  }

  #[test]
  fn encodes_animated_webp_with_valid_chunks() {
    let mut rgba = Vec::new();
    rgba.extend_from_slice(&[255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 255]);
    rgba.extend_from_slice(&[0, 255, 0, 255, 0, 0, 255, 128, 0, 0, 0, 0, 0, 255, 0, 255]);
    let meta = WebpExportMeta {
      width: 2,
      height: 2,
      loop_count: 1,
      transparent: true,
      bg_color: [0, 0, 0, 0],
      delays_ms: vec![83, 167],
    };
    let bytes = encode_webp(&rgba, &meta).expect("animated webp should encode");
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WEBP");
    assert_eq!(
      u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize,
      bytes.len() - 8
    );

    let mut offset = 12usize;
    let mut saw_vp8x = false;
    let mut saw_anim = false;
    let mut anmf_count = 0usize;
    while offset + 8 <= bytes.len() {
      let fourcc = &bytes[offset..offset + 4];
      let size = u32::from_le_bytes([
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7],
      ]) as usize;
      let payload = &bytes[offset + 8..offset + 8 + size];
      if fourcc == b"VP8X" {
        saw_vp8x = true;
        assert_eq!(size, 10);
        assert_eq!(payload[0] & 0x12, 0x12); // animation + alpha
      } else if fourcc == b"ANIM" {
        saw_anim = true;
        assert_eq!(size, 6);
        assert_eq!(u16::from_le_bytes([payload[4], payload[5]]), 1);
      } else if fourcc == b"ANMF" {
        anmf_count += 1;
        assert_eq!(&payload[16..20], b"VP8L");
        assert_eq!(payload[15], 0x03);
      }
      offset += 8 + size + (size % 2);
    }
    assert!(saw_vp8x);
    assert!(saw_anim);
    assert_eq!(anmf_count, 2);
  }
}
