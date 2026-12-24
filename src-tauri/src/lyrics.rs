use super::{HTTP, LyricsResult, norm};
use reqwest::RequestBuilder;
use scraper::{Html, Selector};
use serde_json::Value;
use std::time::Duration;
use tokio::time::Instant;
use urlencoding::encode;

// An artist prefix is significant only at a collaboration separator.
fn lead_artist(artist: &str) -> &str {
    let lower = artist.to_ascii_lowercase();
    let cut = [
        ", ",
        " feat. ",
        " feat ",
        " (feat",
        " [feat",
        " (ft.",
        " [ft.",
        " (ft ",
        " [ft ",
        " ft. ",
        " ft ",
        " featuring ",
        " prod. ",
        " prod by ",
        " & ",
        " x ",
    ]
    .iter()
    .filter_map(|s| lower.find(s))
    .min()
    .unwrap_or(artist.len());
    artist[..cut].trim()
}

fn remix(tag: &str) -> bool {
    tag.split_whitespace()
        .any(|w| matches!(w, "remix" | "rmx" | "ремикс"))
}

// Keep meaningful qualifiers such as "(Live)" for both matching and lookup.
// Drop remix/remaster labels only for the broad query, never for comparing
// the actual versions returned by the service.
fn clean_title(title: &str, broad: bool) -> String {
    let mut name = String::new();
    let mut depth = 0;
    let mut start = 0;
    let append_group = |name: &mut String, group: &str| {
        let tag = norm(group);
        if matches!(
            tag.as_str(),
            "" | "official audio"
                | "official video"
                | "official music video"
                | "lyric video"
                | "lyrics"
                | "audio"
        ) || ["feat ", "ft ", "featuring ", "prod ", "produced by "]
            .iter()
            .any(|p| tag.starts_with(p))
            || (broad
                && (remix(&tag)
                    || tag
                        .split_whitespace()
                        .any(|w| matches!(w, "remaster" | "remastered"))))
        {
            return;
        }
        let group = group.trim_matches(['(', ')', '[', ']', '{', '}']).trim();
        if name.trim().is_empty() {
            name.push_str(group);
        } else {
            name.push_str(&format!(" ({group}) "));
        }
    };
    for (i, ch) in title.char_indices() {
        match ch {
            '(' | '[' | '{' => {
                if depth == 0 {
                    start = i + 1;
                }
                depth += 1;
            }
            ')' | ']' | '}' if depth > 0 => {
                depth -= 1;
                if depth == 0 {
                    append_group(&mut name, &title[start..i]);
                }
            }
            ')' | ']' | '}' => {}
            _ if depth == 0 => name.push(ch),
            _ => {}
        }
    }
    if depth > 0 {
        append_group(&mut name, &title[start..]);
    }
    let mut name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = name.to_ascii_lowercase();
    if let Some(pos) = [
        " feat.",
        " feat ",
        " ft.",
        " ft ",
        " featuring ",
        " prod.",
        " prod by ",
        " produced by ",
    ]
    .iter()
    .filter_map(|p| lower.find(p))
    .min()
    {
        name.truncate(pos);
    }
    name.trim_end_matches([' ', '-', '–', '—', ',']).to_owned()
}

fn track_name(title: &str) -> String {
    clean_title(title, false)
}
fn search_title(title: &str) -> String {
    clean_title(title, true)
}

fn timestamp(s: &str) -> bool {
    let Some((min, rest)) = s.split_once(':') else {
        return false;
    };
    let sec = if let Some((sec, fraction)) = rest.split_once(['.', ':']) {
        if !(1..=3).contains(&fraction.len()) || !fraction.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        sec
    } else {
        rest
    };
    !min.is_empty()
        && min.bytes().all(|b| b.is_ascii_digit())
        && sec.len() == 2
        && sec.bytes().all(|b| b.is_ascii_digit())
        && sec < "60"
}

fn timed_lines(text: &str) -> impl Iterator<Item = &str> {
    text.lines().filter_map(|line| {
        let mut body = line.trim();
        let mut timed = false;
        if let Some((stamp, rest)) = body.strip_prefix('<').and_then(|s| s.split_once('>')) {
            if timestamp(stamp) {
                timed = true;
                body = rest.trim_start();
            }
        }
        while let Some((stamp, rest)) = body.strip_prefix('[').and_then(|s| s.split_once(']')) {
            if !timestamp(stamp) {
                break;
            }
            timed = true;
            body = rest.trim_start();
        }
        (timed && !body.is_empty()).then_some(body)
    })
}

fn word_tag(segment: &str) -> Option<&str> {
    let (text, stamp) = if let Some(raw) = segment.strip_suffix('>') {
        raw.rsplit_once('<')?
    } else {
        segment.strip_suffix(']')?.rsplit_once('[')?
    };
    timestamp(stamp).then_some(text)
}

fn plain_text(lrc: &str) -> String {
    timed_lines(lrc)
        .map(|line| {
            line.split_inclusive(['>', ']'])
                .map(|s| word_tag(s).unwrap_or(s))
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[derive(Clone)]
struct Recording {
    artist: String,
    lead: String,
    title: String,
    version: String,
    duration: Option<u32>,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Rank {
    unsynced: bool,
    uncertain: bool,
    different_version: bool,
    excess_ms: u32,
    line_only: bool,
    different_credits: bool,
    distance_ms: u32,
    id: u64,
}

impl Recording {
    fn matches(&self, title: &str, singer: &str) -> bool {
        norm(&search_title(title)) == self.title
            && (self.lead.is_empty() || norm(lead_artist(singer)) == self.lead)
            && (!remix(&norm(&track_name(title))) || remix(&self.version))
    }

    fn candidate(&self, v: &Value) -> Option<(Rank, LyricsResult)> {
        let candidate_title = v["trackName"].as_str()?;
        let singer = v["artistName"].as_str()?;
        if !self.matches(candidate_title, singer) {
            return None;
        }
        let different_version = norm(&track_name(candidate_title)) != self.version;
        let len = v["duration"].as_f64().filter(|l| *l > 0.);
        let delta = self
            .duration
            .zip(len)
            .map(|(d, l)| (l - f64::from(d)).abs());
        if self.lead.is_empty() && !delta.is_some_and(|d| d <= 1.) {
            return None;
        }
        let lrc = v["syncedLyrics"]
            .as_str()
            .filter(|s| s.len() <= 256 * 1024 && timed_lines(s).next().is_some());
        // A live edit or a different intro can have exactly the same title.
        // Preserve the words for reading instead of applying an unrelated clock.
        let synced = lrc.filter(|_| {
            (self.duration.is_none() || delta.is_some_and(|d| d <= 5.))
                && (!different_version || delta.is_some_and(|d| d <= 1.))
        });
        let mut plain = v["plainLyrics"].as_str().and_then(full_text);
        if synced.is_none() && plain.is_none() {
            plain = Some(full_text(&plain_text(lrc?))?);
        }
        let word_marks = synced.is_some_and(|s| {
            timed_lines(s).any(|line| {
                let mut text_seen = false;
                let mut marker_seen = false;
                for segment in line.split_inclusive(['>', ']']) {
                    let text = word_tag(segment);
                    if !text.unwrap_or(segment).trim().is_empty() {
                        if marker_seen {
                            return true;
                        }
                        text_seen = true;
                    }
                    marker_seen |= text.is_some() && text_seen;
                }
                false
            })
        });
        let distance_ms = delta.map_or(u32::MAX, |d| (d * 1000.).round() as u32);
        let rank = Rank {
            unsynced: synced.is_none(),
            uncertain: !delta.is_some_and(|d| d <= 1.),
            // Inside rounding error, prefer word timing over a closer line-only
            // copy. Beyond it prefer the closest clock inside the ±5s window.
            excess_ms: distance_ms.saturating_sub(1000),
            line_only: !word_marks,
            different_credits: norm(singer) != self.artist,
            different_version,
            distance_ms,
            id: v["id"].as_u64().unwrap_or(u64::MAX),
        };
        Some((
            rank,
            LyricsResult {
                synced_lyrics: synced.map(str::to_owned),
                plain_lyrics: plain,
                lrc_duration: len,
            },
        ))
    }
}

// Limit both response sizes and elapsed time. Only the lyrics command uses
// these requests, independently of audio resolution and the track catalogue.
async fn body(request: RequestBuilder) -> Option<Vec<u8>> {
    let mut response = request
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > 3 * 1024 * 1024 {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

async fn json(request: RequestBuilder) -> Option<Value> {
    let bytes = body(request.header("Accept", "application/json")).await?;
    serde_json::from_slice(&bytes).ok()
}

fn full_text(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty() && text.len() <= 256 * 1024 && !text.contains('\0')).then(|| text.to_owned())
}

fn yandex_id(track: &Recording, data: &Value) -> Option<u64> {
    data["result"]["tracks"]["results"]
        .as_array()?
        .iter()
        .filter_map(|row| {
            let item = row.get("track").unwrap_or(row);
            let mut title = item["title"].as_str()?.to_owned();
            if let Some(version) = item["version"].as_str() {
                title.push_str(&format!(" ({version})"));
            }
            if item["lyricsAvailable"] == false
                || item["lyricsInfo"]["hasAvailableTextLyrics"] == false
                || !track.matches(&title, item["artists"][0]["name"].as_str()?)
            {
                return None;
            }
            let id = item["id"]
                .as_u64()
                .or_else(|| item["id"].as_str()?.parse().ok())?;
            let distance = track
                .duration
                .zip(item["durationMs"].as_u64())
                .map_or(u64::MAX, |(d, ms)| (u64::from(d) * 1000).abs_diff(ms));
            Some((distance, id))
        })
        .min()
        .map(|(_, id)| id)
}

async fn yandex(track: Recording, query: String) -> Option<String> {
    let result = json(HTTP.get("https://api.music.yandex.net/search").query(&[
        ("text", query.as_str()),
        ("type", "track"),
        ("page", "0"),
    ]))
    .await?;
    let id = yandex_id(&track, &result)?;
    let data = json(HTTP.get(format!(
        "https://api.music.yandex.net/tracks/{id}/supplement"
    )))
    .await?;
    let lyrics = &data["result"]["lyrics"];
    if lyrics["hasRights"] != true {
        return None;
    }
    // The sibling "lyrics" field is a short preview, never use it for timing.
    full_text(lyrics["fullLyrics"].as_str()?)
}

fn genius_text(html: &str) -> Option<String> {
    let page = Html::parse_document(html);
    let selector = Selector::parse("[data-lyrics-container=true]").ok()?;
    let mut text = String::new();
    for section in page.select(&selector) {
        for node in section.descendants() {
            if node
                .ancestors()
                .take_while(|n| n.id() != section.id())
                .any(|n| {
                    n.value().as_element().is_some_and(|el| {
                        matches!(el.name(), "script" | "style" | "button" | "h1" | "h2")
                            || el.attr("data-exclude-from-selection").is_some()
                            || el.attr("aria-hidden") == Some("true")
                    })
                })
            {
                continue;
            }
            if let Some(words) = node.value().as_text() {
                text.push_str(words);
            } else if node
                .value()
                .as_element()
                .is_some_and(|el| el.name() == "br")
            {
                text.push('\n');
            }
        }
        text.push('\n');
    }
    full_text(&text)
}

async fn genius(track: Recording, query: String, token: String) -> Option<String> {
    let result = json(
        HTTP.get("https://api.genius.com/search")
            .bearer_auth(token)
            .query(&[("q", query)]),
    )
    .await?;
    let song = result["response"]["hits"]
        .as_array()?
        .iter()
        .map(|hit| &hit["result"])
        .find(|song| {
            song["lyrics_state"] == "complete"
                && track.matches(
                    song["title"].as_str().unwrap_or_default(),
                    song["primary_artist"]["name"].as_str().unwrap_or_default(),
                )
        })?;
    let url = reqwest::Url::parse(song["url"].as_str()?).ok()?;
    if url.scheme() != "https"
        || url.host_str() != Some("genius.com")
        || !url.path().ends_with("-lyrics")
    {
        return None;
    }
    let html = body(HTTP.get(url)).await?;
    genius_text(std::str::from_utf8(&html).ok()?)
}

fn musixmatch_text(data: &Value) -> Option<String> {
    let lyrics = &data["message"]["body"]["lyrics"];
    if data["message"]["header"]["status_code"] != 200
        || lyrics["restricted"] != 0
        || lyrics["instrumental"] == 1
        || lyrics["lyrics_body_percentage"]
            .as_u64()
            .is_some_and(|p| p < 100)
    {
        return None;
    }
    let text = lyrics["lyrics_body"].as_str()?;
    if text.contains("*******") || text.contains("This Lyrics is NOT for Commercial use") {
        return None;
    }
    full_text(text)
}

async fn musixmatch(
    track: Recording,
    artist: String,
    title: String,
    key: String,
) -> Option<String> {
    let found = json(
        HTTP.get("https://api.musixmatch.com/ws/1.1/matcher.track.get")
            .query(&[("q_artist", &artist), ("q_track", &title), ("apikey", &key)]),
    )
    .await?;
    let hit = &found["message"]["body"]["track"];
    if !track.matches(hit["track_name"].as_str()?, hit["artist_name"].as_str()?) {
        return None;
    }
    let id = hit["track_id"].as_u64()?.to_string();
    let result = json(
        HTTP.get("https://api.musixmatch.com/ws/1.1/track.lyrics.get")
            .query(&[("track_id", &id), ("apikey", &key)]),
    )
    .await?;
    musixmatch_text(&result)
}

pub(super) async fn find(artist: &str, title: &str, duration: Option<u32>) -> LyricsResult {
    let duration = duration.filter(|d| *d > 0);
    let mut artist = artist.trim();
    if norm(artist) == "неизвестный исполнитель" {
        artist = "";
    }
    let mut name = title.trim();
    if let Some((prefix, rest)) = name.split_once(" - ") {
        if artist.is_empty()
            || norm(prefix) == norm(artist)
            || norm(prefix) == norm(lead_artist(artist))
        {
            if artist.is_empty() {
                artist = prefix.trim();
            }
            name = rest.trim();
        }
    }
    let short = search_title(name);
    let lead = lead_artist(artist);
    let track = Recording {
        artist: norm(artist),
        lead: norm(lead),
        title: norm(&short),
        version: norm(&track_name(name)),
        duration,
    };
    if track.title.is_empty() || (track.lead.is_empty() && duration.is_none()) {
        return LyricsResult::default();
    }

    let mut urls = Vec::new();
    if !track.lead.is_empty() {
        let direct = |a: &str, t: &str| {
            let mut url = format!(
                "https://lrclib.net/api/get?artist_name={}&track_name={}",
                encode(a),
                encode(t)
            );
            if let Some(d) = duration.filter(|d| *d <= 3600) {
                url.push_str(&format!("&duration={d}"));
            }
            url
        };
        // First ask LRCLIB for the cleaned recording; broader search then
        // finds alternate artist credits and original versions if needed.
        urls.push(direct(lead, &short));
        urls.push(format!(
            "https://lrclib.net/api/search?q={}",
            encode(&format!("{lead} {short}"))
        ));
        if lead != artist || short != name {
            urls.push(direct(artist, name));
        }
    }
    urls.push(format!(
        "https://lrclib.net/api/search?track_name={}",
        encode(&short)
    ));
    let mut requests = tokio::task::JoinSet::new();
    for (i, url) in urls.into_iter().enumerate() {
        requests.spawn(async move {
            // Let the catalog answer first. Dropping the set cancels remaining requests.
            if i > 0 {
                tokio::time::sleep(Duration::from_millis(i as u64 * 280)).await;
            }
            json(HTTP.get(url).header(
                "User-Agent",
                concat!("INTERPLAY/", env!("CARGO_PKG_VERSION")),
            ))
            .await
        });
    }
    let mut best: Option<(Rank, LyricsResult)> = None;
    let mut deadline = Instant::now() + Duration::from_millis(3650);
    while let Ok(Some(result)) = tokio::time::timeout_at(deadline, requests.join_next()).await {
        let Ok(Some(data)) = result else { continue };
        let items = data
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(&data));
        for candidate in items.iter().filter_map(|v| track.candidate(v)) {
            if best.as_ref().is_none_or(|(rank, _)| candidate.0 < *rank) {
                best = Some(candidate);
            }
        }
        if let Some((rank, _)) = &best {
            if !rank.unsynced && !rank.uncertain {
                if !rank.line_only && !rank.different_credits && !rank.different_version {
                    break;
                }
                deadline = deadline.min(Instant::now() + Duration::from_millis(650));
            }
        }
    }
    drop(requests);
    if let Some((_, lyrics)) = best {
        return lyrics;
    }
    if track.lead.is_empty() {
        return LyricsResult::default();
    }

    // Alternate services only run on a catalogue miss. Never ship a shared
    // account key in the application or send a key to another provider.
    let mut reserve = tokio::task::JoinSet::new();
    let query = format!("{lead} {short}");
    reserve.spawn(yandex(track.clone(), query.clone()));
    if let Some(token) = std::env::var("GENIUS_ACCESS_TOKEN")
        .ok()
        .filter(|s| !s.trim().is_empty())
    {
        reserve.spawn(genius(track.clone(), query, token));
    }
    if let Some(key) = std::env::var("MUSIXMATCH_API_KEY")
        .ok()
        .filter(|s| !s.trim().is_empty())
    {
        reserve.spawn(musixmatch(track, lead.to_owned(), short, key));
    }
    let deadline = Instant::now() + Duration::from_secs(4);
    while let Ok(Some(result)) = tokio::time::timeout_at(deadline, reserve.join_next()).await {
        if let Ok(Some(text)) = result {
            return LyricsResult {
                plain_lyrics: Some(text),
                ..Default::default()
            };
        }
    }
    LyricsResult::default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn recording() -> Recording {
        Recording {
            artist: "artist".into(),
            lead: "artist".into(),
            title: "первая строка".into(),
            version: "первая строка".into(),
            duration: Some(180),
        }
    }

    fn entry() -> Value {
        json!({
            "trackName": "Первая строка (feat. Guest)",
            "artistName": "Artist",
            "duration": 180.4,
            "syncedLyrics": "[offset:+150]\n[00:02.30]<00:02.350>Раз <00:02.83>два<00:03.8>",
        })
    }

    #[test]
    fn choose_real_word_marks_over_equal_length_line_or_markup() {
        let track = recording();
        let mut v = entry();
        let words = track.candidate(&v).unwrap().0;
        v["syncedLyrics"] = json!("<00:02.30>Раз <00:02.83>два");
        assert!(!track.candidate(&v).unwrap().0.line_only);
        assert_eq!(plain_text(v["syncedLyrics"].as_str().unwrap()), "Раз два");
        v["syncedLyrics"] = json!("[00:02.30]Раз [00:02.83]два[00:03.8]");
        assert!(!track.candidate(&v).unwrap().0.line_only);
        assert_eq!(plain_text(v["syncedLyrics"].as_str().unwrap()), "Раз два");
        v["duration"] = json!(180);
        v["syncedLyrics"] = json!("[00:02.30]<b>Раз два</b>");
        assert!(words < track.candidate(&v).unwrap().0);
        v["syncedLyrics"] = json!("[ar:Artist]\n[00:65.12]oops\n[00:01.00]");
        assert!(track.candidate(&v).is_none());
    }

    #[test]
    fn accepts_five_second_window_and_prefers_closest_valid_clock() {
        let track = recording();
        let mut v = entry();
        let near = track.candidate(&v).unwrap().0;
        v["duration"] = json!(175);
        let (edge, result) = track.candidate(&v).unwrap();
        assert!(result.synced_lyrics.is_some());
        assert!(near < edge);
        v["duration"] = json!(185);
        assert!(track.candidate(&v).unwrap().1.synced_lyrics.is_some());
        v["duration"] = json!(183.3);
        assert!(track.candidate(&v).unwrap().0 < edge);
    }

    #[test]
    fn mismatched_duration_keeps_words_without_timing() {
        let track = recording();
        let mut v = entry();
        v["duration"] = json!(174.9);
        let (_, text) = track.candidate(&v).unwrap();
        assert_eq!(text.plain_lyrics.as_deref(), Some("Раз два"));
        assert!(text.synced_lyrics.is_none());
        v["plainLyrics"] = json!("Один, два");
        assert_eq!(
            track.candidate(&v).unwrap().1.plain_lyrics.as_deref(),
            Some("Один, два")
        );
    }

    #[test]
    fn cleans_nested_and_inline_credits_with_separate_remix_identity() {
        assert_eq!(
            search_title("Song ((feat. Guest)) [Remix] prod. by X"),
            "Song"
        );
        assert_eq!(search_title("Song (prod. by X) (Live)"), "Song (Live)");
        assert_eq!(search_title("Song [DJ Remix] [] (Official Audio)"), "Song");
        assert_eq!(search_title("Song - PROD BY X"), "Song");
        assert_eq!(search_title("Song ft. Guest"), "Song");
        assert_eq!(track_name("Song [Remix] (feat. Guest)"), "Song (Remix)");
        let mut track = recording();
        track.version = "первая строка remix".into();
        let mut value = entry();
        assert!(track.candidate(&value).unwrap().1.synced_lyrics.is_some());
        value["duration"] = json!(184);
        assert!(track.candidate(&value).unwrap().1.synced_lyrics.is_none());
    }

    #[test]
    fn yandex_selects_matching_artist_and_recording_with_lyrics() {
        let data = json!({"result":{"tracks":{"results":[
            {"id":1,"title":"Первая строка","artists":[{"name":"Someone"}],"durationMs":180000},
            {"id":2,"title":"Первая строка","artists":[{"name":"Artist"}],"durationMs":160000},
            {"id":3,"title":"Первая строка","artists":[{"name":"Artist"}],"durationMs":180000,"lyricsAvailable":false},
            {"track":{"id":"4","title":"Первая строка","artists":[{"name":"Artist"}],"durationMs":179800}}
        ]}}});
        assert_eq!(yandex_id(&recording(), &data), Some(4));
    }

    #[test]
    fn fallback_ignores_annotations_and_restricted_previews() {
        let page = r#"<div data-lyrics-container="true"><div data-exclude-from-selection="true">Header</div>Раз <a>два</a><br/>Три</div>"#;
        assert_eq!(genius_text(page).as_deref(), Some("Раз два\nТри"));
        assert!(genius_text("<p>Unavailable</p>").is_none());
        let mut data = json!({"message":{"header":{"status_code":200},"body":{"lyrics":{
            "restricted":0, "lyrics_body":"One\nTwo"
        }}}});
        assert_eq!(musixmatch_text(&data).as_deref(), Some("One\nTwo"));
        data["message"]["body"]["lyrics"]["lyrics_body_percentage"] = json!(30);
        assert!(musixmatch_text(&data).is_none());
        data["message"]["body"]["lyrics"]["lyrics_body_percentage"] = json!(100);
        data["message"]["body"]["lyrics"]["restricted"] = json!(1);
        assert!(musixmatch_text(&data).is_none());
    }

    #[test]
    fn do_not_confuse_versions_or_similar_artist_names() {
        let track = recording();
        let mut v = entry();
        v["artistName"] = json!("Artist Junior");
        assert!(track.candidate(&v).is_none());
        v["artistName"] = json!("Artist, Guest");
        assert!(track.candidate(&v).is_some());
        v["trackName"] = json!("Первая строка (feat. Guest) (Live)");
        assert!(track.candidate(&v).is_none());
        v["trackName"] = json!("Первая строка (Remix) [prod. Someone]");
        assert!(track.candidate(&v).is_none());
    }

    #[test]
    fn remaster_search_uses_base_title_but_requires_matching_clock() {
        assert_eq!(search_title("Song (feat. Guest) [2011 Remaster]"), "Song");
        assert_eq!(search_title("Song (Live) [Remaster]"), "Song (Live)");
        assert_eq!(lead_artist("Artist (feat. Guest)"), "Artist");
        let mut track = recording();
        track.version = "первая строка remastered".into();
        let mut v = entry();
        assert!(track.candidate(&v).unwrap().1.synced_lyrics.is_some());
        v["duration"] = json!(181.8);
        assert!(track.candidate(&v).unwrap().1.synced_lyrics.is_none());
        v["duration"] = Value::Null;
        assert!(track.candidate(&v).unwrap().1.synced_lyrics.is_none());
    }

    #[test]
    fn unknown_artist_requires_accurate_duration() {
        let mut track = recording();
        track.lead.clear();
        assert!(track.candidate(&entry()).is_some());
        track.duration = None;
        assert!(track.candidate(&entry()).is_none());
    }
}
