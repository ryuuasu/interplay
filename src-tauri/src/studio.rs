use super::{AUDIO_CACHE, HTTP, LYRICS_CACHE, probe_audio};
use base64::prelude::*;
use serde_json::Value;
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::Manager;

static QUALITY: AtomicU8 = AtomicU8::new(1);

// Counts the actual UTF-8 payload held by the two caches, excluding allocator
// overhead and the separate recommendation queue.
#[tauri::command]
pub fn music_cache_sizes() -> Result<[usize; 2], String> {
    let streams = AUDIO_CACHE
        .lock()
        .map_err(|_| "Кэш потоков недоступен")?
        .iter()
        .map(|(key, (url, _))| key.len() + url.len())
        .sum();
    let lyrics = LYRICS_CACHE
        .lock()
        .map_err(|_| "Кэш текстов недоступен")?
        .iter()
        .map(|(key, (entry, _))| {
            key.len()
                + entry.synced_lyrics.as_ref().map_or(0, String::len)
                + entry.plain_lyrics.as_ref().map_or(0, String::len)
        })
        .sum();
    Ok([streams, lyrics])
}

#[tauri::command]
pub fn clear_lyrics_cache() -> Result<(), String> {
    LYRICS_CACHE
        .lock()
        .map_err(|_| "Кэш текстов недоступен")?
        .clear();
    Ok(())
}

// Explicit user-initiated diagnostics only. A host response (including a
// rejected HEAD) measures connectivity, not catalogue or playback availability.
#[tauri::command]
pub async fn source_response(id: String) -> Option<(u64, u16)> {
    let host = match id.as_str() {
        "hitmotop" => "https://rus.hitmotop.com/",
        "muzofond" => "https://muzofond.fm/",
        "mp3party" => "https://mp3party.net/",
        "audius" => "https://api.audius.co/",
        "soundcloud" => "https://api-v2.soundcloud.com/",
        "itunes" => "https://itunes.apple.com/",
        "yandex" => "https://api.music.yandex.net/",
        "spotify" => "https://api.spotify.com/",
        _ => return None,
    };
    let start = std::time::Instant::now();
    let response = HTTP
        .head(host)
        .timeout(std::time::Duration::from_secs(4))
        .send()
        .await
        .ok()?;
    Some((
        start.elapsed().as_millis() as u64,
        response.status().as_u16(),
    ))
}

#[tauri::command]
pub fn clear_music_cache() {
    if let Ok(mut c) = AUDIO_CACHE.lock() {
        c.clear()
    }
    if let Ok(mut c) = LYRICS_CACHE.lock() {
        c.clear()
    }
}
#[tauri::command]
pub fn set_quality(quality: String) {
    QUALITY.store(
        match quality.as_str() {
            "low" => 0,
            "high" => 2,
            _ => 1,
        },
        Ordering::Relaxed,
    );
    if let Ok(mut c) = AUDIO_CACHE.lock() {
        c.clear()
    }
}

pub fn ordered_formats(formats: &[Value]) -> Vec<&str> {
    sort_formats(formats, QUALITY.load(Ordering::Relaxed))
}

fn sort_formats(formats: &[Value], quality: u8) -> Vec<&str> {
    let mut entries: Vec<_> = formats
        .iter()
        .filter(|t| {
            t["snipped"] != true
                && matches!(
                    t["format"]["protocol"].as_str(),
                    Some("progressive" | "hls")
                )
                && t["url"]
                    .as_str()
                    .is_some_and(|url| url.starts_with("https://"))
        })
        .collect();
    // Keep the catalogue's order on ties. A master playlist can be unavailable
    // even when the individual audio streams are accessible.
    entries.sort_by_key(|t| {
        let master = t["preset"].as_str().is_some_and(|s| s.starts_with("abr_"));
        (master, std::cmp::Reverse(format_rank(t, quality)))
    });
    entries
        .into_iter()
        .filter_map(|t| t["url"].as_str())
        .collect()
}

fn format_rank(t: &Value, quality: u8) -> i32 {
    let preset = t["preset"].as_str().unwrap_or("");
    let bitrate = preset
        .split(|c: char| !c.is_ascii_digit())
        .filter_map(|s| s.parse::<i32>().ok())
        .find(|n| (24..=1000).contains(n))
        .unwrap_or(128);
    let direct = i32::from(t["format"]["protocol"].as_str() == Some("progressive"));
    match quality {
        0 => -2 * bitrate + direct,
        2 => 2 * bitrate + direct,
        _ => direct,
    }
}
#[test]
fn concrete_audio_before_master() {
    let items = ["aac_160k", "aac_96k", "abr_sq"].map(|p| {
        serde_json::json!({
            "format":{"protocol":"hls"}, "preset":p,"url":format!("https://example.org/{p}")
        })
    });
    for (mode, first) in [(0, "aac_96k"), (1, "aac_160k"), (2, "aac_160k")] {
        let urls = sort_formats(&items, mode);
        assert!(urls[0].ends_with(first));
        assert!(urls[2].ends_with("abr_sq"));
    }
}
#[tauri::command]
pub async fn fastest_stream(urls: Vec<String>) -> Option<String> {
    let mut tasks = tokio::task::JoinSet::new();
    for url in urls.into_iter().take(3) {
        let Ok(u) = reqwest::Url::parse(&url) else {
            continue;
        };
        if u.scheme() != "https"
            || !u.domain().is_some_and(|s| {
                s.ends_with(".hitmotop.com")
                    || s.ends_with(".sndcdn.com")
                    || s.ends_with(".soundcloud.cloud")
            })
        {
            continue;
        }
        tasks.spawn(async move { probe_audio(&url).await.then_some(url) });
    }
    while let Some(res) = tasks.join_next().await {
        if let Ok(Some(url)) = res {
            return Some(url);
        }
    }
    None
}

#[tauri::command]
pub async fn artist_albums(artist: String) -> Result<Vec<String>, &'static str> {
    let v = HTTP
        .get("https://itunes.apple.com/search")
        .query(&[
            ("term", artist.as_str()),
            ("entity", "album"),
            ("limit", "30"),
        ])
        .send()
        .await
        .map_err(|_| "Каталог недоступен")?
        .json::<Value>()
        .await
        .map_err(|_| "Ошибка каталога")?;
    let mut out = Vec::new();
    for row in v["results"].as_array().into_iter().flatten() {
        if !row["artistName"]
            .as_str()
            .unwrap_or("")
            .eq_ignore_ascii_case(&artist)
        {
            continue;
        }
        if let Some(name) = row["collectionName"].as_str() {
            if !out.iter().any(|a| a == name) {
                out.push(name.to_owned())
            }
        }
        if out.len() == 8 {
            break;
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn export_studio(
    app: tauri::AppHandle,
    name: String,
    data: String,
) -> Result<String, &'static str> {
    use std::io::Write;
    if !matches!(
        name.as_str(),
        "INTERPLAY-Wrapped.png" | "INTERPLAY-playlist.json" | "INTERPLAY-library.json"
    ) || data.len() > 8388608
    {
        return Err("Некорректный файл");
    }
    let bytes = BASE64_STANDARD.decode(data).map_err(|_| "Ошибка файла")?;
    let dir = app
        .path()
        .download_dir()
        .map_err(|_| "Нет папки загрузок")?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let file = dir.join(format!("{stamp}-{name}"));
    let mut out = std::fs::File::create_new(&file).map_err(|_| "Не удалось создать файл")?;
    out.write_all(&bytes)
        .map_err(|_| "Не удалось записать файл")?;
    Ok(file.to_string_lossy().into_owned())
}
