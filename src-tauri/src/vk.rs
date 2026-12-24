use reqwest::Url;

// Only public, canonical playlist pages. The reader has no main-window capabilities.
#[tauri::command]
pub async fn read_vk_playlist(app: tauri::AppHandle, url: String, revision: Option<u32>) -> Result<String, String> {
    let parsed = Url::parse(&url).map_err(|_| "Проверьте ссылку VK")?;
    let key = url
        .strip_prefix("https://vk.ru/music/playlist/")
        .ok_or("Нужна ссылка на плейлист VK")?;
    if key.is_empty()
        || key.len() > 180
        || !key
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return Err("Проверьте ссылку VK".into());
    }
    read_page(app, parsed, revision).await
}

#[tauri::command]
pub fn cancel_vk_read(_app: tauri::AppHandle, revision: u32) {
    #[cfg(desktop)]
    {
        use tauri::Manager;
        if let Some(window) = _app.get_webview_window(&reader_label(Some(revision))) {
            let _ = window.destroy();
        }
    }
    #[cfg(not(desktop))]
    let _ = revision;
}

#[cfg(desktop)]
fn reader_label(revision: Option<u32>) -> String {
    format!("vk-playlist-reader-{}", revision.unwrap_or_default())
}

#[cfg(not(desktop))]
async fn read_page(_: tauri::AppHandle, _: Url, _: Option<u32>) -> Result<String, String> {
    Err("Вставьте список треков из VK".into())
}

#[cfg(desktop)]
async fn read_page(app: tauri::AppHandle, url: Url, revision: Option<u32>) -> Result<String, String> {
    use tauri::Emitter;
    use std::time::{Duration, Instant};
    use tauri::{WebviewUrl, WebviewWindowBuilder, webview::NewWindowResponse};
    const SCRIPT: &str = include_str!("../gen/android/app/src/main/res/raw/vk_playlist.js");
    struct Reader(tauri::WebviewWindow);
    impl Drop for Reader {
        fn drop(&mut self) {
            let _ = self.0.destroy();
        }
    }
    let browser = Reader(
        WebviewWindowBuilder::new(&app, reader_label(revision), WebviewUrl::External(url))
            .visible(false)
            .focused(false)
            .skip_taskbar(true)
            .incognito(true)
            .inner_size(1280.0, 900.0)
            .on_navigation(|u| {
                u.origin().ascii_serialization() == "https://vk.ru"
                    && u.path().starts_with("/music/playlist/")
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build()
            .map_err(|_| "Не удалось открыть страницу VK. Повторите импорт.")?,
    );
    async fn evaluate(reader: &tauri::WebviewWindow, script: &str) -> Option<serde_json::Value> {
        let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
        reader.eval_with_callback(script, move |data| { let _ = sender.try_send(data); }).ok()?;
        let data = tokio::time::timeout(Duration::from_secs(3), receiver.recv()).await.ok()??;
        if !data.starts_with('{') || data.len() > 8_000_000 { return None; }
        serde_json::from_str(&data).ok()
    }

    // Poll counters only. Copying an ever-growing track list on every WebView tick can
    // outlast the callback and make the app save an older, incomplete snapshot.
    let scan = format!(r#"(() => {{
        const snap = {};
        const state = window.__interplayVkReader;
        if (snap && state) state.summary = {{ album_title: snap.album_title, count: snap.tracks.length,
            expected: snap.expected, complete: snap.complete }};
        return state?.path === location.pathname ? state.summary ?? null : null;
    }})()"#, SCRIPT.trim_end().trim_end_matches(';'));
    let mut best = None;
    let mut best_count = 0;
    let mut last_progress = Instant::now();
    while last_progress.elapsed() < Duration::from_secs(25) {
        tokio::time::sleep(Duration::from_millis(450)).await;
        let Some(snapshot) = evaluate(&browser.0, &scan).await else { continue; };
        let count = snapshot["count"].as_u64().unwrap_or_default() as usize;
        if count == 0 || count < best_count { continue; }
        if count > best_count {
            best_count = count;
            last_progress = Instant::now();
            if let Some(revision) = revision {
                let _ = app.emit_to("main", "vk-import-progress", serde_json::json!({
                    "revision": revision, "count": count, "expected": snapshot["expected"].as_u64()
                }));
            }
        }
        let complete = snapshot["complete"].as_bool() == Some(true);
        best = Some(snapshot);
        if complete { break; }
    }
    if let Some(mut snapshot) = best {
        let mut tracks = Vec::new();
        let mut bytes = 0;
        // Transfer in bounded batches once, not once per progress update.
        for start in (0..best_count).step_by(40) {
            let end = (start + 40).min(best_count);
            let take = format!(r#"(() => {{
                const state = window.__interplayVkReader;
                if (location.origin !== 'https://vk.ru' || !location.pathname.startsWith('/music/playlist/')
                    || !state || state.path !== location.pathname) return null;
                return {{ tracks: Array.from(state.entries.values()).slice({start}, {end}) }};
            }})()"#);
            let mut chunk = None;
            for _ in 0..3 {
                if let Some(mut data) = evaluate(&browser.0, &take).await {
                    if data["tracks"].as_array().is_some_and(|rows| rows.len() == end - start) {
                        chunk = data["tracks"].take().as_array_mut().map(std::mem::take);
                        break;
                    }
                }
            }
            let Some(mut chunk) = chunk else { break; };
            bytes += serde_json::to_string(&chunk).map_or(8_000_000, |s| s.len());
            if bytes > 7_900_000 { break; }
            tracks.append(&mut chunk);
        }
        if !tracks.is_empty() {
            if tracks.len() != best_count { snapshot["complete"] = false.into(); }
            snapshot["tracks"] = tracks.into();
            return Ok(snapshot.to_string());
        }
    }
    Err(
        "VK не показал весь плейлист. Проверьте публичный доступ или вставьте список треков."
            .into(),
    )
}
