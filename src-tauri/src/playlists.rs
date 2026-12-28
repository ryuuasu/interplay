use super::*;
use reqwest::Url;

fn provider(url: &Url) -> Option<&'static str> {
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    match url.host_str()? {
        "open.spotify.com" | "spotify.link" | "spotify.app.link" | "spotify.com" | "spoti.fi" => {
            Some("spotify")
        }
        "music.yandex.ru"
        | "music.yandex.com"
        | "music.yandex.kz"
        | "music.yandex.by"
        | "music.yandex.uz"
        | "api.music.yandex.net"
        | "ya.cc" => Some("yandex"),
        "soundcloud.com" | "www.soundcloud.com" | "m.soundcloud.com" | "on.soundcloud.com"
        | "snd.sc" => Some("soundcloud"),
        "vk.com" | "www.vk.com" | "m.vk.com" | "vk.ru" | "www.vk.ru" | "m.vk.ru" | "vk.cc"
        | "music.vk.com" | "music.vk.ru" => Some("vk"),
        _ => None,
    }
}

static CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
    .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
    .timeout(Duration::from_secs(12))
    .redirect(reqwest::redirect::Policy::custom(|a| {
        if a.previous().len() < 6 && provider(a.url()).is_some() && a.previous().first().and_then(provider) == provider(a.url()) { a.follow() } else { a.stop() }
    })).build().expect("playlist client")
});

async fn page(url: &str) -> Result<(Url, String), String> {
    let mut res = CLIENT
        .get(url)
        .send()
        .await
        .map_err(|_| "Сервис недоступен. Проверьте подключение и повторите импорт.")?;
    match res.status().as_u16() {
        200..=299 => (),
        404 => return Err("Плейлист не найден. Проверьте ссылку и доступ по ней.".into()),
        429 => return Err("Сервис временно ограничил запросы. Попробуйте позже.".into()),
        _ => {
            return Err(format!(
                "Сервис не открыл плейлист (HTTP {}). Проверьте публичный доступ.",
                res.status().as_u16()
            ));
        }
    }
    let mut data = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| "Загрузка списка прервалась")?
    {
        if data.len() + chunk.len() > 16 * 1024 * 1024 {
            return Err("Страница плейлиста слишком большая".into());
        }
        data.extend_from_slice(&chunk);
    }
    let legacy = provider(res.url()) == Some("vk")
        && res
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| s.contains("1251"));
    let text = if legacy {
        encoding_rs::WINDOWS_1251.decode(&data).0
    } else {
        String::from_utf8_lossy(&data)
    };
    Ok((res.url().clone(), text.into_owned()))
}

fn first_json(s: &str) -> Option<Value> {
    serde_json::Deserializer::from_str(s.trim_start())
        .into_iter::<Value>()
        .next()?
        .ok()
}

fn seconds(value: &str) -> u32 {
    value.trim().split(':').fold(0u32, |a, n| {
        a.saturating_mul(60).saturating_add(n.parse().unwrap_or(0))
    })
}

fn text_track(title: &str, artist: &str, duration: u32, source: &str) -> Track {
    Track {
        title: title.into(),
        author: artist.into(),
        duration,
        cover: None,
        source: source.into(), provider: None,
        stream_url: String::new(),
        alternatives: Vec::new(),
        fallback_query: String::new(),
        genre: None,
        tags: Vec::new(),
        signals: None,
    }
}

fn vk_parts(url: &Url) -> Option<(i64, u64, String)> {
    let query = |key: &str| {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
    };
    let shared = query("z").or_else(|| query("act"));
    let raw = shared
        .as_deref()
        .and_then(|s| s.strip_prefix("audio_playlist"))
        .or_else(|| url.path().strip_prefix("/audio_playlist"))
        .or_else(|| url.path().strip_prefix("/music/playlist/"))
        .or_else(|| url.path().strip_prefix("/playlist/"));
    let (owner, id, hash) = if let Some(raw) = raw {
        // Share links carry the same access key either after '_' or after '/'.
        let (slug, path_key) = raw.split_once('/').unwrap_or((raw, ""));
        let mut parts = slug.splitn(3, '_');
        (
            parts.next()?.to_owned(),
            parts.next()?.to_owned(),
            parts.next().filter(|s| !s.is_empty())
                .or_else(|| (!path_key.is_empty()).then_some(path_key))
                .map(str::to_owned),
        )
    } else if shared.as_deref() == Some("playlist") {
        (query("owner_id")?, query("id")?, None)
    } else {
        return None;
    };
    let owner = owner.parse::<i64>().ok()?;
    let id = id.parse::<u64>().ok()?;
    let hash = hash
        .or_else(|| query("access_hash"))
        .or_else(|| query("access_key"))
        .unwrap_or_default();
    if owner == 0
        || id == 0
        || hash.len() > 128
        || !hash
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return None;
    }
    Some((owner, id, hash))
}

#[tauri::command]
pub async fn vk_link(input: String) -> Result<String, String> {
    let mut url = Url::parse(&input).map_err(|_| "Проверьте ссылку VK")?;
    if provider(&url) != Some("vk") {
        return Err("Проверьте ссылку VK".into());
    }
    if url.host_str() == Some("vk.cc") {
        url = page(url.as_str()).await?.0;
    }
    let (owner, id, hash) =
        vk_parts(&url).ok_or("Скопируйте ссылку через «Поделиться» в VK Музыке")?;
    let suffix = if hash.is_empty() {
        String::new()
    } else {
        format!("_{hash}")
    };
    Ok(format!("https://vk.ru/music/playlist/{owner}_{id}{suffix}"))
}

fn vk_widget(url: &Url) -> Option<String> {
    let (owner, id, hash) = vk_parts(url)?;
    Some(format!(
        "https://vk.ru/widget_playlist.php?oid={owner}&pid={id}&hash={hash}"
    ))
}

fn image_url(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let url = if raw.starts_with("//") {
        format!("https:{raw}")
    } else if raw.starts_with("avatars.yandex.net/") || raw.starts_with("avatars.mds.yandex.net/") {
        format!("https://{raw}")
    } else {
        raw.to_owned()
    };
    let parsed = Url::parse(&url).ok()?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    Some(url.replace("%%", "400x400"))
}

// Embeds can carry a URL, an image object or an array of sizes. Only inspect
// artwork fields on this recording; never borrow another playlist row's art.
fn image_value(value: &Value) -> Option<String> {
    match value {
        Value::Array(values) => values.iter().find_map(image_value),
        Value::Object(_) => ["url", "contentUrl", "sources"]
            .iter().find_map(|key| image_value(&value[*key])),
        Value::String(raw) => image_url(raw),
        _ => None,
    }
}

fn track_image(item: &Value) -> Option<String> {
    [
        &item["coverUri"], &item["ogImage"], &item["artwork_url"],
        &item["coverArt"], &item["image"], &item["images"],
        &item["album"]["images"], &item["album"]["coverArt"],
        &item["albumOfTrack"]["coverArt"], &item["inAlbum"]["image"],
        &item["albums"][0]["coverUri"], &item["albums"][0]["ogImage"],
        &item["album"]["thumb"]["photo_600"], &item["album"]["thumb"]["photo_300"],
        &item["album"]["thumb"]["photo_135"],
    ].into_iter().find_map(image_value)
}

// Rich-track API and page metadata can be incomplete in different ways.
// Match by recording, never by position in a potentially truncated list.
fn restore_covers(target: &mut [Track], other: &[Track]) {
    let covers: HashMap<_, _> = other.iter().filter_map(|t| {
        Some(((t.author.as_str(), t.title.as_str()), (t.duration, t.cover.as_ref()?)))
    }).collect();
    for t in target.iter_mut().filter(|t| t.cover.is_none()) {
        if let Some(&(duration, cover)) = covers.get(&(t.author.as_str(), t.title.as_str())) {
            if t.duration == 0 || duration == 0 || t.duration.abs_diff(duration) <= 2 {
                t.cover = Some(cover.clone());
            }
        }
    }
}

fn vk_rows(doc: &Html, out: &mut Vec<Track>, seen: &mut HashMap<String, usize>) {
    let title =
        Selector::parse(".audio_row__title_inner, .audio_row__title, .audio_item__title, .audio_pl_snippet__song_title").unwrap();
    let author =
        Selector::parse(".audio_row__performers, .audio_item__artist, .audio_pl_snippet__artist")
            .unwrap();
    let time = Selector::parse(".audio_row__duration, .audio_item__duration").unwrap();
    let image = Selector::parse("img").unwrap();
    for row in doc.select(
        &Selector::parse("[data-audio], .audio_row, .audio_item, .audio_pl_snippet__song").unwrap(),
    ) {
        let row_cover = || row.select(&image).find_map(|img| {
            ["data-src", "src"].into_iter().find_map(|attr| img.value().attr(attr).and_then(image_url))
        });
        if let Some(v) = row.value().attr("data-audio").and_then(first_json) {
            if let (Some(t), Some(a)) = (v[3].as_str(), v[4].as_str()) {
                let decode = |s: &str| {
                    Html::parse_fragment(s)
                        .root_element()
                        .text()
                        .collect::<String>()
                };
                let mut track = text_track(
                    &decode(t),
                    &decode(a),
                    v[5].as_u64().unwrap_or(0) as u32,
                    "vk",
                );
                track.cover = v[14]
                    .as_str()
                    .and_then(|s| s.split(',').rev().find_map(image_url))
                    .or_else(row_cover);
                push_unique(out, seen, track);
                continue;
            }
        }
        let field = |sel: &Selector| {
            row.select(sel)
                .next()
                .map(|n| n.text().collect::<String>())
                .unwrap_or_default()
        };
        let artist = field(&author);
        if !artist.is_empty() {
            let mut track = text_track(&field(&title), &artist, seconds(&field(&time)), "vk");
            track.cover = row_cover();
            push_unique(out, seen, track);
        }
    }
}

fn inspect_json(
    v: &Value,
    source: &str,
    result: &mut ImportResult,
    seen: &mut HashMap<String, usize>,
) {
    let entity = &v["props"]["pageProps"]["state"]["data"]["entity"];
    let data = if entity.is_object() { entity } else { v };
    if let Some(items) = data["trackList"].as_array().filter(|_| source == "spotify") {
        if let Some(name) = data["name"].as_str().or(data["title"].as_str()) {
            result.album_title = name.into();
        }
        for item in items {
            if let (Some(title), Some(artist)) = (item["title"].as_str(), item["subtitle"].as_str())
            {
                let mut track = text_track(title, artist, (item["duration"].as_u64().unwrap_or(0) / 1000) as u32, source);
                track.cover = track_image(item);
                push_unique(&mut result.tracks, seen, track);
            }
        }
        if !result.tracks.is_empty() {
            return;
        }
    }
    let data = data
        .get("tracks")
        .or_else(|| data.get("volumes"))
        .or_else(|| data.get("track"))
        .or_else(|| data.get("itemListElement"))
        .unwrap_or(data);
    collect_json_tracks(data, source, &mut result.tracks, seen);
}

fn parse_page(html: &str, source: &str) -> (ImportResult, Option<String>) {
    let doc = Html::parse_document(html);
    let (album_title, cover) = parse_og(&doc);
    let mut result = ImportResult {
        album_title,
        cover,
        tracks: vec![],
    };
    let mut seen = HashMap::new();
    if source == "vk" {
        vk_rows(&doc, &mut result.tracks, &mut seen);
    }
    let mut flight = String::new();
    for script in doc.select(&Selector::parse("script").unwrap()) {
        let txt = script.inner_html();
        let s = txt.trim();
        if let Some((_, tail)) = s.split_once("self.__next_f.push(") {
            if let Some(v) = first_json(tail) {
                if let Some(part) = v[1].as_str() {
                    flight.push_str(part);
                }
            }
        } else if let Some((_, tail)) = s.split_once("window.__sc_hydration =") {
            if let Some(v) = first_json(tail) {
                if let Some(list) = v
                    .as_array()
                    .and_then(|a| a.iter().find(|x| x["hydratable"] == "playlist"))
                {
                    inspect_json(&list["data"], source, &mut result, &mut seen);
                }
            }
        } else if s.starts_with(['{', '[']) {
            if let Some(v) = first_json(s) {
                inspect_json(&v, source, &mut result, &mut seen);
            }
        }
    }
    let mut api = None;
    if source == "yandex" {
        for key in [
            "preloadedPlaylistByUuid",
            "preloadedPlaylist",
            "preloadedAlbum",
        ] {
            if let Some(v) = flight
                .split_once(&format!("\"{key}\":"))
                .and_then(|(_, s)| first_json(s))
            {
                if let Some(title) = v["title"].as_str() {
                    result.album_title = title.into()
                }
                let id = |x: &Value| x.as_u64().or_else(|| x.as_str()?.parse().ok());
                if let (Some(uid), Some(kind)) = (id(&v["owner"]["uid"]), id(&v["kind"])) {
                    api = Some(format!(
                        "https://api.music.yandex.net/users/{uid}/playlists/{kind}?richTracks=true"
                    ));
                }
                inspect_json(&v, source, &mut result, &mut seen);
                break;
            }
        }
        if result.tracks.is_empty() {
            for line in flight.lines() {
                if let Some(v) = line.split_once(':').and_then(|(_, s)| first_json(s)) {
                    if v.is_array() && v[0].as_str() == Some("$") {
                        continue;
                    }
                    inspect_json(&v, source, &mut result, &mut seen);
                }
            }
        }
    }
    (result, api)
}

pub(super) async fn import(input: String) -> Result<ImportResult, String> {
    let raw = input
        .split_whitespace()
        .find(|p| p.starts_with("https://") || p.starts_with("http://"))
        .unwrap_or(input.trim());
    let mut url = Url::parse(raw)
        .or_else(|_| Url::parse(&format!("https://{raw}")))
        .map_err(|_| "Проверьте ссылку на плейлист")?;
    if url.scheme() == "http" {
        let _ = url.set_scheme("https");
    }
    let source = provider(&url)
        .ok_or("Поддерживаются ссылки Яндекс Музыки, VK Музыки, Spotify и SoundCloud")?;
    if url.host_str() == Some("api.music.yandex.net") {
        return Err("Вставьте ссылку с сайта Яндекс Музыки".into());
    }
    let mut cached = None;
    if matches!(
        url.host_str(),
        Some(
            "spotify.link"
                | "spotify.app.link"
                | "spoti.fi"
                | "on.soundcloud.com"
                | "snd.sc"
                | "ya.cc"
                | "vk.cc"
        )
    ) {
        let (actual, html) = page(url.as_str()).await?;
        url = actual;
        cached = Some(html);
    }
    let parts: Vec<_> = url
        .path()
        .split('/')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let mut api = None;
    if source == "spotify" {
        let pair = parts
            .windows(2)
            .find(|p| matches!(p[0].as_str(), "playlist" | "album"))
            .ok_or("Нужна ссылка на плейлист или альбом Spotify")?;
        if !pair[1].bytes().all(|c| c.is_ascii_alphanumeric()) {
            return Err("Проверьте идентификатор Spotify".into());
        }
        url = Url::parse(&format!(
            "https://open.spotify.com/embed/{}/{}",
            pair[0], pair[1]
        ))
        .unwrap();
        cached = None;
    } else if source == "soundcloud" {
        if !parts.iter().any(|s| s == "sets") {
            return Err("Скопируйте ссылку на плейлист SoundCloud с /sets/".into());
        }
        url.set_query(None);
        url.set_fragment(None);
        let _ = url.set_host(Some("soundcloud.com"));
        if let Ok(Ok(result)) =
            tokio::time::timeout(Duration::from_secs(36), import_soundcloud(url.as_str())).await
        {
            return Ok(result);
        }
    } else if source == "yandex" {
        if let [users, owner, playlists, kind, ..] = parts.as_slice() {
            if users == "users" && playlists == "playlists" && kind.parse::<u64>().is_ok() {
                api = Some(format!(
                    "https://api.music.yandex.net/users/{owner}/playlists/{kind}?richTracks=true"
                ));
            }
        }
        if let [album, id, ..] = parts.as_slice() {
            if album == "album" && id.parse::<u64>().is_ok() {
                api = Some(format!(
                    "https://api.music.yandex.net/albums/{id}/with-tracks"
                ));
            }
        }
    } else if source == "vk" {
        api = vk_widget(&url);
        if api.is_none() && !url.path().contains("playlist") {
            return Err("Скопируйте ссылку именно на плейлист VK Музыки".into());
        }
    }
    let response = match cached {
        Some(html) => Ok(html),
        None => page(url.as_str()).await.map(|(_, h)| h),
    };
    let (mut result, discovered) = parse_page(response.as_deref().unwrap_or_default(), source);
    if let Some(alt) = discovered.or(api) {
        if source == "yandex" {
            if let Ok((_, body)) = page(&alt).await {
                if let Some(json) = first_json(&body) {
                    let data = &json["result"];
                    let mut full = ImportResult {
                        album_title: data["title"].as_str().unwrap_or(&result.album_title).into(),
                        cover: result.cover.clone(),
                        tracks: vec![],
                    };
                    if data["tracks"].is_array() || data["volumes"].is_array() {
                        inspect_json(data, source, &mut full, &mut HashMap::new());
                        if full.tracks.len() > result.tracks.len() {
                            restore_covers(&mut full.tracks, &result.tracks);
                            result = full;
                        } else {
                            restore_covers(&mut result.tracks, &full.tracks);
                        }
                    }
                }
            }
        } else if result.tracks.is_empty() && alt != url.as_str() {
            if let Ok((_, html)) = page(&alt).await {
                result = parse_page(&html, source).0;
            }
        }
    }
    if result.tracks.is_empty() {
        response?;
        if source == "vk" {
            return Err("VK не отдал треки без входа. Откройте плейлист в VK, выделите и скопируйте строки с треками, затем вставьте их вместо ссылки.".into());
        }
        return Err("Сервис не показал список треков. Проверьте, открывается ли плейлист без входа, или вставьте список вручную.".into());
    }
    Ok(result)
}

fn parse_og(doc: &Html) -> (String, Option<String>) {
    let title_sel = Selector::parse("meta[property='og:title']").unwrap();
    let img_sel = Selector::parse("meta[property='og:image']").unwrap();
    let title = doc
        .select(&title_sel)
        .next()
        .and_then(|m| m.value().attr("content"))
        .unwrap_or("Импортированный плейлист")
        .trim()
        .to_string();
    let cover = doc
        .select(&img_sel)
        .next()
        .and_then(|m| m.value().attr("content"))
        .map(upgrade_cover);
    (title, cover)
}

fn collect_json_tracks(
    v: &Value,
    default_src: &str,
    out: &mut Vec<Track>,
    seen: &mut HashMap<String, usize>,
) {
    match v {
        Value::Object(map) => {
            if let Some(title) = v["title"].as_str().filter(|_| !map.contains_key("tracks")) {
                let artist = match default_src {
                    "vk" => v["artist"].as_str(),
                    "soundcloud" => v["user"]["username"].as_str(),
                    _ => None,
                };
                if let Some(name) = artist {
                    let mut duration = v["duration"].as_u64().unwrap_or(0);
                    if default_src == "soundcloud" {
                        duration /= 1000;
                    }
                    let mut tr = text_track(title, name, duration as u32, default_src);
                    tr.cover = track_image(v);
                    push_unique(out, seen, tr);
                    return;
                }
            }
            if v["@type"] == "MusicRecording" {
                if let (Some(t), Some(a)) = (
                    v["name"].as_str(),
                    v["byArtist"]["name"]
                        .as_str()
                        .or(v["byArtist"][0]["name"].as_str()),
                ) {
                    let mut track = text_track(t, a, 0, default_src);
                    track.cover = track_image(v);
                    push_unique(out, seen, track);
                    return;
                }
            }
            if let (Some(title), Some(artists)) = (
                map.get("title").and_then(Value::as_str),
                map.get("artists").and_then(Value::as_array),
            ) {
                let names: Vec<&str> = artists.iter().filter_map(|a| a["name"].as_str()).collect();
                if !names.is_empty()
                    && !title.trim().is_empty()
                    && !map.contains_key("volumes")
                    && !map.contains_key("tracks")
                {
                    let dur =
                        (map.get("durationMs").and_then(Value::as_u64).unwrap_or(0) / 1000) as u32;
                    let cover = track_image(v);
                    push_unique(
                        out,
                        seen,
                        Track {
                            title: title.to_string(),
                            author: names.join(", "),
                            duration: dur,
                            cover,
                            stream_url: String::new(),
                            source: default_src.into(), provider: None,
                            alternatives: Vec::new(),
                            fallback_query: String::new(),
                            genre: None,
                            tags: Vec::new(),
                            signals: None,
                        },
                    );
                }
            }
            if let (Some(name), Some(artists)) = (
                map.get("name").and_then(Value::as_str),
                map.get("artists").and_then(Value::as_array),
            ) {
                if map.contains_key("duration_ms")
                    || map.get("type").and_then(Value::as_str) == Some("track")
                {
                    let names: Vec<&str> =
                        artists.iter().filter_map(|a| a["name"].as_str()).collect();
                    if !names.is_empty() {
                        let dur = (map.get("duration_ms").and_then(Value::as_u64).unwrap_or(0)
                            / 1000) as u32;
                        let cover = track_image(v);
                        push_unique(
                            out,
                            seen,
                            Track {
                                title: name.to_string(),
                                author: names.join(", "),
                                duration: dur,
                                cover,
                                stream_url: String::new(),
                                source: default_src.into(), provider: None,
                                alternatives: Vec::new(),
                                fallback_query: String::new(),
                                genre: None,
                                tags: Vec::new(),
                                signals: None,
                            },
                        );
                    }
                }
            }
            for child in map.values() {
                collect_json_tracks(child, default_src, out, seen);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_json_tracks(item, default_src, out, seen);
            }
        }
        _ => {}
    }
}

async fn import_soundcloud(url: &str) -> Result<ImportResult, String> {
    let cid = get_sc_client_id()
        .await
        .ok_or("Не удалось подключиться к SoundCloud")?;
    let api = format!(
        "https://api-v2.soundcloud.com/resolve?url={}&client_id={}",
        encode(url),
        cid
    );
    let resp = HTTP.get(&api).send().await.map_err(|e| e.to_string())?;
    let mut json: Value = resp
        .error_for_status()
        .map_err(|_| "SoundCloud недоступен")?
        .json()
        .await
        .map_err(|_| "Ошибка ответа SoundCloud")?;
    if let Some(items) = json.get_mut("tracks").and_then(Value::as_array_mut) {
        let ids: Vec<_> = items
            .iter()
            .filter(|v| !v["title"].is_string())
            .filter_map(|v| v["id"].as_u64())
            .map(|n| n.to_string())
            .collect();
        let mut details = HashMap::new();
        for group in ids.chunks(50) {
            let response = HTTP
                .get("https://api-v2.soundcloud.com/tracks")
                .query(&[("ids", group.join(",")), ("client_id", cid.clone())])
                .send()
                .await;
            let Ok(response) = response else { break };
            let Ok(rows) = response.json::<Vec<Value>>().await else {
                break;
            };
            for row in rows {
                if let Some(id) = row["id"].as_u64() {
                    details.insert(id, row);
                }
            }
        }
        for item in items.iter_mut().filter(|v| !v["title"].is_string()) {
            if let Some(row) = item["id"].as_u64().and_then(|id| details.remove(&id)) {
                *item = row;
            }
        }
    }
    let album_title = json["title"]
        .as_str()
        .unwrap_or("SoundCloud")
        .trim()
        .to_string();
    let cover = json["artwork_url"].as_str().map(upgrade_cover);

    let mut tracks = Vec::new();
    let mut seen = HashMap::new();
    if let Some(arr) = json["tracks"].as_array() {
        for item in arr {
            let Some(title) = item["title"].as_str() else {
                continue;
            };
            let author = item["user"]["username"]
                .as_str()
                .unwrap_or("")
                .trim()
                .to_string();
            let dur = (item["duration"].as_u64().unwrap_or(0) / 1000) as u32;
            let tr_cover = track_image(item)
                .or_else(|| cover.clone());
            let stream_url = item["media"]["transcodings"]
                .as_array()
                .and_then(|t| {
                    t.iter()
                        .find(|x| x["format"]["protocol"].as_str() == Some("progressive"))
                        .or_else(|| t.first())
                })
                .and_then(|t| t["url"].as_str())
                .map(|u| {
                    let auth = item["track_authorization"].as_str().unwrap_or("");
                    let sep = if u.contains('?') { '&' } else { '?' };
                    format!("sc_api:{u}{sep}client_id={cid}&track_authorization={auth}")
                })
                .unwrap_or_default();

            push_unique(
                &mut tracks,
                &mut seen,
                Track {
                    title: title.to_string(),
                    author,
                    duration: dur,
                    cover: tr_cover,
                    stream_url,
                    source: "soundcloud".into(), provider: None,
                    alternatives: Vec::new(),
                    fallback_query: String::new(),
                    genre: None,
                    tags: Vec::new(),
                    signals: None,
                },
            );
        }
    }
    if tracks.is_empty() {
        return Err("В плейлисте SoundCloud не найдены треки".into());
    }
    Ok(ImportResult {
        album_title,
        cover,
        tracks,
    })
}

#[cfg(test)]
mod cover_tests {
    use super::*;

    #[test]
    fn spotify_embed_keeps_each_artwork_in_long_lists() {
        let rows: Vec<_> = (0..121).map(|i| serde_json::json!({
            "title":format!("Song {i}"), "subtitle":"Band", "duration":180000,
            "coverArt":{"sources":[{"url":""},{"url":format!("https://i.scdn.co/image/{i}")}]}
        })).collect();
        let page = format!("<script>{}</script>", serde_json::json!({"trackList":rows}));
        let (result, _) = parse_page(&page, "spotify");
        assert_eq!(result.tracks.len(), 121);
        for (i, t) in result.tracks.iter().enumerate() {
            assert_eq!(t.cover.as_ref().unwrap(), &format!("https://i.scdn.co/image/{i}"));
        }
    }

    #[test]
    fn yandex_album_fallback_and_reordered_api_results() {
        let page = r#"<script>{"tracks":[{"title":"Song","artists":[{"name":"Band"}],
            "durationMs":180000,"coverUri":null,"albums":[{"coverUri":"avatars.yandex.net/get-music-content/id/%%"}]}]}</script>"#;
        let (result, _) = parse_page(page, "yandex");
        let mut rows = vec![
            text_track("Song", "Other", 180, "yandex"),
            text_track("Song", "Band", 181, "yandex"),
            text_track("Song", "Band", 210, "yandex"),
        ];
        restore_covers(&mut rows, &result.tracks);
        assert!(rows[0].cover.is_none());
        assert_eq!(rows[1].cover.as_deref(), Some("https://avatars.yandex.net/get-music-content/id/400x400"));
        assert!(rows[2].cover.is_none());
    }

    #[test]
    fn vk_row_and_recording_metadata_keep_https_covers() {
        let page = r#"<div class="audio_item"><img src="data:image/gif;base64,x" data-src="//img.example/a">
            <span class="audio_item__title">One</span><span class="audio_item__artist">Band</span></div>
            <script>{"@type":"MusicRecording","name":"Two","byArtist":{"name":"Band"},
                "image":["file:///local",{"contentUrl":"https://img.example/b"}]}</script>"#;
        let (result, _) = parse_page(page, "vk");
        assert_eq!(result.tracks[0].cover.as_deref(), Some("https://img.example/a"));
        assert_eq!(result.tracks[1].cover.as_deref(), Some("https://img.example/b"));
    }
}

#[cfg(test)]
mod vk_share_tests {
    use super::*;

    #[tokio::test]
    async fn vk_share_key_survives_normalization() {
        for link in [
            "https://vk.ru/music?z=audio_playlist12345_3/key-ABC",
            "https://vk.ru/music?z=audio_playlist12345_3%2Fkey-ABC",
            "https://vk.ru/audio_playlist12345_3/key-ABC",
            "https://vk.ru/music/playlist/12345_3_key-ABC",
            "https://vk.ru/music/playlist/12345_3?access_key=key-ABC",
        ] {
            assert_eq!(vk_link(link.to_owned()).await.unwrap(),
                "https://vk.ru/music/playlist/12345_3_key-ABC");
            let widget = vk_widget(&Url::parse(link).unwrap()).unwrap();
            assert!(widget.ends_with("&hash=key-ABC"));
        }
        assert_eq!(vk_link("https://vk.ru/music/playlist/12345_3/".into()).await.unwrap(),
            "https://vk.ru/music/playlist/12345_3");
        assert!(vk_link("https://vk.ru/music?z=audio_playlist12345_3/key/not-a-key".into()).await.is_err());
    }
}
