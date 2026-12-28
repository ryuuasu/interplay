// Only raster artwork from the app's known public music/CDN domains.
// This read-only fallback is needed when a visible cover denies WebView canvas CORS.
use base64::prelude::*;
use once_cell::sync::Lazy;
use reqwest::{Client, Url};
use std::time::Duration;

const MAX_ARTWORK: usize = 2 * 1024 * 1024;
static REQUESTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);

// For imported rows that contained only names. Never select art by search rank alone.
#[tauri::command]
pub async fn playlist_artwork(artist: String, title: String, duration: u32) -> Option<String> {
    if artist.trim().is_empty() || title.trim().is_empty() || artist.len() + title.len() > 2048 {
        return None;
    }
    let query = format!("{artist} {title}");
    let find = |rows: Vec<super::Track>| {
        rows.into_iter().filter(|t| {
            super::norm(&t.author) == super::norm(&artist)
                && super::playback_title(&t.title, &t.author) == super::playback_title(&title, &artist)
                && (duration == 0 || t.duration.abs_diff(duration) <= 3)
        }).filter_map(|t| t.cover).find(|src| Url::parse(src).is_ok_and(|url| artwork_url(&url)))
    };
    let _slot = REQUESTS.acquire().await.ok()?;
    tokio::time::timeout(Duration::from_secs(8), async {
        if let Some(url) = super::search_yandex_meta(&query, 6).await.and_then(find) {
            return Some(url);
        }
        super::search_itunes_meta(&query, 6).await.and_then(find)
    }).await.ok().flatten()
}

fn artwork_url(url: &Url) -> bool {
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.as_str().len() > 4096
    {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    // These domains are used for artwork by supported music sources.
    [
        "sndcdn.com",
        "mzstatic.com",
        "scdn.co",
        "avatars.yandex.net",
        "avatars.yandex.ru",
        "hitmotop.com",
        "statcore.hitmcdn.com",
        "muzofond.fm",
        "mp3party.net",
        "userapi.com",
        "vkuseraudio.net",
        "vk-cdn.net",
        "audius.co",
    ]
    .iter()
    .any(|domain| host == *domain || host.strip_suffix(domain).is_some_and(|p| p.ends_with('.')))
}

fn raster_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 16
        && &bytes[4..8] == b"ftyp"
        && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis")
    {
        Some("image/avif")
    } else {
        None
    }
}

static ARTWORK_HTTP: Lazy<Client> = Lazy::new(|| {
    Client::builder()
        .user_agent("INTERPLAY/0.4.4")
        .timeout(Duration::from_secs(5))
        .connect_timeout(Duration::from_secs(2))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() < 3 && artwork_url(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .expect("artwork HTTP client")
});

#[tauri::command]
pub async fn cover_image_data(url: String) -> Option<String> {
    let url = Url::parse(&url).ok()?;
    if !artwork_url(&url) {
        return None;
    }
    let _slot = tokio::time::timeout(Duration::from_secs(4), REQUESTS.acquire())
        .await
        .ok()?
        .ok()?;
    let mut response = ARTWORK_HTTP
        .get(url)
        .header(
            reqwest::header::ACCEPT,
            "image/avif,image/webp,image/png,image/jpeg,image/gif",
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success()
        || !artwork_url(response.url())
        || response
            .content_length()
            .is_some_and(|n| n > MAX_ARTWORK as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_ARTWORK.saturating_sub(bytes.len()) {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    let mime = raster_mime(&bytes)?;
    Some(format!(
        "data:{mime};base64,{}",
        BASE64_STANDARD.encode(bytes)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn artwork_fallback_rejects_non_music_urls_and_auth() {
        for url in [
            "http://i1.sndcdn.com/x.jpg",
            "https://i1.sndcdn.com.evil.example/a",
            "https://evilsndcdn.com/a",
            "https://127.0.0.1/x",
            "https://[::1]/x",
            "file:///C:/Users/test",
            "https://user@i1.sndcdn.com/a",
            "https://i1.sndcdn.com:8443/x",
        ] {
            assert!(!artwork_url(&Url::parse(url).unwrap()), "{url}");
        }
        for url in [
            "https://i1.sndcdn.com/artworks-example-t500x500.jpg",
            "https://avatars.yandex.net/get-music-content/1234/400x400",
            "https://is1-ssl.mzstatic.com/image/thumb/Music/100x100bb.jpg",
            "https://i.scdn.co/image/abc",
            "https://rus.hitmotop.com/cover.jpg",
        ] {
            assert!(artwork_url(&Url::parse(url).unwrap()), "{url}");
        }
    }
    #[test]
    fn artwork_fallback_only_returns_supported_raster_types() {
        assert_eq!(raster_mime(b"\xFF\xD8\xFF\x00"), Some("image/jpeg"));
        assert_eq!(raster_mime(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
        assert_eq!(raster_mime(b"RIFF1234WEBP"), Some("image/webp"));
        assert_eq!(raster_mime(b"GIF89a"), Some("image/gif"));
        assert_eq!(raster_mime(b"<svg><script>"), None);
        assert_eq!(raster_mime(b"<!DOCTYPE html>"), None);
    }
    #[tokio::test]
    #[ignore = "Requires public artwork CDN"]
    async fn artwork_live_smoke() {
        let url =
            std::env::var("INTERPLAY_TEST_ARTWORK_URL").expect("Provide a public artwork URL");
        let image = cover_image_data(url)
            .await
            .expect("Public artwork must be fetched");
        assert!(image.starts_with("data:image/"));
    }
}
