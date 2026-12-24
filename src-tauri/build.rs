fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/32x32.png");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        println!("cargo:rerun-if-changed=src/ios_now_playing.m");
        println!("cargo:rustc-link-lib=framework=MediaPlayer");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-lib=framework=UIKit");
        cc::Build::new().file("src/ios_now_playing.m")
            .flag("-fobjc-arc").flag("-fblocks").compile("ipx_now_playing");
    }
    tauri_build::build()
}
