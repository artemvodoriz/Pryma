fn main() {
  // Watch icon files individually so in-place icon updates trigger a rebuild.
  if let Ok(entries) = std::fs::read_dir("icons") {
    for entry in entries.flatten() {
      println!("cargo:rerun-if-changed={}", entry.path().display());
    }
  }

  if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
    println!("cargo:rerun-if-changed=src/tablet_pressure_bridge.m");
    cc::Build::new()
      .file("src/tablet_pressure_bridge.m")
      .flag("-fobjc-arc")
      .flag("-fobjc-exceptions")
      .compile("tablet_pressure_bridge");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
  }

  tauri_build::build()
}
