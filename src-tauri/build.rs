fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        // Tauri 开发窗口把 ICNS 编进程序。只改图标时也要刷新 Dock 资源。
        println!("cargo:rerun-if-changed=icons/icon.icns");
        println!("cargo:rerun-if-changed=src/sogou.m");
        println!("cargo:rerun-if-changed=src/document_channel.m");
        cc::Build::new()
            .file("src/document_channel.m")
            .file("src/sogou.m")
            .flag("-fobjc-arc")
            .compile("mo_sogou");
    }
    tauri_build::build()
}
