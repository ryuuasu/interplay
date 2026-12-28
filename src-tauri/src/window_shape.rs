//! Ask DWM to round the window itself, keeping the native Acrylic frame.
use tauri::Manager;
use windows_sys::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
};

pub fn setup(app: &tauri::App) {
    let Some(window) = app.get_webview_window("main") else { return };
    let Ok(handle) = window.hwnd() else { return };
    let preference = DWMWCP_ROUND;
    unsafe {
        // Unlike a GDI window region, this preserves the borderless Acrylic
        // composition and automatically follows maximize/fullscreen/DPI.
        let _ = DwmSetWindowAttribute(
            handle.0 as _,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            (&preference as *const i32).cast(),
            std::mem::size_of_val(&preference) as u32,
        );
    }
}
