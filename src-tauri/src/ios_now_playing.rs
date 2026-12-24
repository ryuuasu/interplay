#[cfg(target_os = "ios")]
use std::{ffi::{c_char, CString}, sync::OnceLock};
#[cfg(target_os = "ios")]
use tauri::Emitter;

#[cfg(target_os = "ios")]
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

#[cfg(target_os = "ios")]
unsafe extern "C" {
    fn ipx_now_playing_update(json: *const c_char);
    fn ipx_tap_haptic();
    fn ipx_prepare_audio_session();
}

#[tauri::command]
pub fn ios_tap_haptic() {
    #[cfg(target_os = "ios")]
    unsafe { ipx_tap_haptic(); }
}

pub fn setup(_app: &tauri::AppHandle) {
    #[cfg(target_os = "ios")]
    {
        let _ = APP.set(_app.clone());
        // Tauri setup runs on the app's main thread before the user can play audio.
        unsafe { ipx_prepare_audio_session(); }
    }
}

#[cfg(target_os = "ios")]
#[unsafe(no_mangle)]
extern "C" fn ipx_now_playing_remote(command: i32, milliseconds: f64) {
    let action = match command {
        1 => "play", 2 => "pause", 3 => "toggle", 4 => "next", 5 => "prev", 6 => "seek",
        _ => return,
    };
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", "ios-media-action", serde_json::json!({
            "action": action, "positionMs": if milliseconds.is_finite() { milliseconds.max(0.0) } else { 0.0 }
        }));
    }
}

#[tauri::command]
pub fn ios_now_playing(state: serde_json::Value) -> Result<(), &'static str> {
    #[cfg(target_os = "ios")]
    {
        let json = state.to_string();
        if json.len() > 610_000 { return Err("Now Playing data too large"); }
        let data = CString::new(json).map_err(|_| "Invalid Now Playing data")?;
        // Objective-C copies the string before queuing the update to the main thread.
        unsafe { ipx_now_playing_update(data.as_ptr()); }
    }
    #[cfg(not(target_os = "ios"))]
    let _ = state;
    Ok(())
}
