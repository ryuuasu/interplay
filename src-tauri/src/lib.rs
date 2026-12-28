mod studio;
mod cover_art;
mod connections;
mod updates;
mod offline;
#[cfg(target_os = "windows")]
mod window_shape;
use once_cell::sync::Lazy;
use qrcode::{render::svg, QrCode};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, REFERER, USER_AGENT};
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use urlencoding::encode;

static HTTP: Lazy<reqwest::Client> = Lazy::new(|| {
    let mut headers = HeaderMap::new();
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        ),
    );
    headers.insert(
        ACCEPT,
        HeaderValue::from_static(
            "text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8",
        ),
    );
    headers.insert(
        ACCEPT_LANGUAGE,
        HeaderValue::from_static("ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7"),
    );

    reqwest::Client::builder()
        .default_headers(headers)
        .timeout(Duration::from_secs(12))
        .connect_timeout(Duration::from_secs(5))
        .pool_max_idle_per_host(8)
        .redirect(reqwest::redirect::Policy::limited(8))
        .build()
        .expect("reqwest client build failed")
});

// Scope cached signed links to a connection, including late completions
// from a lookup that started before the network changed.
static NETWORK_EPOCH: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

fn audio_cache_key(url: &str, query: &str, duration: u32) -> String {
    let epoch = NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed);
    format!("{epoch}|{}|{}|{duration}", url.trim(), norm(query))
}

static AUDIO_CACHE: Lazy<Mutex<HashMap<String, (String, Instant)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static LYRICS_CACHE: Lazy<Mutex<HashMap<String, (LyricsResult, Instant)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static SC_CLIENT_ID: Lazy<Mutex<Option<(String, Instant)>>> = Lazy::new(|| Mutex::new(None));

const AUDIO_TTL: Duration = Duration::from_secs(5 * 60);
const LYRICS_TTL: Duration = Duration::from_secs(60 * 60);
const SC_ID_TTL: Duration = Duration::from_secs(6 * 3600);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackSignals {
    pub plays: Option<u64>,
    pub likes: Option<u64>,
    pub verified: bool,
    pub catalog: bool,
}

impl TrackSignals {
    fn from_provider(item: &Value) -> Self {
        let count = |fields: &[&str]| fields.iter().find_map(|&k|
            item[k].as_u64().or_else(|| item[k].as_str()?.parse().ok()));
        Self {
            plays: count(&["playback_count", "play_count", "plays"]),
            likes: count(&["likes_count", "favorite_count", "favorites_count"]),
            verified: item["user"]["verified"] == true || item["user"]["is_verified"] == true,
            catalog: false,
        }
    }
}

#[cfg(test)]
#[test]
fn recommendation_signals_keep_zero_and_missing_distinct() {
    let sc = TrackSignals::from_provider(&serde_json::json!({
        "playback_count": 0, "likes_count": null, "user": {"verified": true}
    }));
    assert_eq!((sc.plays, sc.likes, sc.verified), (Some(0), None, true));
    let audius = TrackSignals::from_provider(&serde_json::json!({
        "play_count": 8900, "favorite_count": 117, "user": {"is_verified": true}
    }));
    assert_eq!((audius.plays, audius.likes, audius.verified), (Some(8900), Some(117), true));
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Track {
    pub title: String,
    pub author: String,
    #[serde(default)]
    pub duration: u32,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub stream_url: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternatives: Vec<String>,
    #[serde(default)]
    pub source: String,
    // Preserve the concrete MP3 adapter without changing the existing source category.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default)]
    pub fallback_query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signals: Option<TrackSignals>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportResult {
    pub album_title: String,
    pub cover: Option<String>,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LyricsResult {
    pub synced_lyrics: Option<String>,
    pub plain_lyrics: Option<String>,
    pub lrc_duration: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppInfo {
    pub notes: Value,
    pub name: String,
    pub version: String,
}

fn cache_get<T: Clone>(
    map: &Mutex<HashMap<String, (T, Instant)>>,
    key: &str,
    ttl: Duration,
) -> Option<T> {
    let mut g = map.lock().ok()?;
    if let Some((v, ts)) = g.get(key) {
        if ts.elapsed() < ttl {
            return Some(v.clone());
        }
    }
    g.remove(key);
    None
}

fn cache_put<T>(map: &Mutex<HashMap<String, (T, Instant)>>, key: String, val: T, cap: usize) {
    if let Ok(mut g) = map.lock() {
        if g.len() >= cap {
            if let Some(oldest) = g
                .iter()
                .min_by_key(|(_, (_, ts))| *ts)
                .map(|(k, _)| k.clone())
            {
                g.remove(&oldest);
            }
        }
        g.insert(key, (val, Instant::now()));
    }
}

fn norm(s: &str) -> String {
    s.to_lowercase()
        .replace('ё', "е")
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn clean_title(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    for tail in [
        "(Official Audio)",
        "(Official Video)",
        "(Official Music Video)",
        "(Lyric Video)",
        "[Official Audio]",
        "[Official Video]",
        "(Audio)",
    ] {
        if let Some(idx) = s.to_lowercase().find(&tail.to_lowercase()) {
            s.truncate(idx);
        }
    }
    s.trim().to_string()
}

fn parse_duration_str(s: &str) -> u32 {
    let parts: Vec<u32> = s
        .trim()
        .split(':')
        .filter_map(|p| p.trim().parse::<u32>().ok())
        .collect();
    match parts.as_slice() {
        [m, sec] => m * 60 + sec,
        [h, m, sec] => h * 3600 + m * 60 + sec,
        _ => 0,
    }
}

fn upgrade_cover(url: &str) -> String {
    let mut u = url.trim().to_string();
    if u.starts_with("//") {
        u = format!("https:{u}");
    }
    if u.contains("avatars.yandex.net") {
        if let Some(idx) = u.rfind('/') {
            let tail = &u[idx + 1..];
            if tail.contains('x') || tail == "orig" {
                u.replace_range(idx + 1.., "400x400");
            }
        }
    }
    u.replace("100x100bb", "400x400bb")
        .replace("-large.", "-t500x500.")
}

fn relevance_score(query: &str, title: &str, author: &str) -> i32 {
    let q = norm(query);
    let t = norm(title);
    let a = norm(author);
    let full = format!("{a} {t}");
    let mut score = 0;
    if t == q || full == q {
        score += 120;
    }
    if t.contains(&q) {
        score += 55;
    }
    if full.contains(&q) {
        score += 45;
    }
    for tok in q.split_whitespace() {
        if tok.len() < 2 {
            continue;
        }
        if t.split_whitespace().any(|w| w == tok) {
            score += 22;
        } else if t.contains(tok) {
            score += 14;
        }
        if a.split_whitespace().any(|w| w == tok) {
            score += 18;
        } else if a.contains(tok) {
            score += 11;
        }
    }
    score
}

fn push_unique(out: &mut Vec<Track>, seen: &mut HashMap<String, usize>, mut tr: Track) {
    tr.title = clean_title(&tr.title);
    tr.author = tr.author.trim().to_string();
    if tr.title.is_empty() {
        return;
    }
    if tr.author.is_empty() {
        tr.author = "Неизвестный исполнитель".into();
    }
    if tr.fallback_query.is_empty() {
        tr.fallback_query = format!("{} {}", tr.author, tr.title);
    }
    if let Some(c) = tr.cover.take() {
        if !c.is_empty() {
            tr.cover = Some(upgrade_cover(&c));
        }
    }
    let k = format!("{}|{}", norm(&tr.title), norm(&tr.author));
    if let Some(&index) = seen.get(&k) {
        let existing = &mut out[index];
        if existing.cover.is_none() && tr.cover.is_some() {
            existing.cover = tr.cover;
        }
        if existing.duration == 0 && tr.duration > 0 {
            existing.duration = tr.duration;
        }
        // Keep independently playable versions when several catalogs return the same song.
        if existing.duration > 0 && tr.duration > 0 && existing.duration.abs_diff(tr.duration) > 12 {
            return;
        }
        if !tr.stream_url.is_empty() && (existing.stream_url.is_empty()
            || (existing.stream_url.starts_with("sc_api:") && tr.stream_url.starts_with("https://"))) {
            std::mem::swap(&mut existing.stream_url, &mut tr.stream_url);
            existing.source = tr.source;
            existing.provider = tr.provider;
            existing.signals = tr.signals;
        }
        for link in std::iter::once(tr.stream_url).chain(tr.alternatives) {
            if !link.is_empty() && link != existing.stream_url && !existing.alternatives.contains(&link)
                && existing.alternatives.len() < 5 {
                existing.alternatives.push(link);
            }
        }
        return;
    }
    seen.insert(k, out.len());
    out.push(tr);
}

/* ───────────────────── Источники аудио ───────────────────── */

// Keep a temporary, connection-scoped cooldown for refused or throttled catalogs.
// A missing response is not a successful empty search; never retry a refusal.
static CATALOG_COOLDOWN: Lazy<Mutex<HashMap<&'static str, Instant>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

fn catalog_cooldown_secs(status: u16, retry_after: Option<u64>) -> Option<u64> {
    match status {
        403 => Some(120),
        451 => Some(600),
        429 => Some(retry_after.unwrap_or(60).clamp(30, 900)),
        _ => None,
    }
}

async fn public_catalog_html(id: &'static str, url: &str, referer: &str) -> Option<String> {
    if CATALOG_COOLDOWN.lock().ok()?.get(id).is_some_and(|until| *until > Instant::now()) {
        return None;
    }
    let epoch = NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed);
    for attempt in 0..2 {
        let response = HTTP.get(url).header(REFERER, referer)
            .timeout(Duration::from_millis(3300)).send().await;
        match response {
            Ok(resp) if resp.status().is_success() => return resp.text().await.ok(),
            Ok(resp) => {
                let status = resp.status();
                if let Some(seconds) = catalog_cooldown_secs(status.as_u16(),
                    resp.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok())) {
                    if epoch == NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed) {
                        if let Ok(mut map) = CATALOG_COOLDOWN.lock() {
                            map.insert(id, Instant::now() + Duration::from_secs(seconds));
                        }
                    }
                    return None;
                }
                if !status.is_server_error() { return None; }
            }
            Err(err) if !err.is_timeout() && !err.is_connect() => return None,
            Err(_) => {}
        }
        if attempt == 0 { tokio::time::sleep(Duration::from_millis(220)).await; }
    }
    None
}

#[test]
fn catalog_refusal_and_throttling_do_not_trigger_immediate_retries() {
    assert_eq!(catalog_cooldown_secs(403, None), Some(120));
    assert_eq!(catalog_cooldown_secs(451, None), Some(600));
    assert_eq!(catalog_cooldown_secs(429, Some(120)), Some(120));
    assert_eq!(catalog_cooldown_secs(429, Some(5)), Some(30));
    assert_eq!(catalog_cooldown_secs(500, None), None);
}

async fn search_hitmotop(query: &str, limit: usize) -> Option<Vec<Track>> {
    let url = format!("https://rus.hitmotop.com/search?q={}", encode(query));
    let html = public_catalog_html("hitmotop", &url, "https://rus.hitmotop.com/").await?;
    let doc = Html::parse_document(&html);
    let Ok(item_sel) = Selector::parse("li.tracks__item") else {
        return None;
    };
    let title_sel = Selector::parse(".track__title").unwrap();
    let artist_sel = Selector::parse(".track__desc").unwrap();
    let time_sel = Selector::parse(".track__fulltime").unwrap();
    let img_sel = Selector::parse(".track__img").unwrap();
    let dl_sel = Selector::parse("a.track__download-btn").unwrap();

    let mut out = Vec::new();
    for el in doc.select(&item_sel).take(limit) {
        let title = el
            .select(&title_sel)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let author = el
            .select(&artist_sel)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let dur_s = el
            .select(&time_sel)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();

        let mut stream = el
            .select(&dl_sel)
            .next()
            .and_then(|a| a.value().attr("href"))
            .unwrap_or("")
            .to_string();
        if stream.is_empty() {
            if let Some(raw_meta) = el.value().attr("data-musmeta") {
                if let Ok(v) = serde_json::from_str::<Value>(raw_meta) {
                    stream = v["url"].as_str().unwrap_or("").to_string();
                }
            }
        }
        if stream.starts_with('/') {
            stream = format!("https://rus.hitmotop.com{stream}");
        }
        if stream.is_empty() {
            continue;
        }

        let cover = el.select(&img_sel).next().and_then(|n| {
            n.value()
                .attr("data-src")
                .or_else(|| n.value().attr("src"))
                .or_else(|| {
                    n.value().attr("style").and_then(|st| {
                        let start = st.find("url(")? + 4;
                        let end = st[start..].find(')')? + start;
                        Some(st[start..end].trim_matches(&['\'', '"', ' '][..]))
                    })
                })
                .map(|s| s.to_string())
        });

        out.push(Track {
            title: title.trim().to_string(),
            author: author.trim().to_string(),
            duration: parse_duration_str(&dur_s),
            cover,
            stream_url: stream,
            source: "open".into(),
            provider: Some("hitmotop".into()),
            alternatives: Vec::new(),
            fallback_query: String::new(),
            genre: None,
            tags: Vec::new(),
            signals: None,
        });
    }
    Some(out)
}

async fn search_muzofond(query: &str, limit: usize) -> Option<Vec<Track>> {
    let url = format!("https://muzofond.fm/search/{}", encode(query));
    let html = public_catalog_html("muzofond", &url, "https://muzofond.fm/").await?;
    let doc = Html::parse_document(&html);
    let Ok(item_sel) = Selector::parse("li.item") else {
        return None;
    };
    let artist_sel = Selector::parse(".artist").unwrap();
    let track_sel = Selector::parse(".track").unwrap();
    let play_sel = Selector::parse("li.play, [data-url]").unwrap();
    let dur_sel = Selector::parse(".duration").unwrap();

    let mut out = Vec::new();
    for el in doc.select(&item_sel).take(limit) {
        let mut stream = el
            .select(&play_sel)
            .find_map(|n| n.value().attr("data-url"))
            .unwrap_or("")
            .to_string();
        if stream.starts_with("//") {
            stream = format!("https:{stream}");
        } else if stream.starts_with('/') {
            stream = format!("https://muzofond.fm{stream}");
        }
        if stream.is_empty() {
            continue;
        }
        let title = el
            .select(&track_sel)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let author = el
            .select(&artist_sel)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let dur = el
            .select(&dur_sel)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();

        out.push(Track {
            title: title.trim().to_string(),
            author: author.trim().to_string(),
            duration: parse_duration_str(&dur),
            cover: None,
            stream_url: stream,
            source: "open".into(),
            provider: Some("muzofond".into()),
            alternatives: Vec::new(),
            fallback_query: String::new(),
            genre: None,
            tags: Vec::new(),
            signals: None,
        });
    }
    Some(out)
}

async fn search_mp3party(query: &str, limit: usize) -> Option<Vec<Track>> {
    let url = format!("https://mp3party.net/search?q={}", encode(query));
    let html = public_catalog_html("mp3party", &url, "https://mp3party.net/").await?;
    let doc = Html::parse_document(&html);
    let Ok(item_sel) = Selector::parse(".track, .song-item, [data-mp3]") else {
        return None;
    };
    let title_sel = Selector::parse(".track__title, .song-item__title, a").unwrap();
    let img_sel = Selector::parse("img").unwrap();

    let mut out = Vec::new();
    for el in doc.select(&item_sel).take(limit) {
        let mut stream = el
            .value()
            .attr("data-mp3")
            .or_else(|| el.value().attr("data-url"))
            .unwrap_or("")
            .to_string();
        if stream.starts_with("//") {
            stream = format!("https:{stream}");
        } else if stream.starts_with('/') {
            stream = format!("https://mp3party.net{stream}");
        }
        if stream.is_empty() {
            continue;
        }
        let raw = el
            .select(&title_sel)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let (author, title) = if let Some((a, t)) = raw.split_once(" - ") {
            (a.trim().to_string(), t.trim().to_string())
        } else {
            (String::new(), raw.trim().to_string())
        };
        let cover = el
            .select(&img_sel)
            .next()
            .and_then(|img| {
                img.value()
                    .attr("data-src")
                    .or_else(|| img.value().attr("src"))
            })
            .map(|s| s.to_string());

        out.push(Track {
            title,
            author,
            duration: 0,
            cover,
            stream_url: stream,
            source: "open".into(),
            provider: Some("mp3party".into()),
            alternatives: Vec::new(),
            fallback_query: String::new(),
            genre: None,
            tags: Vec::new(),
            signals: None,
        });
    }
    Some(out)
}

// The catalog also returns fuzzy substring matches (e.g. "andar" in "standar").
// Don't let those displace relevant results when Audius answers first.
fn audius_match(query: &str, title: &str, artist: &str, duration: u32) -> bool {
    let title = norm(title);
    let label = format!("{} {}", norm(artist), title);
    if title == query || label == query { return true; }
    if (1..10).contains(&duration) { return false; }
    let mut terms = query.split_whitespace().filter(|term| term.chars().count() > 1).peekable();
    if terms.peek().is_none() { return label.contains(query); }
    terms.any(|term| label.split_whitespace().any(|word| word.starts_with(term)))
}

#[cfg(test)]
#[test]
fn audius_search_matches_words() {
    assert!(!audius_match("onda andar", "Standar 2", "Bondan22", 2));
    assert!(!audius_match("onda andar", "Standar", "Bondan22", 124));
    assert!(audius_match("onda andar", "Sleep mode", "ONDA ANDAR", 171));
    assert!(audius_match("группа крови", "Группа крови (live)", "Кино", 240));
    assert!(audius_match("standar 2", "Standar 2", "Bondan22", 2));
}

fn track_genre(item: &Value) -> Option<String> {
    item["genre"].as_str().map(str::trim).filter(|s| !s.is_empty())
        .map(|s| s.chars().take(64).collect())
}

fn catalog_tags<'a>(tags: impl Iterator<Item = &'a str>) -> Vec<String> {
    tags.map(str::trim).filter(|s| !s.is_empty()).take(8)
        .map(|s| s.chars().take(64).collect()).collect()
}

fn audius_tags(item: &Value) -> Vec<String> {
    match &item["tags"] {
        Value::Array(tags) => catalog_tags(tags.iter().filter_map(Value::as_str)),
        Value::String(tags) => catalog_tags(tags.split(',')),
        _ => Vec::new(),
    }
}

fn soundcloud_tags(item: &Value) -> Vec<String> {
    let value = item["tag_list"].as_str().unwrap_or("");
    catalog_tags(value.split('"').enumerate().flat_map(|(i, part)| {
        if i % 2 == 0 { part.split_whitespace().collect::<Vec<_>>() } else { vec![part] }
    }))
}

async fn search_audius(query: &str, limit: usize, wave: bool) -> Option<Vec<Track>> {
    let normalized = norm(query);
    let resp = HTTP.get("https://api.audius.co/v1/tracks/search")
        .query(&[("query", query), ("app_name", "INTERPLAY"), ("limit", &limit.to_string())])
        .send().await.ok()?.error_for_status().ok()?;
    let json: Value = resp.json().await.ok()?;
    Some(json["data"].as_array()?.iter().filter_map(|item| {
        if item["is_streamable"] != true || item["is_stream_gated"] != false { return None; }
        let id = item["id"].as_str()?;
        if id.is_empty() || !id.bytes().all(|c| c.is_ascii_alphanumeric()) { return None; }
        let title = item["title"].as_str()?.trim();
        let author = item["user"]["name"].as_str()?.trim();
        let duration = item["duration"].as_u64().unwrap_or(0) as u32;
        if !wave && !audius_match(&normalized, title, author, duration) { return None; }
        Some(Track {
            title: title.into(),
            author: author.into(),
            duration,
            cover: item["artwork"]["480x480"].as_str().map(str::to_owned),
            stream_url: format!("https://api.audius.co/v1/tracks/{id}/stream?app_name=INTERPLAY"),
            source: "audius".into(), provider: None,
            alternatives: Vec::new(),
            fallback_query: String::new(),
            genre: track_genre(item),
            tags: audius_tags(item),
            signals: Some(TrackSignals::from_provider(item)),
        })
    }).collect())
}


fn audius_discovery_id(stream_url: &str) -> Option<String> {
    let url = reqwest::Url::parse(stream_url).ok()?;
    if url.scheme() != "https" || url.host_str()? != "api.audius.co"
        || url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let parts: Vec<_> = url.path_segments()?.collect();
    if let ["v1", "tracks", id, "stream"] = parts.as_slice() {
        if !id.is_empty() && id.len() <= 32 && id.bytes().all(|c| c.is_ascii_alphanumeric()) {
            return Some(id.to_string());
        }
    }
    None
}

#[tauri::command]
async fn related_audius_tracks(stream_url: String) -> Vec<Track> {
    let Some(id) = audius_discovery_id(&stream_url) else { return vec![] };
    audius_station(&format!("https://api.audius.co/v1/tracks/{id}/related"), &id).await
}

#[tauri::command]
async fn trending_audius_tracks() -> Vec<Track> {
    audius_station("https://api.audius.co/v1/tracks/trending", "").await
}

async fn audius_station(url: &str, id: &str) -> Vec<Track> {
    let Ok(response) = HTTP.get(url).query(&[("app_name", "INTERPLAY"), ("limit", "40")])
        .timeout(Duration::from_secs(5)).send().await else { return vec![] };
    let Ok(response) = response.error_for_status() else { return vec![] };
    let Ok(json) = response.json::<Value>().await else { return vec![] };
    let Some(items) = json["data"].as_array() else { return vec![] };
    let tracks: Vec<Track> = items.iter().take(40).filter_map(|item| {
        if item["is_streamable"] != true || item["is_stream_gated"] != false { return None; }
        let track_id = item["id"].as_str()?;
        if track_id == id || track_id.is_empty() || track_id.len() > 32 ||
            !track_id.bytes().all(|c| c.is_ascii_alphanumeric()) { return None; }
        let duration = u32::try_from(item["duration"].as_u64()?).ok()?;
        if !(40..=720).contains(&duration) { return None; }
        let title = item["title"].as_str()?.trim();
        let author = item["user"]["name"].as_str()?.trim();
        if title.is_empty() || author.is_empty() { return None; }
        Some(Track {
            title: title.into(), author: author.into(), duration,
            cover: item["artwork"]["480x480"].as_str().map(str::to_owned),
            stream_url: format!("https://api.audius.co/v1/tracks/{track_id}/stream?app_name=INTERPLAY"),
            source: "audius".into(), provider: None, alternatives: Vec::new(), fallback_query: String::new(),
            genre: track_genre(item), tags: audius_tags(item),
            signals: Some(TrackSignals::from_provider(item)),
        })
    }).collect();
    // Bound network work: existing radio probes reject dead or preview-only audio.
    let mut artists = HashMap::<String, usize>::new();
    let candidates: Vec<_> = tracks.into_iter().filter(|track| {
        let count = artists.entry(norm(&track.author)).or_default();
        *count += 1;
        *count <= 2
    }).take(9).collect();
    let mut groups = tokio::task::JoinSet::new();
    for batch in candidates.chunks(3) {
        let batch = batch.to_vec();
        groups.spawn(async move { wave_batch(Some(batch), true, true).await.unwrap_or_default() });
    }
    let mut result = Vec::new();
    while let Some(Ok(batch)) = groups.join_next().await { result.extend(batch); }
    result
}

#[test]
fn audius_discovery_accepts_only_known_track_url() {
    assert_eq!(audius_discovery_id("https://api.audius.co/v1/tracks/D7KyD/stream?app_name=INTERPLAY").as_deref(), Some("D7KyD"));
    for input in ["http://api.audius.co/v1/tracks/D7KyD/stream", "https://api.audius.co.evil.example/v1/tracks/D7KyD/stream",
        "https://api.audius.co/v1/tracks/D7KyD/related", "https://api.audius.co/v1/tracks/%2F/stream"] {
        assert!(audius_discovery_id(input).is_none());
    }
}

async fn search_itunes_meta(query: &str, limit: usize) -> Option<Vec<Track>> {
    let url = format!(
        "https://itunes.apple.com/search?term={}&media=music&entity=song&limit={}",
        encode(query),
        limit
    );
    let resp = HTTP.get(url).header(ACCEPT, "application/json")
        .send().await.ok()?.error_for_status().ok()?;
    let json = resp.json::<Value>().await.ok()?;
    let arr = json["results"].as_array()?;
    Some(arr.iter()
        .filter_map(|item| {
            let title = item["trackName"].as_str()?.trim().to_string();
            let author = item["artistName"].as_str()?.trim().to_string();
            let ms = item["trackTimeMillis"].as_u64().unwrap_or(0);
            let cover = item["artworkUrl100"].as_str().map(upgrade_cover);
            Some(Track {
                title,
                author,
                duration: (ms / 1000) as u32,
                cover,
                stream_url: String::new(),
                source: "itunes".into(), provider: None,
                alternatives: Vec::new(),
                fallback_query: String::new(),
                genre: None,
                tags: Vec::new(),
                signals: None,
            })
        })
        .collect())
}

/* ───────────────────── Restored metadata catalogues ───────────────────── */

// The historical Spotify adapter used official Client Credentials, never a playable
// Spotify stream. Keep it opt-in and read configuration from the process at runtime;
// no secrets are embedded in distributed binaries, persisted, or sent to other hosts.
static SPOTIFY_CATALOG_TOKEN: Lazy<tokio::sync::Mutex<Option<(String, Instant)>>> =
    Lazy::new(|| tokio::sync::Mutex::new(None));

fn spotify_catalog_enabled() -> bool {
    ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"].iter()
        .all(|name| std::env::var(name).is_ok_and(|value| !value.trim().is_empty()))
}

async fn spotify_catalog_token() -> Option<String> {
    let client_id = std::env::var("SPOTIFY_CLIENT_ID").ok()?;
    let client_secret = std::env::var("SPOTIFY_CLIENT_SECRET").ok()?;
    if client_id.trim().is_empty() || client_secret.trim().is_empty() { return None; }
    let mut cached = SPOTIFY_CATALOG_TOKEN.lock().await;
    if let Some((token, expires)) = cached.as_ref() {
        if *expires > Instant::now() { return Some(token.clone()); }
    }
    let response = HTTP.post("https://accounts.spotify.com/api/token")
        .basic_auth(client_id.trim(), Some(client_secret.trim()))
        .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(ACCEPT, "application/json")
        .body("grant_type=client_credentials")
        .timeout(Duration::from_secs(4))
        .send().await.ok()?.error_for_status().ok()?;
    let json: Value = response.json().await.ok()?;
    let token = json["access_token"].as_str()?.to_owned();
    if token.is_empty() { return None; }
    let ttl = json["expires_in"].as_u64().unwrap_or(0).saturating_sub(60);
    if ttl > 0 { *cached = Some((token.clone(), Instant::now() + Duration::from_secs(ttl.min(3600)))); }
    Some(token)
}

fn catalogue_artists(item: &Value) -> Option<Vec<String>> {
    let names = item["artists"].as_array()?.iter()
        .filter_map(|artist| artist["name"].as_str()).map(str::trim).filter(|name| !name.is_empty())
        .map(str::to_owned).collect::<Vec<_>>();
    (!names.is_empty()).then_some(names)
}

fn catalogue_track(title: &str, artist: String, ms: u64, cover: Option<String>, source: &str) -> Option<Track> {
    let title = title.trim();
    if title.is_empty() || artist.is_empty() { return None; }
    Some(Track {
        title: title.into(), author: artist, duration: (ms / 1000).min(u32::MAX as u64) as u32, cover,
        // Metadata only: the existing resolver looks for playable audio in available sources.
        stream_url: String::new(), alternatives: Vec::new(), source: source.into(), provider: None,
        fallback_query: String::new(), genre: None, tags: Vec::new(), signals: None,
    })
}

fn parse_spotify_catalogue_credits(json: &Value, limit: usize) -> Option<Vec<(Track, Vec<String>)>> {
    Some(json["tracks"]["items"].as_array()?.iter().filter_map(|item| {
        let cover = item["album"]["images"].as_array()
            .and_then(|images| images.get(1).or_else(|| images.first()))
            .and_then(|image| image["url"].as_str())
            .filter(|url| url.starts_with("https://")).map(str::to_owned);
        let credits = catalogue_artists(item)?;
        let track = catalogue_track(item["name"].as_str()?, credits.join(", "),
            item["duration_ms"].as_u64().unwrap_or(0), cover, "spotify")?;
        Some((track, credits))
    }).take(limit).collect())
}

#[cfg(test)]
fn parse_spotify_catalogue(json: &Value, limit: usize) -> Option<Vec<Track>> {
    Some(parse_spotify_catalogue_credits(json, limit)?.into_iter().map(|(track, _)| track).collect())
}

async fn search_spotify_meta(query: &str, limit: usize) -> Option<Vec<Track>> {
    Some(search_spotify_credits(query, limit).await?.into_iter().map(|(track, _)| track).collect())
}

async fn search_spotify_credits(query: &str, limit: usize) -> Option<Vec<(Track, Vec<String>)>> {
    let token = spotify_catalog_token().await?;
    let response = HTTP.get(format!("https://api.spotify.com/v1/search?q={}&type=track&limit={}", encode(query), limit.min(10)))
        .bearer_auth(token).header(ACCEPT, "application/json").timeout(Duration::from_secs(4))
        .send().await.ok()?.error_for_status().ok()?;
    parse_spotify_catalogue_credits(&response.json().await.ok()?, limit)
}

fn parse_yandex_catalogue_credits(json: &Value, limit: usize) -> Option<Vec<(Track, Vec<String>)>> {
    Some(json["result"]["tracks"]["results"].as_array()?.iter().filter_map(|item| {
        let track = if item["track"].is_object() { &item["track"] } else { item };
        let cover = track["coverUri"].as_str().map(|uri| {
            let uri = uri.replace("%%", "400x400");
            if uri.starts_with("https://") { uri }
            else if uri.starts_with("//") { format!("https:{uri}") }
            else { format!("https://{uri}") }
        }).filter(|url| reqwest::Url::parse(url).is_ok_and(|uri| uri.scheme() == "https"));
        let credits = catalogue_artists(track)?;
        let track = catalogue_track(track["title"].as_str()?, credits.join(", "),
            track["durationMs"].as_u64().unwrap_or(0), cover, "yandex")?;
        Some((track, credits))
    }).take(limit).collect())
}

#[cfg(test)]
fn parse_yandex_catalogue(json: &Value, limit: usize) -> Option<Vec<Track>> {
    Some(parse_yandex_catalogue_credits(json, limit)?.into_iter().map(|(track, _)| track).collect())
}

// Restore only the public metadata lookup used by the earlier app. Do not query
// private download endpoints or attempt to extract protected playback URLs.
async fn search_yandex_meta(query: &str, limit: usize) -> Option<Vec<Track>> {
    Some(search_yandex_credits(query, limit).await?.into_iter().map(|(track, _)| track).collect())
}

async fn search_yandex_credits(query: &str, limit: usize) -> Option<Vec<(Track, Vec<String>)>> {
    let url = format!("https://api.music.yandex.net/search?text={}&type=track&page=0", encode(query));
    let response = HTTP.get(url).header(ACCEPT, "application/json").timeout(Duration::from_secs(5))
        .send().await.ok()?.error_for_status().ok()?;
    parse_yandex_catalogue_credits(&response.json().await.ok()?, limit)
}

#[test]
fn restored_catalogues_parse_metadata_without_claiming_streams() {
    let spotify = serde_json::json!({"tracks":{"items":[{"name":"Song", "artists":[{"name":"A"},{"name":"B"}],
        "duration_ms":183456, "album":{"images":[{"url":"https://i.scdn.co/image/a"},{"url":"https://i.scdn.co/image/b"}]}}]}});
    let spotify = parse_spotify_catalogue(&spotify, 6).unwrap();
    assert_eq!(spotify.len(), 1);
    assert_eq!((&spotify[0].title[..], &spotify[0].author[..], spotify[0].duration, spotify[0].source.as_str()), ("Song", "A, B", 183, "spotify"));
    assert_eq!(spotify[0].cover.as_deref(), Some("https://i.scdn.co/image/b"));
    assert!(spotify[0].stream_url.is_empty() && spotify[0].alternatives.is_empty());

    let yandex = serde_json::json!({"result":{"tracks":{"results":[{"title":"Song","artists":[{"name":"Artist"}],
        "durationMs":177012,"coverUri":"avatars.yandex.net/get-music-content/id/%%"}]}}});
    let yandex = parse_yandex_catalogue(&yandex, 6).unwrap();
    assert_eq!(yandex.len(), 1);
    assert_eq!((&yandex[0].title[..], &yandex[0].author[..], yandex[0].duration, yandex[0].source.as_str()), ("Song", "Artist", 177, "yandex"));
    assert_eq!(yandex[0].cover.as_deref(), Some("https://avatars.yandex.net/get-music-content/id/400x400"));
    assert!(yandex[0].stream_url.is_empty() && yandex[0].alternatives.is_empty());
    assert!(parse_yandex_catalogue(&serde_json::json!({"error":"unauthorized"}), 6).is_none());
    assert!(parse_spotify_catalogue(&serde_json::json!({"results":[]}), 6).is_none());
}

/* ───────────────────── SoundCloud ───────────────────── */

async fn get_sc_client_id() -> Option<String> {
    static DISCOVERY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = DISCOVERY.lock().await;
    if let Ok(g) = SC_CLIENT_ID.lock() {
        if let Some((id, ts)) = g.as_ref() {
            if ts.elapsed() < SC_ID_TTL {
                return Some(id.clone());
            }
        }
    }
    let html = HTTP
        .get("https://soundcloud.com")
        .send()
        .await
        .ok()?
        .text()
        .await
        .ok()?;
    let mut scripts = Vec::new();
    let mut rest = html.as_str();
    while let Some(pos) = rest.find("https://a-v2.sndcdn.com/assets/") {
        let sub = &rest[pos..];
        let end = sub.find('"').or_else(|| sub.find('\''))?;
        let src = &sub[..end];
        if src.ends_with(".js") {
            scripts.push(src.to_string());
        }
        rest = &sub[end..];
    }
    for js_url in scripts.into_iter().rev().take(6) {
        let Ok(resp) = HTTP.get(&js_url).send().await else {
            continue;
        };
        let Ok(body) = resp.text().await else {
            continue;
        };
        if let Some(pos) = body.find("client_id:\"") {
            let tail = &body[pos + 11..];
            if let Some(end) = tail.find('"') {
                let id = &tail[..end];
                if id.len() == 32 && id.chars().all(|c| c.is_ascii_alphanumeric()) {
                    if let Ok(mut g) = SC_CLIENT_ID.lock() {
                        *g = Some((id.to_string(), Instant::now()));
                    }
                    return Some(id.to_string());
                }
            }
        }
    }
    None
}

async fn search_soundcloud(query: &str, limit: usize) -> Vec<Track> {
    search_soundcloud_checked(query, limit).await.unwrap_or_default()
}

async fn search_soundcloud_checked(query: &str, limit: usize) -> Option<Vec<Track>> {
    let Some(cid) = get_sc_client_id().await else {
        return None;
    };
    let url = format!(
        "https://api-v2.soundcloud.com/search/tracks?q={}&client_id={}&limit={}",
        encode(query),
        cid,
        limit
    );
    let resp = HTTP.get(&url).timeout(Duration::from_secs(5)).send().await.ok()?.error_for_status().ok()?;
    let Ok(json) = resp.json::<Value>().await else {
        return None;
    };
    let Some(arr) = json["collection"].as_array() else {
        return None;
    };

    Some(arr.iter()
        .filter_map(|item| {
            let title = item["title"].as_str()?.trim().to_string();
            let author = item["user"]["username"]
                .as_str()
                .unwrap_or("")
                .trim()
                .to_string();
            let dur = (item["duration"].as_u64().unwrap_or(0) / 1000) as u32;
            let cover = item["artwork_url"]
                .as_str()
                .or_else(|| item["user"]["avatar_url"].as_str())
                .map(upgrade_cover);

            let transcodings = item["media"]["transcodings"].as_array()?;
            let auth = item["track_authorization"].as_str().unwrap_or("");
            let mut formats = studio::ordered_formats(transcodings).into_iter().map(|api_stream| {
                let sep = if api_stream.contains('?') { '&' } else { '?' };
                format!("sc_api:{api_stream}{sep}client_id={cid}&track_authorization={auth}")
            });
            let stream_url = formats.next()?;
            let fallback_query = format!("{author} {title}");

            Some(Track {
                title,
                author,
                duration: dur,
                cover,
                stream_url,
                source: "soundcloud".into(), provider: None,
                alternatives: formats.take(3).collect(),
                fallback_query,
                genre: track_genre(item),
                tags: soundcloud_tags(item),
                signals: Some(TrackSignals::from_provider(item)),
            })
        })
        .collect())
}

/* ───────────────────── Поиск треков ───────────────────── */

// Dropping the set cancels outstanding HTTP requests, including on superseded input.
// Check short byte ranges, with a shared cap across all wave seeds.
async fn wave_batch(batch: Option<Vec<Track>>, wave: bool, recommend: bool) -> Option<Vec<Track>> {
    if !wave { return batch; }
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(8);
    let mut checked = Vec::new();
    let mut requests = tokio::task::JoinSet::new();
    let mut tracks = batch?;
    // Prioritise promising candidates before spending the bounded probe budget.
    // The full recommendation policy is applied by track-quality.js.
    if recommend {
        tracks.retain(|t| (75..=420).contains(&t.duration) && t.title.chars().count() <= 85);
        tracks.sort_by_cached_key(|t| std::cmp::Reverse(t.signals.as_ref().map(|m| (
            m.plays.is_none_or(|v| v >= 5000) && m.likes.is_none_or(|v| v >= 100),
            !norm(&t.title).split_whitespace().any(|w| matches!(w, "remix"|"mix"|"set"|"cover"|"ремикс"|"freestyle")),
            m.verified, m.plays.unwrap_or_default(), m.likes.unwrap_or_default()
        ))));
    }
    let limit = if recommend && tracks.first().is_some_and(|t| t.source=="soundcloud") { 10 }
        else if tracks.first().is_some_and(|t| t.source == "soundcloud") { 6 } else { 3 };
    // Short samples stay searchable, but shouldn't use a probe slot in the radio queue.
    for mut track in tracks.into_iter().filter(|t| t.duration == 0 || t.duration >= 20).take(limit) {
        requests.spawn(async move {
            let _slot = SLOTS.acquire().await.ok()?;
            tokio::time::timeout(Duration::from_secs(3), async {
                // A failed encoding doesn't make the recording unavailable.
                // Keep the same time and concurrency budget for both formats.
                for attempt in 0..=1 {
                    if attempt != 0 {
                        std::mem::swap(&mut track.stream_url, track.alternatives.first_mut()?);
                    }
                    let source = &track.stream_url;
                    let key = audio_cache_key(source, "", track.duration);
                    let url = if source.starts_with("sc_api:") {
                        let Some(url) = resolve_sc_api(source).await else { continue };
                        url
                    } else { source.clone() };
                    if !probe_audio(&url).await { continue; }
                    if source.starts_with("sc_api:") || source.starts_with("https://rus.hitmotop.com/") {
                        cache_put(&AUDIO_CACHE, key, url, 160);
                    }
                    return Some(track);
                }
                None
            }).await.ok().flatten()
        });
    }
    // A slow tail must not hold up the whole provider.
    let mut until = tokio::time::Instant::now() + Duration::from_secs(5);
    while let Ok(Some(result)) = tokio::time::timeout_at(until, requests.join_next()).await {
        if let Ok(Some(track)) = result {
            if checked.is_empty() {
                until = until.min(tokio::time::Instant::now() + Duration::from_millis(650));
            }
            checked.push(track);
        }
    }
    Some(checked)
}

// These are the connected catalogue adapters, not imported playlist labels.
const SEARCH_SOURCES: &[(&str, &str)] = &[
    ("hitmotop", "Hitmotop"),
    ("muzofond", "Muzofond"),
    ("mp3party", "MP3party"),
    ("audius", "Audius"),
    ("soundcloud", "SoundCloud"),
    ("itunes", "iTunes (каталог)"),
    ("yandex", "Яндекс Музыка (каталог)"),
    ("spotify", "Spotify (каталог)"),
];

#[derive(Serialize)]
struct SearchSource {
    id: &'static str,
    label: &'static str,
}

#[tauri::command]
fn search_sources() -> Vec<SearchSource> {
    let spotify = spotify_catalog_enabled();
    SEARCH_SOURCES.iter().filter(|&&(id, _)| id != "spotify" || spotify)
        .map(|&(id, label)| SearchSource { id, label }).collect()
}

fn catalog_source_ids(full: bool, wave: bool, recommend: bool, provider: Option<&str>, manual_search: bool, spotify: bool) -> Vec<&'static str> {
    SEARCH_SOURCES.iter().filter_map(|&(id, _)| {
        let enabled = match id {
            "itunes" => full && (!wave || recommend),
            "yandex" => manual_search && full && !wave,
            "spotify" => manual_search && spotify && full && !wave,
            _ => true,
        };
        (enabled && provider.is_none_or(|selected| selected == id)).then_some(id)
    }).collect()
}

fn catalog_requests(q: &str, full: bool, wave: bool, recommend: bool) -> tokio::task::JoinSet<Option<Vec<Track>>> {
    catalog_requests_for(q, full, wave, recommend, None, false)
}

fn catalog_requests_for(q: &str, full: bool, wave: bool, recommend: bool, provider: Option<&str>, manual_search: bool) -> tokio::task::JoinSet<Option<Vec<Track>>> {
    let mut tasks = tokio::task::JoinSet::new();
    let spotify = manual_search && spotify_catalog_enabled();
    for id in catalog_source_ids(full, wave, recommend, provider, manual_search, spotify) {
        let q = q.to_owned();
        tasks.spawn(async move {
            match id {
                "hitmotop" => wave_batch(search_hitmotop(&q, if full { 18 } else { 5 }).await, wave, recommend).await,
                "muzofond" => wave_batch(search_muzofond(&q, if full { 14 } else { 4 }).await, wave, recommend).await,
                "mp3party" => wave_batch(search_mp3party(&q, if full { 12 } else { 4 }).await, wave, recommend).await,
                "audius" => wave_batch(search_audius(&q, if recommend { 40 } else if full { 10 } else { 5 }, wave).await, wave, recommend).await,
                // Metadata playback filters by recording before probing. The first
                // ten search hits can consist entirely of remixes and covers.
                "soundcloud" => wave_batch(search_soundcloud_checked(&q, if recommend || !full { 50 } else { 10 }).await, wave, recommend).await,
                "yandex" => search_yandex_meta(&q, 6).await,
                "spotify" => search_spotify_meta(&q, 6).await,
                "itunes" => {
                    if recommend {
                        tokio::time::timeout(Duration::from_secs(3), search_itunes_meta(&q, 40)).await.ok().flatten()
                    } else { search_itunes_meta(&q, 10).await }
                }
                _ => None,
            }
        });
    }
    tasks
}

#[test]
fn search_source_selection_matches_real_catalogs() {
    let all: Vec<_> = SEARCH_SOURCES.iter().map(|&(id, _)| id).collect();
    assert_eq!(catalog_source_ids(true, false, false, None, true, true), all);
    for id in all {
        assert_eq!(catalog_source_ids(true, false, false, Some(id), true, true), vec![id]);
    }
    assert!(catalog_source_ids(true, false, false, Some("spotify"), true, false).is_empty());
    assert!(!catalog_source_ids(true, false, false, None, true, false).contains(&"spotify"));
    assert!(catalog_source_ids(true, false, false, None, true, false).contains(&"yandex"));
    for id in ["itunes", "spotify", "yandex"] {
        assert!(!catalog_source_ids(false, false, false, None, false, true).contains(&id));
        assert!(!catalog_source_ids(true, true, false, None, false, true).contains(&id));
    }
    assert!(catalog_source_ids(true, true, true, None, false, true).contains(&"itunes"));
    for id in ["spotify", "yandex"] {
        assert!(!catalog_source_ids(true, true, true, None, false, true).contains(&id));
        // Even a future full caller of the shared resolver entry point must not query them.
        assert!(!catalog_source_ids(true, false, false, None, false, true).contains(&id));
        assert!(catalog_source_ids(true, false, false, Some(id), false, true).is_empty());
    }
}

// Recommendation candidates have separate catalogue and audio provenance.
// A catalogue row is not a playable track until the dedicated resolver confirms
// the exact recording and probes its bytes; existing manual playback is unchanged.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecommendationTrack {
    #[serde(flatten)]
    track: Track,
    catalog_source: String,
    catalog_credits: Vec<String>,
    // Native-only original streaming-catalog candidate. Never accepted from IPC.
    #[serde(skip)]
    audio_candidate: Option<Track>,
    recommendation_evidence: String,
    recommendation_seed: String,
    #[serde(default)]
    verified_wave: bool,
}

static ISSUED_RECOMMENDATIONS: Lazy<Mutex<HashMap<String, (RecommendationTrack, Instant)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static RESOLVED_RECOMMENDATIONS: Lazy<Mutex<HashMap<String, (RecommendationTrack, Instant)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
const RECOMMEND_CANDIDATE_TTL: Duration = Duration::from_secs(300);
const RECOMMEND_STREAM_TTL: Duration = Duration::from_secs(90);

fn explicit_catalog_credits(author: &str) -> Vec<String> {
    // iTunes supplies one artistName string, not an array. A comma or punctuation
    // can be part of a legitimate band name, so only explicit feature phrases split.
    let lower = author.to_ascii_lowercase();
    let separators = [" feat. ", " feat ", " featuring ", " ft. ", " ft "];
    let mut offset = 0;
    let mut credits = Vec::new();
    loop {
        let next = separators.iter().filter_map(|separator|
            lower[offset..].find(separator).map(|pos| (pos + offset, separator.len())))
            .min_by_key(|(pos, _)| *pos);
        let end = next.map_or(author.len(), |(pos, _)| pos);
        let credit = author[offset..end].trim();
        if !credit.is_empty() { credits.push(credit.to_owned()); }
        let Some((pos, length)) = next else { break; };
        offset = pos + length;
    }
    credits
}

fn recommendation_artist_matches(author: &str, credits: &[String], artist: &str) -> bool {
    let seed = norm(artist);
    !seed.is_empty() && (norm(author) == seed || credits.iter().any(|credit| norm(credit) == seed))
}

fn recommendation_title(track: &Track) -> String {
    let title = clean_title(&track.title);
    if let Some((prefix, rest)) = title.split_once(" - ") {
        if norm(prefix) == norm(&track.author) { return norm(rest); }
    }
    norm(&title)
}

fn matching_recommendation_metadata(track: &Track, credits: &[String], artist: &str, title: Option<&str>) -> bool {
    (75..=420).contains(&track.duration) && track.title.chars().count() <= 85
        && !recommendation_title(track).is_empty()
        && recommendation_artist_matches(&track.author, credits, artist)
        && title.is_none_or(|title| recommendation_title(track) == norm(&clean_title(title)))
        && matches!(track.source.as_str(), "yandex" | "itunes" | "spotify")
}

// Streaming catalogues can supply exact artist-specific metadata. Require genuine provider
// quality evidence; an uploader name alone or a global chart is not evidence.
fn matching_stream_catalog(track: &Track, artist: &str, title: Option<&str>) -> bool {
    allowed_recommendation_audio(&track.source, track.provider.as_deref(), &track.stream_url)
        && (75..=420).contains(&track.duration) && track.title.chars().count() <= 85
        && !recommendation_title(track).is_empty()
        && norm(&track.author) == norm(artist)
        && title.is_none_or(|title| recommendation_title(track) == norm(&clean_title(title)))
        && track.signals.as_ref().is_some_and(|signals| signals.verified
            || (signals.plays.is_some_and(|plays| plays >= 5000) && signals.likes.is_some_and(|likes| likes >= 100)))
}

fn recommendation_key(candidate: &RecommendationTrack) -> String {
    format!("{}|{}|{}|{}|{}", candidate.catalog_source, norm(&candidate.recommendation_seed),
        norm(&candidate.track.author), recommendation_title(&candidate.track), candidate.track.duration)
}

fn recommendation_metadata(track: Track, catalog_credits: Vec<String>, artist: &str) -> RecommendationTrack {
    let catalog_source = track.source.clone();
    let mut track = track;
    // Catalogue provenance is evidence of a published recording, not verification
    // of an artist badge or audio availability.
    track.signals.get_or_insert(TrackSignals { plays: None, likes: None, verified: false, catalog: false }).catalog = true;
    RecommendationTrack {
        track, catalog_source, catalog_credits, audio_candidate: None, recommendation_evidence: "artist".into(),
        recommendation_seed: artist.into(), verified_wave: false,
    }
}

#[tauri::command]
async fn recommend_catalog(artist: String, title: Option<String>) -> Vec<RecommendationTrack> {
    let artist = artist.trim();
    let title = title.as_deref().map(str::trim).filter(|title| !title.is_empty());
    if artist.is_empty() || artist.chars().count() > 160 || norm(artist).is_empty()
        || title.is_some_and(|title| title.chars().count() > 160 || norm(title).is_empty()) {
        return vec![];
    }
    // Never use a title-only word, mood, genre or global chart to discover candidates.
    let query = title.map_or_else(|| artist.to_owned(), |title| format!("{artist} {title}"));
    let mut jobs = tokio::task::JoinSet::new();
    let q = query.clone();
    jobs.spawn(async move { search_yandex_credits(&q, 20).await });
    let q = query.clone();
    jobs.spawn(async move {
        Some(search_itunes_meta(&q, 24).await?.into_iter().map(|track| {
            let credits = explicit_catalog_credits(&track.author);
            (track, credits)
        }).collect::<Vec<_>>())
    });
    if spotify_catalog_enabled() {
        let q = query.clone();
        jobs.spawn(async move { search_spotify_credits(&q, 10).await });
    }
    // Artist radio should not exhaust its first page on metadata with no audio.
    // Start the streaming catalogues concurrently within the same deadline.
    let mut streams = tokio::task::JoinSet::new();
    let start_streams = |streams: &mut tokio::task::JoinSet<Option<Vec<Track>>>| {
        let q = query.clone();
        streams.spawn(async move { search_audius(&q, 12, false).await });
        let q = query.clone();
        streams.spawn(async move { Some(search_soundcloud(&q, 24).await) });
    };
    if title.is_none() { start_streams(&mut streams); }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    let mut rows = Vec::new();
    while let Ok(Some(batch)) = tokio::time::timeout_at(deadline, jobs.join_next()).await {
        if let Ok(Some(batch)) = batch {
            rows.extend(batch.into_iter().filter(|(track, credits)| matching_recommendation_metadata(track, credits, artist, title)));
        }
    }
    if title.is_none() || rows.is_empty() {
        if title.is_some() { start_streams(&mut streams); }
        while let Ok(Some(batch)) = tokio::time::timeout_at(deadline, streams.join_next()).await {
            if let Ok(Some(batch)) = batch {
                rows.extend(batch.into_iter().filter(|track| matching_stream_catalog(track, artist, title))
                    .map(|track| { let credits = vec![track.author.clone()]; (track, credits) }));
            }
        }
        rows.sort_by_cached_key(|(track, _)| std::cmp::Reverse(track.signals.as_ref().map(|signals|
            (signals.verified, signals.plays.unwrap_or_default(), signals.likes.unwrap_or_default()))));
    }
    // Provider completeness differs. Prefer the richer catalogue and preserve stable
    // ranking within each provider; neither arrival order nor chart traffic is used.
    rows.sort_by_key(|(row, _)| match row.source.as_str() {
        "soundcloud" | "audius" => 0, "yandex" => 1, "spotify" => 2, _ => 3
    });
    let mut seen = std::collections::HashSet::new();
    rows.into_iter().filter(|(track, _)| seen.insert((norm(&track.author), recommendation_title(track))))
        .take(24).map(|(track, credits)| {
            let audio_candidate = matches!(track.source.as_str(), "soundcloud" | "audius").then(|| track.clone());
            let mut candidate = recommendation_metadata(track, credits, artist);
            candidate.audio_candidate = audio_candidate;
            candidate.track.stream_url.clear();
            candidate.track.alternatives.clear();
            candidate.track.fallback_query.clear();
            cache_put(&ISSUED_RECOMMENDATIONS, recommendation_key(&candidate), candidate.clone(), 640);
            candidate
        }).collect()
}

// Strict recommendations accept only the two actual public streaming adapters.
// Keep this allowlist independent from ordinary manual search and playback.
fn allowed_recommendation_audio(source: &str, provider: Option<&str>, raw: &str) -> bool {
    if provider.is_some_and(|provider| !provider.is_empty() && provider != source) { return false; }
    match source {
        "audius" => audius_discovery_id(raw).is_some()
            && reqwest::Url::parse(raw).is_ok_and(|url| url.query() == Some("app_name=INTERPLAY") && url.fragment().is_none()),
        "soundcloud" => {
            let Some(raw) = raw.strip_prefix("sc_api:") else { return false; };
            let Ok(url) = reqwest::Url::parse(raw) else { return false; };
            if url.scheme() != "https" || url.host_str() != Some("api-v2.soundcloud.com")
                || url.port().is_some() || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
                return false;
            }
            let Some(segments) = url.path_segments() else { return false; };
            let parts: Vec<_> = segments.collect();
            if let ["media", id, hash, "stream", protocol] = parts.as_slice() {
                id.strip_prefix("soundcloud:tracks:").is_some_and(|id| !id.is_empty() && id.bytes().all(|c| c.is_ascii_digit()))
                    && !hash.is_empty() && hash.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
                    && matches!(*protocol, "hls" | "progressive")
                    && !url.path().to_ascii_lowercase().contains("preview")
            } else { false }
        }
        _ => false,
    }
}

fn allowed_recommendation_media_url(source: &str, raw: &str) -> bool {
    if source == "audius" { return allowed_recommendation_audio(source, None, raw); }
    if source != "soundcloud" { return false; }
    reqwest::Url::parse(raw).is_ok_and(|url| {
        url.scheme() == "https" && url.port().is_none() && url.username().is_empty()
            && url.password().is_none() && url.fragment().is_none()
            && url.host_str().is_some_and(|host| host.ends_with(".sndcdn.com") || host.ends_with(".soundcloud.cloud"))
            && !url.path().to_ascii_lowercase().contains("preview")
    })
}

static STRICT_AUDIO_CACHE: Lazy<Mutex<HashMap<String, (String, Instant)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

#[tauri::command]
async fn resolve_recommendation_audio(
    stream_url: String, source: String, provider: Option<String>,
    force: Option<bool>, refresh: Option<bool>, excluded_urls: Option<Vec<String>>, duration: Option<u32>,
) -> Result<String, String> {
    let unavailable = || "No permitted recommendation stream available".to_owned();
    if !allowed_recommendation_audio(&source, provider.as_deref(), &stream_url) {
        return Err(unavailable());
    }
    let epoch = NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed);
    let key = audio_cache_key(&stream_url, "", duration.unwrap_or_default());
    let failed = excluded_urls.unwrap_or_default();
    if !force.unwrap_or(false) && !refresh.unwrap_or(false) {
        if let Some(url) = cache_get(&STRICT_AUDIO_CACHE, &key, RECOMMEND_STREAM_TTL) {
            if allowed_recommendation_media_url(&source, &url) && !excluded(&url, &failed) { return Ok(url); }
        }
    }
    let url = if source == "soundcloud" { resolve_sc_api(&stream_url).await.ok_or_else(unavailable)? }
        else { stream_url };
    if !allowed_recommendation_media_url(&source, &url) || excluded(&url, &failed) || !probe_audio(&url).await
        || NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed) != epoch {
        return Err(unavailable());
    }
    cache_put(&STRICT_AUDIO_CACHE, key, url.clone(), 160);
    Ok(url)
}

fn matching_recommendation_recording(meta: &Track, audio: &Track) -> bool {
    // Unknown durations are not proof of the same recording. Do not accept
    // extra artists, remixes, alternate titles, previews or truncated samples.
    allowed_recommendation_audio(&audio.source, audio.provider.as_deref(), &audio.stream_url)
        && audio.duration > 0 && meta.duration > 0
        && audio.duration.abs_diff(meta.duration) <= 5
        && !norm(&meta.author).is_empty() && norm(&audio.author) == norm(&meta.author)
        && !recommendation_title(meta).is_empty()
        && recommendation_title(audio) == recommendation_title(meta)
}

async fn probe_recommendation_version(candidate: Track, duration: u32, epoch: usize) -> Option<Track> {
    // All recommendation probes share the same small budget, even when several
    // exact recording resolutions run concurrently.
    static PROBE_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(8);
    let _slot = PROBE_SLOTS.acquire().await.ok()?;
    for source in std::iter::once(candidate.stream_url.clone()).chain(candidate.alternatives.clone()).take(2) {
        if !allowed_recommendation_audio(&candidate.source, candidate.provider.as_deref(), &source) { continue; }
        let url = if source.starts_with("sc_api:") {
            let Some(url) = resolve_sc_api(&source).await else { continue; };
            url
        } else { source.clone() };
        if !allowed_recommendation_media_url(&candidate.source, &url) || !probe_audio(&url).await { continue; }
        let mut candidate = candidate;
        // Retain a renewable provider URL rather than an expiring resolved CDN URL.
        candidate.stream_url = source;
        candidate.alternatives.clear();
        // Strict playback reuses only this separately validated stream cache.
        if NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed) == epoch {
            cache_put(&STRICT_AUDIO_CACHE, audio_cache_key(&candidate.stream_url, "", duration), url, 160);
        }
        return Some(candidate);
    }
    None
}

#[tauri::command]
async fn resolve_recommendation(track: RecommendationTrack) -> Option<RecommendationTrack> {
    if track.verified_wave || track.recommendation_evidence != "artist" || !track.track.stream_url.is_empty() {
        return None;
    }
    // Only catalogue-issued candidates from the current session may request this
    // strict resolution path. Do not trust a frontend-supplied catalogue badge.
    let key = recommendation_key(&track);
    let mut issued = cache_get(&ISSUED_RECOMMENDATIONS, &key, RECOMMEND_CANDIDATE_TTL)?;
    if track.catalog_credits != issued.catalog_credits { return None; }
    let epoch = NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed);
    let resolved_key = format!("{epoch}|{key}");
    if let Some(cached) = cache_get(&RESOLVED_RECOMMENDATIONS, &resolved_key, RECOMMEND_STREAM_TTL) {
        if allowed_recommendation_audio(&cached.track.source, cached.track.provider.as_deref(), &cached.track.stream_url) { return Some(cached); }
    }

    // Only a bounded, exact artist+track lookup reaches the playable adapters.
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let _slot = tokio::time::timeout_at(deadline, SLOTS.acquire()).await.ok()?.ok()?;
    let query = format!("{} {}", issued.track.author, issued.track.title);
    // Exact artist+title only. No MP3 aggregator, metadata-only catalogue,
    // third-party fallback or unrestricted resolver is called on this route.
    let mut catalogs = tokio::task::JoinSet::new();
    let mut probes = tokio::task::JoinSet::new();
    if let Some(candidate) = issued.audio_candidate.take() {
        // Already obtained from the native-issued streaming catalogue. Avoid a
        // repeated search or swapping the publishing uploader for another account.
        if !matching_recommendation_recording(&issued.track, &candidate)
            || !matching_stream_catalog(&candidate, &issued.recommendation_seed, None) { return None; }
        probes.spawn(probe_recommendation_version(candidate, issued.track.duration, epoch));
    } else {
        let q = query.clone();
        catalogs.spawn(async move { search_audius(&q, 10, false).await });
        let q = query.clone();
        catalogs.spawn(async move { Some(search_soundcloud(&q, 20).await) });
    }
    let mut seen = std::collections::HashSet::new();
    let mut resolved = None;
    while !catalogs.is_empty() || !probes.is_empty() {
        tokio::select! {
            _ = tokio::time::sleep_until(deadline) => break,
            Some(batch) = catalogs.join_next(), if !catalogs.is_empty() => {
                let Ok(Some(mut batch)) = batch else { continue; };
                batch.retain(|candidate| matching_recommendation_recording(&issued.track, candidate));
                batch.sort_by_cached_key(|candidate| latency_rank(&candidate.stream_url));
                for candidate in batch.into_iter().filter(|candidate|
                    seen.insert(candidate.stream_url.clone())).take(2) {
                    probes.spawn(probe_recommendation_version(candidate, issued.track.duration, epoch));
                }
            },
            Some(result) = probes.join_next(), if !probes.is_empty() => {
                if let Ok(Some(candidate)) = result { resolved = Some(candidate); break; }
            }
        }
    }
    let candidate = resolved?;
    if epoch != NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed) { return None; }
    // Keep published catalogue artist/title/cover/duration intact, but accurately
    // name the service which actually supplied the playable version.
    issued.track.source = candidate.source;
    issued.track.provider = candidate.provider;
    issued.track.stream_url = candidate.stream_url;
    issued.track.alternatives = candidate.alternatives;
    issued.track.fallback_query.clear();
    if issued.track.cover.is_none() { issued.track.cover = candidate.cover; }
    if issued.track.genre.is_none() { issued.track.genre = candidate.genre; }
    if issued.track.tags.is_empty() { issued.track.tags = candidate.tags; }
    let signals = candidate.signals.unwrap_or(TrackSignals { plays: None, likes: None, verified: false, catalog: false });
    issued.track.signals = Some(TrackSignals { catalog: true, ..signals });
    issued.verified_wave = true;
    cache_put(&RESOLVED_RECOMMENDATIONS, resolved_key, issued.clone(), 320);
    Some(issued)
}

#[test]
fn recommendation_catalog_requires_exact_credited_artist_and_track() {
    let mut track: Track = serde_json::from_value(serde_json::json!({
        "title":"Love", "author":"Artist, Guest", "source":"yandex", "duration":180
    })).unwrap();
    let credits = vec!["Artist".into(), "Guest".into()];
    assert!(matching_recommendation_metadata(&track, &credits, "Artist", None));
    assert!(matching_recommendation_metadata(&track, &credits, "Guest", Some("Love")));
    assert!(!matching_recommendation_metadata(&track, &credits, "Art", None));
    assert!(!matching_recommendation_metadata(&track, &credits, "Other", Some("Love")));
    assert!(!matching_recommendation_metadata(&track, &credits, "Artist", Some("Other")));
    track.author = "Artist Other".into();
    assert!(!matching_recommendation_metadata(&track, &["Artist Other".into()], "Artist", None));
    track.author = "Artist".into();
    let candidate = recommendation_metadata(track, vec!["Artist".into()], "Artist");
    let json = serde_json::to_value(&candidate).unwrap();
    assert_eq!(json["catalogSource"], "yandex");
    assert_eq!(json["catalogCredits"], serde_json::json!(["Artist"]));
    assert_eq!(json["recommendationEvidence"], "artist");
    assert_eq!(json["recommendationSeed"], "Artist");
    assert_eq!(json["verifiedWave"], false);
    assert_eq!(json["signals"]["catalog"], true);
    assert_eq!(json["stream_url"], "");
    let decoded: RecommendationTrack = serde_json::from_value(json).unwrap();
    assert_eq!(recommendation_key(&decoded), recommendation_key(&candidate));
}

#[test]
fn recommendation_catalog_credits_are_provider_authored() {
    let spotify = serde_json::json!({"tracks":{"items":[{"name":"Song","artists":[{"name":"Earth, Wind & Fire"},{"name":"Guest"}],"duration_ms":180000}] }});
    let spotify = parse_spotify_catalogue_credits(&spotify, 4).unwrap();
    let (track, credits) = &spotify[0];
    assert_eq!(credits, &vec!["Earth, Wind & Fire".to_owned(), "Guest".to_owned()]);
    assert_eq!(track.author, "Earth, Wind & Fire, Guest");
    assert!(recommendation_artist_matches(&track.author, credits, "Guest"));
    assert!(!recommendation_artist_matches(&track.author, credits, "Earth"));
    let yandex = serde_json::json!({"result":{"tracks":{"results":[{"track":{"title":"Song","artists":[{"name":"Band x Name"},{"name":"Guest"}],"durationMs":180000}}]}}});
    let yandex = parse_yandex_catalogue_credits(&yandex, 4).unwrap();
    assert_eq!(yandex[0].1, vec!["Band x Name".to_owned(), "Guest".to_owned()]);
    assert_eq!(explicit_catalog_credits("Earth, Wind & Fire & AC/DC"), vec!["Earth, Wind & Fire & AC/DC"]);
    assert_eq!(explicit_catalog_credits("Band FEAT. Artist ft Guest"), vec!["Band", "Artist", "Guest"]);
}

#[test]
fn recommendation_stream_catalog_requires_exact_artist_and_real_signal() {
    let mut track: Track = serde_json::from_value(serde_json::json!({
        "title":"Love", "author":"Artist", "source":"audius", "duration":180,
        "stream_url":"https://api.audius.co/v1/tracks/D7KyD/stream?app_name=INTERPLAY",
        "signals":{"verified":false,"catalog":false,"plays":5000,"likes":100}
    })).unwrap();
    assert!(matching_stream_catalog(&track, "Artist", Some("Love")));
    assert!(!matching_stream_catalog(&track, "Art", None));
    assert!(!matching_stream_catalog(&track, "Artist", Some("Other")));
    track.signals.as_mut().unwrap().likes = Some(2);
    assert!(!matching_stream_catalog(&track, "Artist", None));
    track.signals.as_mut().unwrap().verified = true;
    assert!(matching_stream_catalog(&track, "Artist", None));
    track.provider = Some("hitmotop".into());
    assert!(!matching_stream_catalog(&track, "Artist", None));
}

#[test]
fn recommendation_audio_blocks_aggregators_and_unknown_urls() {
    let sc = "sc_api:https://api-v2.soundcloud.com/media/soundcloud:tracks:123/hash/stream/progressive";
    let audius = "https://api.audius.co/v1/tracks/D7KyD/stream?app_name=INTERPLAY";
    assert!(allowed_recommendation_audio("soundcloud", None, sc));
    assert!(allowed_recommendation_audio("audius", Some("audius"), audius));
    for source in ["open", "hitmotop", "muzofond", "mp3party", "spotify", "yandex", "itunes"] {
        assert!(!allowed_recommendation_audio(source, None, sc));
        assert!(!allowed_recommendation_audio(source, None, audius));
        assert!(!allowed_recommendation_audio("audius", Some(source), audius));
    }
    assert!(!allowed_recommendation_audio("soundcloud", None, "https://evil.example/song.mp3"));
    assert!(!allowed_recommendation_audio("soundcloud", None, "sc_api:https://api-v2.soundcloud.com.evil.example/media/soundcloud:tracks:123/hash/stream/hls"));
    assert!(!allowed_recommendation_audio("audius", None, "https://api.audius.co/v1/tracks/D7KyD/stream?app_name=INTERPLAY&redirect=evil"));
    assert!(!allowed_recommendation_audio("audius", None, sc));
    assert!(!allowed_recommendation_media_url("soundcloud", "https://rus.hitmotop.com/song.mp3"));
    assert!(!allowed_recommendation_media_url("soundcloud", "https://cdn.sndcdn.com.evil.example/song.mp3"));
    assert!(allowed_recommendation_media_url("soundcloud", "https://cf-media.sndcdn.com/song.mp3"));
}

#[test]
fn recommendation_resolver_rejects_unrelated_or_unverified_versions() {
    let meta: Track = serde_json::from_value(serde_json::json!({
        "title":"Love", "author":"Artist", "source":"itunes", "duration":180
    })).unwrap();
    let mut audio: Track = serde_json::from_value(serde_json::json!({
        "title":"Artist - Love (Official Audio)", "author":"Artist", "source":"soundcloud",
        "duration":185, "stream_url":"sc_api:https://api-v2.soundcloud.com/media/soundcloud:tracks:123/hash/stream/progressive"
    })).unwrap();
    assert!(matching_recommendation_recording(&meta, &audio));
    audio.duration = 186;
    assert!(!matching_recommendation_recording(&meta, &audio));
    audio.duration = 0;
    assert!(!matching_recommendation_recording(&meta, &audio));
    audio.duration = 180;
    audio.title = "Love (sped up)".into();
    assert!(!matching_recommendation_recording(&meta, &audio));
    audio.title = "Love".into();
    audio.author = "Artist Other".into();
    assert!(!matching_recommendation_recording(&meta, &audio));
    audio.author = "Artist".into();
    audio.stream_url.clear();
    assert!(!matching_recommendation_recording(&meta, &audio));
}

#[tokio::test]
#[ignore = "Requires public catalogue and audio availability"]
async fn strict_recommendation_live_smoke() {
    let mut verified_count = 0;
    for title in ["wata wata", "de_survivor"] {
        let start = Instant::now();
        let rows = recommend_catalog("ONDA ANDAR".into(), Some(title.into())).await;
        eprintln!("{title}: {} exact metadata matches in {} ms", rows.len(), start.elapsed().as_millis());
        assert!(rows.iter().all(|row| row.track.stream_url.is_empty() && !row.verified_wave));
        if let Some(row) = rows.first() {
            let start = Instant::now();
            let verified = resolve_recommendation(row.clone()).await;
            eprintln!("{title}: permitted audio {:?} in {} ms", verified.as_ref().map(|t| t.track.source.as_str()), start.elapsed().as_millis());
            if let Some(track) = verified {
                assert!(track.verified_wave && allowed_recommendation_audio(&track.track.source, track.track.provider.as_deref(), &track.track.stream_url));
                verified_count += 1;
            }
        }
    }
    assert!(verified_count > 0, "No permitted exact audio available in public streaming catalogs");
}
#[tokio::test]
#[ignore = "Requires public catalogues and live audio"]
async fn playlist_and_artist_wave_live() {
    let mut playable = 0;
    for (artist, title) in [("Кино", "Группа крови"), ("Би-2", "Полковнику никто не пишет")] {
        let url = resolve_audio_inner("", &format!("{artist} {title}"), false, &[], 0, Some((artist,title))).await;
        eprintln!("{artist}: playlist audio={}", url.is_some());
        playable += usize::from(url.is_some());
    }
    assert!(playable > 0);
    let rows = recommend_catalog("ONDA ANDAR".into(), None).await;
    for row in rows.into_iter().take(4) {
        if let Some(t) = resolve_recommendation(row).await {
            assert!(t.verified_wave);
            return;
        }
    }
    panic!("No verified artist audio in first wave batch");
}

#[tokio::test]
#[ignore = "Requires public catalogue diagnostics"]
async fn recommendation_public_diagnostics() {
    for (artist, title) in [("Кино", "Группа крови"), ("The Weeknd", "Blinding Lights")] {
        let start = Instant::now();
        let metadata = recommend_catalog(artist.to_owned(), Some(title.to_owned())).await;
        eprintln!("{} / {} metadata: {} rows in {} ms",artist,title,metadata.len(),start.elapsed().as_millis());
        let Some(row) = metadata.first() else {continue};
        eprintln!("  catalog [{}] {} / {} duration {}",row.catalog_source,row.track.author,row.track.title,row.track.duration);
        let mut jobs = catalog_requests(&format!("{} {}",row.track.author,row.track.title),true,false,false);
        let until = tokio::time::Instant::now()+Duration::from_secs(8);
        while let Ok(Some(batch)) = tokio::time::timeout_at(until,jobs.join_next()).await {
            if let Ok(Some(batch)) = batch {
                for candidate in batch.iter().take(6) {
                    eprintln!("  [{}] {} / {} {} s exact={}",candidate.source,candidate.author,candidate.title,candidate.duration,matching_recommendation_recording(&row.track,candidate));
                }
            }
        }
        let start=Instant::now();
        let result=resolve_recommendation(row.clone()).await;
        eprintln!("  playable={} in {} ms",result.is_some(),start.elapsed().as_millis());
    }
}
static LIVE_SEARCH: Lazy<tokio::sync::watch::Sender<()>> =
    Lazy::new(|| tokio::sync::watch::channel(()).0);

#[tauri::command]
async fn search_tracks(
    query: String,
    wave: bool,
    recommendations: Option<bool>,
    provider: Option<String>,
    progress: tauri::ipc::Channel<Vec<Track>>,
) -> Result<Vec<Track>, String> {
    let q = query.trim();
    if q.is_empty() { return Ok(vec![]); }
    let mut changed = LIVE_SEARCH.subscribe();
    if !wave {
        LIVE_SEARCH.send_replace(());
        let _ = changed.borrow_and_update();
    }

    let recommend = wave && recommendations.unwrap_or(false);
    let provider = if wave { None } else { provider.as_deref().filter(|p| *p != "all") };
    if provider.is_some_and(|id| !SEARCH_SOURCES.iter().any(|&(known, _)| known == id)) {
        return Err("Неизвестный источник поиска".into());
    }
    if provider == Some("spotify") && !spotify_catalog_enabled() {
        return Err("Для каталога Spotify требуется авторизованная конфигурация".into());
    }
    let mut tasks = catalog_requests_for(q, true, wave, recommend, provider, !wave);
    let mut catalog = HashMap::<(String,String), Vec<u32>>::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
    let mut tracks = Vec::new();
    let mut seen = HashMap::new();
    // push_unique only appends rows or enriches metadata. Title/author scores stay stable.
    let mut scores = Vec::new();
    let mut order = Vec::new();
    let mut catalog_responded = false;
    while !tasks.is_empty() {
        let batch = tokio::select! {
            _ = changed.changed(), if !wave => return Ok(vec![]),
            _ = tokio::time::sleep_until(deadline) => break,
            Some(result) = tasks.join_next() => result,
        };
        let Ok(Some(batch)) = batch else { continue };
        catalog_responded = true;
        if batch.is_empty() { continue; }
        for track in batch {
            if !recommend {
                push_unique(&mut tracks, &mut seen, track);
            } else if track.source == "itunes" {
                catalog.entry((norm(&track.author), norm(&track.title))).or_default().push(track.duration);
            } else {
                // Keep provider counters attached to their own stream until JS ranks duplicates.
                tracks.push(track);
            }
        }
        if recommend && !catalog.is_empty() {
            for t in &mut tracks {
                let key = (norm(&t.author), norm(&t.title));
                if catalog.get(&key).is_some_and(|times| times.iter().any(|d| d.abs_diff(t.duration) <= 5)) {
                    t.signals.get_or_insert(TrackSignals {
                        plays: None, likes: None, verified: false, catalog: false,
                    }).catalog = true;
                }
            }
        }
        for track in &tracks[scores.len()..] {
            scores.push(relevance_score(q, &track.title, &track.author));
        }
        order.clear();
        order.extend(0..tracks.len());
        order.sort_by_key(|&i| {
            std::cmp::Reverse(scores[i] + if tracks[i].stream_url.is_empty() { 0 } else { 15 })
        });
        if !wave { order.truncate(40); }
        if !tasks.is_empty() {
            let batch = order.iter().map(|&i| tracks[i].clone()).collect();
            if progress.send(batch).is_err() { break; }
        }
    }
    if order.is_empty() {
        if provider.is_some() && !catalog_responded { return Err("SOURCE_UNAVAILABLE".into()); }
        if catalog_responded { return Ok(vec![]); }
        return Err("Каталоги не вернули треков. Уточните запрос или проверьте подключение.".into());
    }
    Ok(order.into_iter().map(|i| tracks[i].clone()).collect())
}

/* ───────────────────── Резолв потока ───────────────────── */

async fn probe_audio_target(url: &str, require_audio_signature: bool) -> Option<reqwest::Url> {
    if !url.starts_with("http") {
        return None;
    }
    let Ok(mut resp) = HTTP
        .get(url)
        .header("Range", "bytes=0-1023")
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return None;
    };
    if !resp.status().is_success() && resp.status().as_u16() != 206 {
        return None;
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    let media = ct.starts_with("audio/")
        || ct.starts_with("application/octet-stream")
        || ct.starts_with("application/mp4")
        || ct.starts_with("video/mp4")
        || ct.starts_with("application/vnd.apple.mpegurl")
        || ct.starts_with("application/x-mpegurl");
    if !media { return None; }
    let target = resp.url().clone();
    let Ok(Some(bytes)) = resp.chunk().await else { return None };
    let valid = if url.starts_with("https://rus.hitmotop.com/") {
        bytes.starts_with(b"ID3") || matches!(&bytes[..], [0xff, b, ..] if b & 0xe0 == 0xe0)
    } else { !bytes.is_empty() && !bytes.starts_with(b"<") };
    (valid && (!require_audio_signature || audio_sample_signature(&bytes))).then_some(target)
}

fn audio_sample_signature(bytes: &[u8]) -> bool {
    bytes.starts_with(b"ID3") || bytes.starts_with(b"fLaC") || bytes.starts_with(b"OggS") ||
        matches!(bytes, [0xff, b, ..] if b & 0xe0 == 0xe0) ||
        (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE")) ||
        bytes.get(4..8) == Some(b"ftyp")
}

async fn probe_audio(url: &str) -> bool {
    probe_audio_target(url, false).await.is_some()
}

// Audius's public stream endpoint can redirect to a signed R2 object. Only
// a verified response from the official exact input can warm this short-lived
// manual playback path. Never accept arbitrary CDN URLs from IPC or Wave.
fn audius_signed_expiry(date: &str, expires: u64, now: u64) -> bool {
    if date.len() != 16 || !date.is_ascii() || &date[8..9] != "T" || &date[15..16] != "Z" || expires > 604800 {
        return false;
    }
    let parsed = || -> Option<(u32, u32, u32, u32, u32, u32)> {
        Some((date[..4].parse().ok()?, date[4..6].parse().ok()?, date[6..8].parse().ok()?,
            date[9..11].parse().ok()?, date[11..13].parse().ok()?, date[13..15].parse().ok()?))
    };
    let Some((year, month, day, hour, minute, second)) = parsed() else { return false; };
    let leap = |y: u32| y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    if !(1970..=2100).contains(&year) || !(1..=12).contains(&month) || hour > 23 || minute > 59 || second > 59 {
        return false;
    }
    let month_days = [31u32, if leap(year) { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if day == 0 || day > month_days[(month - 1) as usize] { return false; }
    let years: u64 = (1970..year).map(|y| if leap(y) { 366u64 } else { 365 }).sum();
    let days = years + u64::from(month_days[..(month - 1) as usize].iter().sum::<u32>() + day - 1);
    let issued = days * 86400 + u64::from(hour * 3600 + minute * 60 + second);
    // Keep at least 90 seconds of remaining life for the 60-second volatile
    // warm cache. Tolerate only small clock skew.
    issued <= now.saturating_add(60) && issued.saturating_add(expires) >= now.saturating_add(90)
}

fn warmed_audius_target(original: &str, target: Option<&reqwest::Url>, now: u64) -> String {
    if !allowed_recommendation_audio("audius", None, original) { return original.to_owned(); }
    let Some(target) = target else { return original.to_owned(); };
    let Some(host) = target.host_str() else { return original.to_owned(); };
    let host: Vec<_> = host.split('.').collect();
    let valid_host = matches!(host.as_slice(), ["validator", account, "r2", "cloudflarestorage", "com"]
        if account.len() == 32 && account.bytes().all(|b| b.is_ascii_hexdigit()));
    if !valid_host || target.scheme() != "https" || target.port().is_some() ||
        !target.username().is_empty() || target.password().is_some() || target.fragment().is_some() ||
        target.path() == "/" { return original.to_owned(); }
    let mut algorithm = false;
    let mut signature = false;
    let mut date = None;
    let mut expires = None;
    for (key, value) in target.query_pairs() {
        match key.as_ref() {
            "X-Amz-Algorithm" => algorithm = value == "AWS4-HMAC-SHA256",
            "X-Amz-Signature" => signature = value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit()),
            "X-Amz-Date" => date = Some(value.into_owned()),
            "X-Amz-Expires" => expires = value.parse::<u64>().ok(),
            _ => {}
        }
    }
    if algorithm && signature && date.as_deref().zip(expires).is_some_and(|(date, expires)| audius_signed_expiry(date, expires, now)) {
        target.as_str().to_owned()
    } else {
        original.to_owned()
    }
}

#[test]
fn audius_warm_redirect_requires_exact_origin_host_signature_and_freshness() {
    let source = "https://api.audius.co/v1/tracks/Test123/stream?app_name=INTERPLAY";
    let host = "validator.0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com";
    let now = 1_700_000_000;
    let query = format!("X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20231114T221320Z&X-Amz-Expires=600&X-Amz-Signature={}", "a".repeat(64));
    let url = reqwest::Url::parse(&format!("https://{host}/a/track?{query}")).unwrap();
    assert_eq!(warmed_audius_target(source, Some(&url), now), url.as_str());
    assert_eq!(warmed_audius_target(source, None, now), source);
    assert!(audio_sample_signature(b"ID3"));
    assert!(audio_sample_signature(b"1234ftyp"));
    assert!(!audio_sample_signature(b"<html>not audio"));
    assert!(!audio_sample_signature(b"arbitrary binary"));
    assert_eq!(warmed_audius_target(source, Some(&url), now + 530), source);
    let bad_origin = "https://api.audius.co/v1/tracks/Test123/stream?app_name=INTERPLAY&redirect=other";
    assert_eq!(warmed_audius_target(bad_origin, Some(&url), now), bad_origin);
    for bad in [format!("https://{host}.evil.example/a/track?{query}"),
        format!("http://{host}/a/track?{query}"), format!("https://x:secret@{host}/a/track?{query}"),
        format!("https://other.r2.cloudflarestorage.com/a/track?{query}"),
        format!("https://{host}/a/track?{}", query.replace("600", "10"))] {
        assert_eq!(warmed_audius_target(source, Some(&reqwest::Url::parse(&bad).unwrap()), now), source);
    }
}

fn excluded(url: &str, failed: &[String]) -> bool {
    failed.iter().any(|old| old == url || (url.contains(".sndcdn.com/")
        && old.split('?').next() == url.split('?').next()))
}

fn playback_title(title: &str, artist: &str) -> String {
    // Official presentation suffixes are not alternate recordings. Remove
    // only a terminal suffix: never truncate a real remix/live qualifier.
    let mut title = title.trim();
    let lower = title.to_ascii_lowercase();
    for suffix in [" (official audio)", " (official video)", " (official music video)",
        " (lyric video)", " [official audio]", " [official video]", " (audio)"] {
        if lower.ends_with(suffix) {
            title = title[..title.len() - suffix.len()].trim_end();
            break;
        }
    }
    if let Some((prefix, rest)) = explicit_artist_title(title) {
        if norm(prefix) == norm(artist) { return norm(rest); }
    }
    norm(title)
}

fn explicit_artist_title(title: &str) -> Option<(&str, &str)> {
    [" - ", " – ", " — "].into_iter().filter_map(|separator| {
        let (prefix, rest) = title.split_once(separator)?;
        Some((prefix.len(), prefix, rest))
    }).min_by_key(|(index, _, _)| *index).map(|(_, prefix, title)| (prefix, title))
}

fn matching_recording(query: &str, duration: u32, t: &Track) -> bool {
    if duration > 0 && t.duration > 0 && duration.abs_diff(t.duration) > 5 {
        return false;
    }
    if query.is_empty() { return false; }
    let author = norm(&t.author);
    if author.is_empty() { return false; }
    let title = playback_title(&t.title, &t.author);
    !title.is_empty() && (query == format!("{author} {title}") ||
        query == norm(&format!("{} {}", t.author, t.title)))
}

// 2 = artist attribution and title both match directly; 1 = a manual
// SoundCloud upload declares the exact performer/title and recording length.
// This latter case is not official artist-account proof and is NEVER eligible
// for strict recommendations. A real media probe is still required below.
// These two spellings are the same artist, independently confirmed by the
// metadata catalogs and the exact 292-second recording. Do not transliterate
// arbitrary artists or relax the title/duration rules.
fn manual_artist_matches(expected: &str, actual: &str, duration: u32) -> bool {
    let a = norm(expected);
    let b = norm(actual);
    a == b || (duration > 0 && matches!((a.as_str(), b.as_str()), ("bi 2", "би 2") | ("би 2", "bi 2")))
}

fn manual_localized_query(artist: &str, title: &str) -> Option<String> {
    if norm(artist) == "bi 2" && title.chars().any(|c| ('а'..='я').contains(&c.to_lowercase().next().unwrap_or(c)) || c == 'ё') {
        return Some(format!("Би-2 {title}"));
    }
    None
}

#[test]
fn manual_playback_known_artist_alias_still_requires_exact_recording() {
    let mut track: Track = serde_json::from_value(serde_json::json!({
        "title":"Полковнику никто не пишет", "author":"Би-2", "duration":292, "source":"open"
    })).unwrap();
    let expected = Some(("Bi-2", "Полковнику никто не пишет"));
    assert_eq!(matching_expected_rank("", 292, expected, &track), 2);
    assert_eq!(matching_expected_rank("", 0, expected, &track), 0);
    track.duration=330;
    assert_eq!(matching_expected_rank("", 292, expected, &track), 0);
    track.duration=292;
    track.title.push_str(" (Live)");
    assert_eq!(matching_expected_rank("", 292, expected, &track), 0);
    track.title="Полковнику никто не пишет".into();
    track.author="Би-3".into();
    assert_eq!(matching_expected_rank("", 292, expected, &track), 0);
    assert_eq!(manual_localized_query("Bi-2", "Полковнику никто не пишет").as_deref(), Some("Би-2 Полковнику никто не пишет"));
    assert!(manual_localized_query("Other", "Судно").is_none());
}

// Playlist providers sometimes move the guest credit from the artist list
// to the end of the title. Keep all names in order and retain version labels.
fn recording_credits(artist: &str, title: &str) -> (String, String) {
    let mut names = norm(artist).replace(" feat ", " ").replace(" ft ", " ");
    let title = playback_title(title, artist);
    for marker in [" feat ", " ft "] {
        if let Some((song, guest)) = title.split_once(marker) {
            names.push(' ');
            names.push_str(guest);
            return (names, song.to_owned());
        }
    }
    (names, title)
}

#[test]
fn imported_recording_preserves_guest_and_version() {
    let mut t: Track = serde_json::from_value(serde_json::json!({
        "author":"Artist", "title":"Song (feat. Guest)", "duration":183
    })).unwrap();
    let rank = |t: &Track| matching_expected_rank("", 182, Some(("Artist, Guest", "Song")), t);
    assert_eq!(rank(&t), 2);
    for title in ["Song", "Song (feat. Other)", "Song (feat. Guest) Remix", "Song (Live) ft. Guest"] {
        t.title = title.into();
        assert_eq!(rank(&t), 0);
    }
    t.title = "Song ft. Guest".into();
    t.duration = 210;
    assert_eq!(rank(&t), 0);
}

fn matching_expected_rank(query: &str, duration: u32, expected: Option<(&str, &str)>, t: &Track) -> u8 {
    let Some((artist, title)) = expected else { return 2 * u8::from(matching_recording(query, duration, t)) };
    if artist.trim().is_empty() || title.trim().is_empty() { return 2 * u8::from(matching_recording(query, duration, t)); }
    if duration > 0 && (t.duration == 0 || duration.abs_diff(t.duration) > 5) { return 0; }
    let artist_key = norm(artist);
    let title_key = playback_title(title, artist);
    if artist_key.is_empty() || title_key.is_empty() { return 0; }
    if manual_artist_matches(artist, &t.author, duration) && playback_title(&t.title, &t.author) == title_key { return 2; }
    if duration > 0 && recording_credits(artist, title) == recording_credits(&t.author, &t.title) { return 2; }
    if duration == 0 || t.duration == 0 || duration.abs_diff(t.duration) > 1 ||
        t.source != "soundcloud" || !allowed_recommendation_audio("soundcloud", t.provider.as_deref(), &t.stream_url) {
        return 0;
    }
    let Some((credit, declared_title)) = explicit_artist_title(t.title.trim()) else { return 0; };
    // Match the complete credited title, not a word subset: a mashup, cover,
    // remix or added artist cannot pass even if the duration is identical.
    u8::from(manual_artist_matches(artist, credit, duration) && norm(declared_title) == title_key)
}

#[cfg(test)]
fn matching_expected_recording(query: &str, duration: u32, expected: Option<(&str, &str)>, t: &Track) -> bool {
    matching_expected_rank(query, duration, expected, t) > 0
}

#[test]
fn manual_soundcloud_credit_requires_exact_title_and_known_close_duration() {
    let mut track: Track = serde_json::from_value(serde_json::json!({
        "title":"ЛСП — Монетка", "author":"Uploader", "duration":200, "source":"soundcloud",
        "stream_url":"sc_api:https://api-v2.soundcloud.com/media/soundcloud:tracks:123/hash_XYZ/stream/hls?client_id=abc"
    })).unwrap();
    let expected = Some(("ЛСП", "Монетка"));
    let rank = |t: &Track, duration| matching_expected_rank("лсп монетка", duration, expected, t);
    assert_eq!(rank(&track, 200), 1);
    track.title="ЛСП - Монетка".into();
    assert_eq!(rank(&track, 200), 1);
    track.duration=201;
    assert_eq!(rank(&track, 200), 1);
    track.duration=202;
    assert_eq!(rank(&track, 200), 0);
    track.duration=0;
    assert_eq!(rank(&track, 200), 0);
    track.duration=200;
    assert_eq!(rank(&track, 0), 0);
    for title in ["ЛСП - Монетка (Remix)", "ЛСП - Монетка Х Ты Так Красива", "ЛСП - Монетка (cover)",
        "ЛСП - Монетка (speed up)", "ЛСП feat. Другой - Монетка", "Другой - Монетка", "Монетка"] {
        track.title=title.into();
        assert_eq!(rank(&track, 200), 0, "{title}");
    }
    track.title="ЛСП - Монетка".into();
    track.source="audius".into();
    assert_eq!(rank(&track, 200), 0);
    track.source="soundcloud".into();
    track.author="ЛСП".into();
    assert_eq!(rank(&track, 200), 2);
    // Strict radio continues to reject uploads from unrelated accounts.
    track.author="Uploader".into();
    let mut original=track.clone();
    original.author="ЛСП".into();
    original.title="Монетка".into();
    assert!(!matching_recommendation_recording(&original, &track));
}

async fn resolve_sc_api(raw: &str) -> Option<String> {
    let url = raw.strip_prefix("sc_api:")?;
    let resp = HTTP.get(url).timeout(Duration::from_secs(4)).send().await.ok()?.error_for_status().ok()?;
    let json: Value = resp.json().await.ok()?;
    json["url"].as_str().filter(|s| s.starts_with("https://")).map(str::to_owned)
}

// Only record measured probe outcomes, scoped to the current network epoch.
static RESOLVER_LATENCY: Lazy<Mutex<HashMap<String, (u64, Instant)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

fn resolver_host(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw.strip_prefix("sc_api:").unwrap_or(raw)).ok()?;
    Some(url.host_str()?.to_owned())
}

fn resolver_rank_value(measured: Option<u64>) -> u64 {
    // Unknown routes get a neutral exploration score; actual fast observations
    // outrank unknown ones, while failed/slow observations sort later.
    measured.unwrap_or(2000)
}

fn latency_rank(raw: &str) -> u64 {
    let Some(host) = resolver_host(raw) else { return resolver_rank_value(None) };
    let Some(map) = RESOLVER_LATENCY.lock().ok() else { return resolver_rank_value(None) };
    let measured = map.get(&host).filter(|(_, stamp)| stamp.elapsed() < Duration::from_secs(60)).map(|(ms, _)| *ms);
    resolver_rank_value(measured)
}

#[test]
fn resolver_prefers_measured_fast_sources_and_exact_duration() {
    assert!(resolver_rank_value(Some(240)) < resolver_rank_value(None));
    assert!(resolver_rank_value(None) < resolver_rank_value(Some(12000)));
    let mut track: Track = serde_json::from_value(serde_json::json!({"title":"Song","author":"Artist","duration":180})).unwrap();
    assert!(matching_recording("artist song", 185, &track));
    assert!(!matching_recording("artist song", 186, &track));
    track.duration=0;
    assert!(matching_recording("artist song", 180, &track));
    assert!(!matching_recording("artist unrelated", 180, &track));
    track.duration = 180;
    track.title = "Artist - Song (Official Audio)".into();
    assert!(matching_expected_recording("artist song", 180, Some(("Artist", "Song")), &track));
    assert!(matching_recording("artist song", 180, &track));
    track.duration=0;
    assert!(!matching_expected_recording("artist song", 180, Some(("Artist", "Song")), &track));
    track.duration=180;
    for wrong in ["Song (Remix)", "Song (Live)", "Song sped up", "Song (Official Audio) (Remix)", "Song (Cover)"] {
        track.title = wrong.into();
        assert!(!matching_expected_recording("artist song", 180, Some(("Artist", "Song")), &track), "{wrong}");
        assert!(!matching_recording("artist song", 180, &track), "{wrong}");
    }
    track.title = "Song".into();
    track.author = "Artist Remix Channel".into();
    assert!(!matching_expected_recording("artist song", 180, Some(("Artist", "Song")), &track));
    assert!(!matching_recording("artist song", 180, &track));
    track.author = "Artist".into();
    track.title = "Song (Remix)".into();
    assert!(matching_expected_recording("artist song remix", 180, Some(("Artist", "Song (Remix)")), &track));
}

fn record_latency(raw: &str, elapsed: Duration, ok: bool, epoch: usize) {
    if NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed) != epoch { return; }
    let Some(host) = resolver_host(raw) else { return };
    let Ok(mut map) = RESOLVER_LATENCY.lock() else { return };
    // Failures temporarily sort behind successful probes, never disable a provider.
    let ms = elapsed.as_millis().min(12000) as u64 + if ok { 0 } else { 12000 };
    let rank = map.get(&host).filter(|(_, stamp)| stamp.elapsed() < Duration::from_secs(60))
        .map_or(ms, |(old, _)| (old + 2 * ms) / 3);
    if map.len() >= 32 && !map.contains_key(&host) { map.clear(); }
    map.insert(host, (rank, Instant::now()));
}

async fn resolve_audio_inner(
    stream_url: &str,
    fallback_query: &str,
    skip_direct: bool,
    failed: &[String],
    duration: u32,
    expected: Option<(&str, &str)>,
) -> Option<String> {
    let end = tokio::time::Instant::now() + Duration::from_secs(6);
    // Keep the normal direct timeout when the caller can hedge independently.
    // If this invocation also needs a fallback, reserve time for that search.
    let direct_budget = if fallback_query.trim().is_empty() { Duration::from_secs(4) } else { Duration::from_millis(2200) };
    if !skip_direct && stream_url.starts_with("sc_api:") {
        if let Ok(Some(real)) = tokio::time::timeout(direct_budget, resolve_sc_api(stream_url)).await {
            if !excluded(&real, failed) {
                return Some(real);
            }
        }
    }

    if !skip_direct
        && stream_url.starts_with("http")
        && !stream_url.contains("apple.com")
        && !stream_url.contains("p.scdn.co")
        && !stream_url.contains("preview")
    {
        let verify = reqwest::Url::parse(stream_url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h == "hitmotop.com" || h.ends_with(".hitmotop.com")))
            .unwrap_or(false);
        if !excluded(stream_url, failed) && (!verify || tokio::time::timeout(direct_budget, probe_audio(stream_url)).await.unwrap_or(false)) {
            return Some(stream_url.to_string());
        }
        // If a former download redirects to a webpage, try another catalog.
    }

    let q = fallback_query.trim();
    if q.is_empty() {
        return None;
    }

    let localized = expected.and_then(|(artist, title)| manual_localized_query(artist, title));
    let q = localized.as_deref().unwrap_or(q);
    let mut catalogs = catalog_requests(q, false, false, false);
    // Pasted lists have no duration. A matching catalogue entry can supply
    // that missing check for a credited upload, never override a known length.
    let catalog_duration = if duration == 0 && stream_url.is_empty() && expected.is_some() {
        tokio::time::timeout(Duration::from_millis(1000), search_yandex_meta(q, 8)).await
            .ok().flatten().unwrap_or_default().into_iter()
            .find(|t| t.duration > 0 && matching_expected_rank("", 0, expected, t) == 2)
            .map_or(0, |t| t.duration)
    } else { 0 };
    let mut probes = tokio::task::JoinSet::<Option<(u8, String)>>::new();
    let mut checked = std::collections::HashSet::new();
    let mut deadline = end;
    let mut credited_upload = None;
    let normalized = norm(q);
    let epoch = NETWORK_EPOCH.load(std::sync::atomic::Ordering::Relaxed);
    while !catalogs.is_empty() || !probes.is_empty() {
        tokio::select! {
            _ = tokio::time::sleep_until(deadline) => break,
            Some(batch) = catalogs.join_next(), if !catalogs.is_empty() => {
                let Ok(Some(mut batch)) = batch else { continue };
                let rank_for = |t: &Track| {
                    let rank = matching_expected_rank(&normalized, duration, expected, t);
                    if rank == 0 && catalog_duration > 0 {
                        matching_expected_rank(&normalized, catalog_duration, expected, t)
                    } else { rank }
                };
                batch.retain(|t| !t.stream_url.is_empty() && rank_for(t) > 0);
                batch.sort_by_cached_key(|t| (std::cmp::Reverse(rank_for(t)),
                    std::cmp::Reverse(relevance_score(q, &t.title, &t.author)), latency_rank(&t.stream_url)));
                for t in batch.into_iter().filter(|t| {
                    (t.stream_url.starts_with("sc_api:") || (t.stream_url != stream_url && !excluded(&t.stream_url, failed)))
                        && checked.insert(t.stream_url.clone())
                }).take(3) {
                    let rank = rank_for(&t);
                    let excluded_streams = failed.to_vec();
                    probes.spawn(async move {
                        static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(12);
                        let mut formats = tokio::task::JoinSet::new();
                        for (i, source) in std::iter::once(t.stream_url).chain(t.alternatives).take(4).enumerate() {
                            if excluded(&source, &excluded_streams) { continue; }
                            let failed = excluded_streams.clone();
                            formats.spawn(async move {
                                // Only alternative encodings of this already-matched track
                                // may hedge. Give the preferred quality a head start.
                                if i > 0 { tokio::time::sleep(Duration::from_millis(450 * i as u64)).await; }
                                let _slot = SLOTS.acquire().await.ok()?;
                                let started = Instant::now();
                                let url = if source.starts_with("sc_api:") {
                                    let Some(url) = resolve_sc_api(&source).await else {
                                        record_latency(&source, started.elapsed(), false, epoch);
                                        return None;
                                    };
                                    url
                                } else { source.clone() };
                                if excluded(&url, &failed) { return None; }
                                let valid = probe_audio(&url).await;
                                record_latency(&source, started.elapsed(), valid, epoch);
                                valid.then_some(url)
                            });
                        }
                        while let Some(outcome) = formats.join_next().await {
                            if let Ok(Some(url)) = outcome { return Some((rank, url)); }
                        }
                        None
                    });
                }
            }
            Some(result) = probes.join_next(), if !probes.is_empty() => {
                let Ok(Some((rank, url))) = result else { continue };
                if excluded(&url, failed) { continue; }
                if rank == 2 { return Some(url); }
                if credited_upload.is_none() {
                    credited_upload = Some(url);
                    // Give any already-running exact author-attributed result a
                    // short head start over an individually credited upload.
                    deadline = deadline.min(tokio::time::Instant::now() + Duration::from_millis(450));
                }
            }
        }
    }
    credited_upload
}

// A WebView can report offline while native HTTPS still works (e.g. a VPN).
// Only called on demand, never for a local file or by a polling timer.
#[tauri::command]
async fn music_reachable() -> bool {
    let mut checks = tokio::task::JoinSet::new();
    for url in ["https://soundcloud.com/", "https://api.audius.co/", "https://rus.hitmotop.com/"] {
        checks.spawn(async move {
            HTTP.head(url).timeout(Duration::from_millis(1700)).send().await
                .is_ok_and(|r| r.status().is_success() || matches!(r.status().as_u16(), 404 | 405))
        });
    }
    while let Some(check) = checks.join_next().await {
        if matches!(check, Ok(true)) { return true; }
    }
    false
}

#[tauri::command]
fn clear_stream_cache() {
    NETWORK_EPOCH.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    if let Ok(mut cache) = AUDIO_CACHE.lock() {
        cache.clear();
    }
    if let Ok(mut latencies) = RESOLVER_LATENCY.lock() { latencies.clear(); }
    if let Ok(mut cooldown) = CATALOG_COOLDOWN.lock() { cooldown.clear(); }
}

#[tauri::command]
async fn resolve_audio_url(
    stream_url: String,
    fallback_query: String,
    force: Option<bool>,
    refresh: Option<bool>,
    excluded_urls: Option<Vec<String>>,
    duration: Option<u32>,
    expected_artist: Option<String>,
    expected_title: Option<String>,
    warm_audius: Option<bool>,
) -> Result<String, String> {
    let bypass = force.unwrap_or(false);
    let failed = excluded_urls.unwrap_or_default();
    let duration = duration.unwrap_or_default();
    let expected = expected_artist.as_deref().zip(expected_title.as_deref());
    let mut cache_key = audio_cache_key(&stream_url, &fallback_query, duration);
    if !fallback_query.trim().is_empty() {
        if let Some((artist, title)) = expected {
            cache_key.push_str(&format!("|{}|{}", norm(artist), playback_title(title, artist)));
        }
    }
    let official_audius = allowed_recommendation_audio("audius", None, &stream_url);
    let warm_audius = warm_audius.unwrap_or(false) && official_audius && !bypass && fallback_query.trim().is_empty();
    // Combined with the frontend's 45s cache, the native warm result is usable for at most 60s.
    let ttl = if official_audius { Duration::from_secs(15) } else { AUDIO_TTL };
    if !bypass && !refresh.unwrap_or(false) {
        if let Some(cached) = cache_get(&AUDIO_CACHE, &cache_key, ttl) {
            if !excluded(&cached, &failed) && (!warm_audius || cached != stream_url) { return Ok(cached); }
        }
    }

    if warm_audius && !excluded(&stream_url, &failed) {
        let target = tokio::time::timeout(Duration::from_secs(4), probe_audio_target(&stream_url, true)).await.ok().flatten();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
        let warmed = warmed_audius_target(&stream_url, target.as_ref(), now);
        let warmed = if excluded(&warmed, &failed) { stream_url.clone() } else { warmed };
        if warmed != stream_url { cache_put(&AUDIO_CACHE, cache_key, warmed.clone(), 160); }
        return Ok(warmed);
    }

    let resolved = resolve_audio_inner(stream_url.trim(), &fallback_query, bypass, &failed, duration, expected)
        .await
        .ok_or_else(|| "Аудиопоток для трека не найден".to_string())?;

    if !bypass || stream_url.is_empty() { cache_put(&AUDIO_CACHE, cache_key, resolved.clone(), 160); }
    Ok(resolved)
}

/* ───────────────────── Текст песни (LRCLIB) ───────────────────── */

mod lyrics;

#[tauri::command]
async fn get_lyrics(
    artist: String,
    title: String,
    duration_sec: Option<u32>,
) -> Result<LyricsResult, String> {
    let key = format!("{}|{}|{}", norm(&artist), norm(&title), duration_sec.unwrap_or_default());
    if let Some(cached) = cache_get(&LYRICS_CACHE, &key, LYRICS_TTL) {
        return Ok(cached);
    }

    let res = lyrics::find(&artist, &title, duration_sec).await;
    if res.synced_lyrics.is_some() || res.plain_lyrics.is_some() {
        cache_put(&LYRICS_CACHE, key, res.clone(), 120);
    }
    Ok(res)
}

/* ───────────────────── Импорт плейлиста / альбома ───────────────────── */

mod playlists;
mod vk;
mod ios_now_playing;

#[tauri::command]
async fn import_album(url: String) -> Result<ImportResult, String> {
    tokio::time::timeout(Duration::from_secs(60), playlists::import(url))
        .await.map_err(|_| "Сервис долго не отвечает. Повторите импорт позже.".to_string())?
}

/* ───────────────────── QR и информация о приложении ───────────────────── */

#[tauri::command]
fn make_qr_svg(data: String) -> Result<String, String> {
    let code = QrCode::new(data.as_bytes()).map_err(|e| e.to_string())?;
    let image = code
        .render::<svg::Color>()
        .min_dimensions(220, 220)
        .quiet_zone(true)
        .dark_color(svg::Color("#0b1021"))
        .light_color(svg::Color("#ffffff"))
        .build();
    Ok(image)
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        notes: serde_json::from_str(include_str!("../../src/releases.json")).unwrap_or_default(),
        name: "INTERPLAY".into(),
        version: env!("CARGO_PKG_VERSION").into(),
    }
}

/* ───────────────────── Точка входа Tauri ───────────────────── */

// Use the Windows compositor's live desktop backdrop. No screen capture,
// extra renderer or frame loop. All other platforms keep their own material.
#[tauri::command]
fn set_desktop_glass(window: tauri::WebviewWindow, enabled: bool) -> Result<&'static str, String> {
    #[cfg(target_os = "windows")]
    {
        if enabled {
            // The modern desktop acrylic preserves the live background; the
            // legacy blur draws black on some newer Windows builds.
            if window_vibrancy::apply_acrylic(&window, Some((18, 18, 18, 88))).is_ok() {
                return Ok("acrylic");
            }
            window_vibrancy::apply_blur(&window, Some((18, 18, 18, 96)))
                .map_err(|error| error.to_string())?;
            Ok("blur")
        } else {
            let _ = window_vibrancy::clear_acrylic(&window);
            let _ = window_vibrancy::clear_blur(&window);
            Ok("off")
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, enabled);
        Ok("off")
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            ios_now_playing::setup(app.handle());
            #[cfg(target_os = "windows")]
            window_shape::setup(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_desktop_glass,
            search_tracks,
            search_sources,
            recommend_catalog,
            resolve_recommendation,
            resolve_recommendation_audio,
            related_audius_tracks,
            trending_audius_tracks,
            resolve_audio_url,
            clear_stream_cache,
            music_reachable,
            get_lyrics,
            cover_art::cover_image_data,
            cover_art::playlist_artwork,
            studio::set_quality,
            studio::artist_albums,
            studio::fastest_stream,
            studio::clear_music_cache,
            studio::music_cache_sizes,
            studio::clear_lyrics_cache,
            studio::source_response,
            studio::export_studio,
            import_album,
            vk::read_vk_playlist,
            vk::cancel_vk_read,
            playlists::vk_link,
            make_qr_svg,
            app_info,
            connections::discord_presence,
            ios_now_playing::ios_now_playing,
            ios_now_playing::ios_tap_haptic,
            updates::check_update,
            updates::install_update,
            offline::player_mp3,
            offline::offline_list,
            offline::embedded_lyrics,
            offline::offline_chunk,
            offline::offline_append,
            offline::offline_cancel,
            offline::offline_fetch,
            offline::offline_commit,
            offline::offline_remove,
        ])
        .run(tauri::generate_context!())
        .expect("error while running INTERPLAY");
}

#[cfg(test)]
#[tokio::test]
#[ignore = "Requires public music catalogs"]
async fn wave_provider_smoke() {
    assert!(music_reachable().await, "Offline hint check failed on a live network");
    for q in ["русский поп", "pop hits"] {
        let mut tasks = catalog_requests(q, true, true, false);
        let mut found = 0;
        while let Some(Ok(batch)) = tasks.join_next().await {
            let Some(tracks) = batch else { continue };
            assert!(tracks.iter().all(|t| t.duration == 0 || t.duration >= 20));
            let Some(track) = tracks.first() else { continue };
            let playable = if track.stream_url.starts_with("sc_api:") {
                match resolve_sc_api(&track.stream_url).await {
                    Some(url) => probe_audio(&url).await,
                    None => false,
                }
            } else { true }; // Direct wave sources already passed probe_audio.
            println!("{q}: {} {} first playable: {playable}", track.source, tracks.len());
            if playable { found += 1; }
        }
        assert!(found > 0, "No available streams for {q}");
    }
}

#[cfg(test)]
#[tokio::test]
#[ignore = "Requires public music services; measures real media response times"]
async fn manual_start_speed_live_probe() {
    let tracks = search_audius("deadmau5", 10, false).await.unwrap_or_default();
    if let Some(track) = tracks.iter().find(|t| t.title.to_ascii_lowercase().contains("unlucky")).or_else(|| tracks.first()) {
        let start = Instant::now();
        let direct_ok = probe_audio(&track.stream_url).await;
        eprintln!("Audius cold first media bytes: {}ms valid={direct_ok}", start.elapsed().as_millis());
        let start = Instant::now();
        let warmed = resolve_audio_url(track.stream_url.clone(), String::new(), None, None, None, Some(track.duration),
            Some(track.author.clone()), Some(track.title.clone()), Some(true)).await.unwrap();
        eprintln!("Audius warm: {}ms optimized={}", start.elapsed().as_millis(), warmed != track.stream_url);
        let start = Instant::now();
        let cached = resolve_audio_url(track.stream_url.clone(), String::new(), None, None, None, Some(track.duration),
            Some(track.author.clone()), Some(track.title.clone()), Some(true)).await.unwrap();
        eprintln!("Audius cached warm: {}ms same={}", start.elapsed().as_millis(), warmed == cached);
        let start = Instant::now();
        let cached_ok = probe_audio(&cached).await;
        eprintln!("Audius warmed first media bytes: {}ms valid={cached_ok}", start.elapsed().as_millis());
        assert!(direct_ok || cached_ok);
    } else { eprintln!("Audius catalogue unavailable"); }
    let start = Instant::now();
    let rows = search_soundcloud("ONDA ANDAR wata wata", 10).await;
    eprintln!("SoundCloud cold search: {}ms rows={}", start.elapsed().as_millis(), rows.len());
    if let Some(track) = rows.iter().find(|t| matching_expected_recording("onda andar wata wata", 133, Some(("ONDA ANDAR", "wata wata")), t)) {
        let start = Instant::now();
        let result=resolve_audio_url(track.stream_url.clone(), String::new(), None, None, None, Some(track.duration),
            Some(track.author.clone()), Some(track.title.clone()), None).await;
        eprintln!("SoundCloud exact stream resolve: {}ms valid={}", start.elapsed().as_millis(), result.is_ok());
        if let Ok(url) = result { assert!(probe_audio(&url).await); }
    }
    let rows = search_hitmotop("Кино Группа крови", 5).await.unwrap_or_default();
    if let Some(track)=rows.iter().find(|t| matching_expected_recording("кино группа крови", 240, Some(("Кино", "Группа крови")),t)) {
        let start=Instant::now();
        let ok=probe_audio(&track.stream_url).await;
        eprintln!("Hitmotop first bytes: {}ms valid={ok}", start.elapsed().as_millis());
        let start=Instant::now();
        let fetched=offline::player_mp3(track.stream_url.clone()).await;
        eprintln!("Hitmotop full native playback body: {}ms valid={}",start.elapsed().as_millis(), fetched.is_ok());
    }
    let start=Instant::now();
    let result=resolve_audio_url(String::new(),"Кино Группа крови".into(),Some(true),None,None,Some(240),
        Some("Кино".into()),Some("Группа крови".into()),None).await;
    eprintln!("Manual exact fallback: {}ms valid={}",start.elapsed().as_millis(),result.is_ok());
}

