use std::io::Cursor;
use image_webp::WebPDecoder;

/// Decodes a static or animated WebP byte slice into a compact binary packet:
/// Header (16 bytes LE): width (u32), height (u32), frameCount (u32), flags (u32)
/// Each frame: delayMs (u32 LE) + width * height * 4 RGBA bytes.
pub fn decode_webp_packet(bytes: &[u8]) -> Result<Vec<u8>, String> {
  let cursor = Cursor::new(bytes);
  let mut decoder = WebPDecoder::new(cursor).map_err(|e| format!("WebP decode error: {e}"))?;
  let (width, height) = decoder.dimensions();
  if width == 0 || height == 0 {
    return Err("WebP image has zero dimensions".to_string());
  }
  let pixel_count = (width as usize)
    .checked_mul(height as usize)
    .ok_or_else(|| "WebP dimensions overflow".to_string())?;
  let rgba_len = pixel_count
    .checked_mul(4)
    .ok_or_else(|| "WebP buffer overflow".to_string())?;
  let has_alpha = decoder.has_alpha();
  let bpp = if has_alpha { 4 } else { 3 };
  let frame_raw_len = pixel_count
    .checked_mul(bpp)
    .ok_or_else(|| "WebP frame buffer overflow".to_string())?;

  let is_anim = decoder.is_animated();
  let num_frames = if is_anim {
    decoder.num_frames().max(1)
  } else {
    1
  };

  let mut out = Vec::with_capacity(
    16 + (num_frames as usize).saturating_mul(4 + rgba_len),
  );
  out.extend_from_slice(&width.to_le_bytes());
  out.extend_from_slice(&height.to_le_bytes());
  out.extend_from_slice(&num_frames.to_le_bytes());
  out.extend_from_slice(&(if has_alpha { 1u32 } else { 0u32 }).to_le_bytes());

  let mut scratch = vec![0u8; frame_raw_len];
  let mut rgba = vec![0u8; rgba_len];

  for _ in 0..num_frames {
    let delay_ms = if is_anim {
      decoder
        .read_frame(&mut scratch)
        .map_err(|e| format!("WebP frame error: {e}"))?
    } else {
      decoder
        .read_image(&mut scratch)
        .map_err(|e| format!("WebP image error: {e}"))?;
      0u32
    };

    out.extend_from_slice(&delay_ms.to_le_bytes());
    if has_alpha {
      out.extend_from_slice(&scratch);
    } else {
      for i in 0..pixel_count {
        let s = i * 3;
        let d = i * 4;
        rgba[d] = scratch[s];
        rgba[d + 1] = scratch[s + 1];
        rgba[d + 2] = scratch[s + 2];
        rgba[d + 3] = 255;
      }
      out.extend_from_slice(&rgba);
    }
  }

  Ok(out)
}
