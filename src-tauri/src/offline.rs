use base64::prelude::*;
use ring::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Manager};

#[path = "embedded_lyrics.rs"]
mod id3;

const LIMIT: u64 = 128 * 1024 * 1024;
const STORAGE: &str = "Не удалось записать файл. Проверьте свободное место";
const FORMAT: &str = "Нет поддерживаемого аудиофайла";
const SIZE: &str = "Максимальный размер трека — 128 МБ";
const NETWORK: &str = "Не удалось скачать трек";

#[derive(Serialize, Deserialize)]
pub struct Entry {
    id: String,
    title: String,
    author: String,
    duration: u32,
    cover: Option<String>,
    imported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    size: u64,
    #[serde(skip_deserializing)]
    path: String,
}

fn library(app: &AppHandle) -> Result<PathBuf, &'static str> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| STORAGE)?
        .join("downloads/music");
    fs::create_dir_all(&dir).map_err(|_| STORAGE)?;
    Ok(dir)
}

fn valid_key(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn partial(dir: &Path, job: &str) -> Result<PathBuf, &'static str> {
    if !valid_key(job, 32) {
        return Err(FORMAT);
    }
    Ok(dir.join(format!("{job}.part")))
}

fn extension(bytes: &[u8]) -> Result<&'static str, &'static str> {
    match bytes {
        [b'f', b'L', b'a', b'C', ..] => Ok("flac"),
        [b'O', b'g', b'g', b'S', ..] => Ok("ogg"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'A',
            b'V',
            b'E',
            ..,
        ] => Ok("wav"),
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => Ok("m4a"),
        [0xff, b, ..] if b & 0xf6 == 0xf0 => Ok("aac"),
        [b'I', b'D', b'3', ..] => Ok("mp3"),
        [0xff, b, ..] if b & 0xe0 == 0xe0 => Ok("mp3"),
        _ => Err(FORMAT),
    }
}

fn audio_path(dir: &Path, id: &str) -> Result<PathBuf, &'static str> {
    let (key, ext) = id.split_once('.').ok_or(FORMAT)?;
    if !valid_key(key, 64) || !matches!(ext, "mp3" | "m4a" | "aac" | "flac" | "wav" | "ogg") {
        return Err(FORMAT);
    }
    Ok(dir.join(id))
}

#[tauri::command]
pub async fn embedded_lyrics(app: AppHandle, id: String) -> Option<String> {
    if !id.ends_with(".mp3") {
        return None;
    }
    let path = audio_path(&library(&app).ok()?, &id).ok()?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = File::open(path).ok()?;
        let size = file.metadata().ok()?.len();
        if size > LIMIT {
            return None;
        }
        id3::read(file, size)
    })
    .await
    .ok()?
}

#[tauri::command]
pub async fn offline_list(app: AppHandle) -> Result<Vec<Entry>, &'static str> {
    let dir = library(&app)?;
    tauri::async_runtime::spawn_blocking(move || read_library(&dir))
        .await
        .map_err(|_| STORAGE)?
}

fn read_library(dir: &Path) -> Result<Vec<Entry>, &'static str> {
    let mut tracks = Vec::new();
    for file in fs::read_dir(dir).map_err(|_| STORAGE)?.flatten() {
        let path = file.path();
        if path
            .extension()
            .is_some_and(|ext| ext == "part" || ext == "tmp")
        {
            if file
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|d| d > Duration::from_secs(86400))
            {
                let _ = fs::remove_file(path);
            }
            continue;
        }
        if !path.extension().is_some_and(|e| e == "json") {
            continue;
        }
        let Some(mut item) = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Entry>(&b).ok())
        else {
            continue;
        };
        let Ok(audio) = audio_path(dir, &item.id) else {
            continue;
        };
        if audio.with_extension("json") != path {
            continue;
        }
        let Ok(metadata) = audio.metadata() else {
            continue;
        };
        if metadata.len() != item.size {
            continue;
        }
        // Reuse the validated file metadata for sorting instead of performing
        // a second filesystem metadata call per library track.
        item.path = audio.to_string_lossy().into_owned();
        tracks.push((std::cmp::Reverse(metadata.modified().ok()), item));
    }
    tracks.sort_by_key(|(modified, _)| *modified);
    Ok(tracks.into_iter().map(|(_, item)| item).collect())
}

// Transfer one selected file in bounded chunks, never accept paths from the WebView.
#[tauri::command]
pub async fn offline_append(
    app: AppHandle,
    job: String,
    offset: u64,
    chunk: String,
) -> Result<(), &'static str> {
    append_chunk(&library(&app)?, &job, offset, &chunk)
}

fn append_chunk(dir: &Path, job: &str, offset: u64, chunk: &str) -> Result<(), &'static str> {
    if chunk.len() > 1024 * 1024 {
        return Err(SIZE);
    }
    let bytes = BASE64_STANDARD.decode(chunk).map_err(|_| FORMAT)?;
    if offset.saturating_add(bytes.len() as u64) > LIMIT {
        return Err(SIZE);
    }
    let mut file = OpenOptions::new()
        .append(true)
        .create_new(offset == 0)
        .open(partial(dir, job)?)
        .map_err(|_| STORAGE)?;
    if file.metadata().map_err(|_| STORAGE)?.len() != offset {
        return Err(STORAGE);
    }
    file.write_all(&bytes).map_err(|_| STORAGE)
}

#[tauri::command]
pub async fn offline_cancel(app: AppHandle, job: String) -> Result<(), &'static str> {
    if let Some(tx) = TRANSFERS.lock().map_err(|_| NETWORK)?.remove(&job) {
        let _ = tx.send(());
    }
    let _ = fs::remove_file(partial(&library(&app)?, &job)?);
    Ok(())
}

#[tauri::command]
pub async fn offline_chunk(
    app: AppHandle,
    id: String,
    offset: u64,
) -> Result<String, &'static str> {
    let path = audio_path(&library(&app)?, &id)?;
    let mut file = File::open(path).map_err(|_| FORMAT)?;
    let len = file.metadata().map_err(|_| FORMAT)?.len();
    if offset >= len || len > LIMIT {
        return Err(FORMAT);
    }
    file.seek(SeekFrom::Start(offset)).map_err(|_| FORMAT)?;
    let mut bytes = vec![0; (len - offset).min(384 * 1024) as usize];
    file.read_exact(&mut bytes).map_err(|_| FORMAT)?;
    Ok(BASE64_STANDARD.encode(bytes))
}

fn complete_range(value: &str) -> Option<u64> {
    let (end, total) = value.strip_prefix("bytes 0-")?.split_once('/')?;
    let size = total.parse::<u64>().ok()?;
    (end.parse::<u64>().ok()?.checked_add(1)? == size).then_some(size)
}

type Progress = tauri::ipc::Channel<(u64, u64)>;
type Transfers = std::collections::HashMap<String, tokio::sync::oneshot::Sender<()>>;
static TRANSFERS: std::sync::LazyLock<std::sync::Mutex<Transfers>> =
    std::sync::LazyLock::new(Default::default);

#[tauri::command]
pub async fn offline_fetch(
    app: AppHandle,
    job: String,
    url: String,
    progress: tauri::ipc::Channel<(u64, u64)>,
) -> Result<(), &'static str> {
    let dir = library(&app)?;
    let path = partial(&dir, &job)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let mut jobs = TRANSFERS.lock().map_err(|_| NETWORK)?;
        if jobs.contains_key(&job) {
            return Err("Уже загружается");
        }
        jobs.insert(job.clone(), tx);
    }
    let result = tokio::select! {
        _=rx=>Err("Загрузка отменена"),
        result=fetch(&dir,&job,&url,Some(&progress))=>result,
    };
    TRANSFERS.lock().map_err(|_| NETWORK)?.remove(&job);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

async fn bounded(mut response: reqwest::Response, limit: u64) -> Result<Vec<u8>, &'static str> {
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if (data.len() + chunk.len()) as u64 > limit {
            return Err(SIZE);
        }
        data.extend_from_slice(&chunk);
    }
    if data.is_empty() {
        return Err(FORMAT);
    }
    Ok(data)
}

// Some catalog download links serve files to the native client but cannot be
// opened as a streaming media element. Only accept complete MP3s from this host.
#[tauri::command]
pub async fn player_mp3(url: String) -> Result<tauri::ipc::Response, &'static str> {
    let source = reqwest::Url::parse(&url).map_err(|_| FORMAT)?;
    if source.scheme() != "https" || source.host_str() != Some("rus.hitmotop.com")
        || source.port().is_some() || !source.path().ends_with(".mp3")
        || !source.username().is_empty() || source.password().is_some()
    {
        return Err(FORMAT);
    }
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _slot = SLOTS.try_acquire().map_err(|_| NETWORK)?;
    let response = super::HTTP.get(source)
        .timeout(Duration::from_secs(6)).send().await.map_err(|_| NETWORK)?;
    const MAX: u64 = 20 * 1024 * 1024;
    if response.status() != reqwest::StatusCode::OK || response.url().scheme() != "https"
        || response.content_length().is_some_and(|size| size > MAX)
    {
        return Err(NETWORK);
    }
    let bytes = bounded(response, MAX).await?;
    if bytes.len() < 4096 || extension(&bytes)? != "mp3" { return Err(FORMAT); }
    Ok(tauri::ipc::Response::new(bytes))
}

// Only finite, clear audio playlists. Never follow keys, arbitrary hosts or byte ranges.
fn segments(base: &reqwest::Url, text: &str) -> Result<Vec<reqwest::Url>, &'static str> {
    if !text.starts_with("#EXTM3U")
        || !text.lines().any(|l| l.trim() == "#EXT-X-ENDLIST")
        || [
            "#EXT-X-KEY:",
            "#EXT-X-BYTERANGE:",
            "#EXT-X-DISCONTINUITY",
            "#EXT-X-STREAM-INF:",
        ]
        .iter()
        .any(|tag| text.contains(tag))
    {
        return Err("Этот поток недоступен для сохранения");
    }
    let mut urls = Vec::new();
    for line in text.lines().map(str::trim) {
        let path = if let Some(map) = line.strip_prefix("#EXT-X-MAP:") {
            if !urls.is_empty() || map.contains("BYTERANGE") {
                return Err(FORMAT);
            }
            map.split_once("URI=\"")
                .and_then(|(_, v)| v.split('"').next())
                .ok_or(FORMAT)?
        } else if line.is_empty() || line.starts_with('#') {
            continue;
        } else {
            line
        };
        let u = base.join(path).map_err(|_| FORMAT)?;
        let cdn = |url: &reqwest::Url| {
            url.domain()
                .is_some_and(|s| s.ends_with(".soundcloud.cloud") || s.ends_with(".sndcdn.com"))
        };
        if u.scheme() != "https"
            || (u.origin() != base.origin() && !(cdn(base) && cdn(&u)))
            || urls.len() >= 512
        {
            return Err(FORMAT);
        }
        urls.push(u);
    }
    if urls.is_empty() || (text.contains("#EXT-X-MAP:") && urls.len() < 2) {
        return Err(FORMAT);
    }
    Ok(urls)
}

async fn save_playlist(
    response: reqwest::Response,
    path: &Path,
    progress: Option<&Progress>,
) -> Result<(), &'static str> {
    let base = response.url().clone();
    let body = bounded(response, 512 * 1024).await?;
    let urls = segments(&base, std::str::from_utf8(&body).map_err(|_| FORMAT)?)?;
    let mut out = BufWriter::new(File::create_new(path).map_err(|_| STORAGE)?);
    let mut size = 0u64;
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| NETWORK)?;
    let mut format = "";
    let mut count = 0;
    for group in urls.chunks(4) {
        let mut tasks = tokio::task::JoinSet::new();
        for (index, url) in group.iter().cloned().enumerate() {
            let client = client.clone();
            tasks.spawn(async move {
                let mut last = NETWORK;
                for _ in 0..2 {
                    let Ok(r) = client
                        .get(url.clone())
                        .timeout(Duration::from_secs(12))
                        .send()
                        .await
                    else {
                        continue;
                    };
                    if r.status() != reqwest::StatusCode::OK || r.url().scheme() != "https" {
                        break;
                    }
                    match bounded(r, 8 * 1024 * 1024).await {
                        Ok(bytes) => return Ok((index, bytes)),
                        Err(err) => last = err,
                    }
                }
                Err(last)
            });
        }
        let mut ordered = vec![Vec::new(); group.len()];
        while let Some(result) = tasks.join_next().await {
            let (index, bytes) = result.map_err(|_| NETWORK)??;
            ordered[index] = bytes;
        }
        for bytes in ordered {
            if size == 0 {
                format = extension(&bytes)?;
            } else if format == "m4a" {
                if !bytes.windows(4).take(4096).any(|s| s == b"moof")
                    || !bytes.windows(4).take(65536).any(|s| s == b"mdat")
                {
                    return Err(FORMAT);
                }
            } else if extension(&bytes)? != format {
                return Err(FORMAT);
            }
            size += bytes.len() as u64;
            if size > LIMIT {
                return Err(SIZE);
            }
            out.write_all(&bytes).map_err(|_| STORAGE)?;
            count += 1;
            if let Some(ch) = progress {
                let _ = ch.send((count, urls.len() as u64));
            }
        }
    }
    out.flush().map_err(|_| STORAGE)
}

async fn fetch(
    dir: &Path,
    job: &str,
    url: &str,
    progress: Option<&Progress>,
) -> Result<(), &'static str> {
    let url = reqwest::Url::parse(url).map_err(|_| FORMAT)?;
    if url.scheme() != "https"
        || url
            .domain()
            .is_none_or(|d| !d.contains('.') || d.ends_with(".localhost"))
    {
        return Err(FORMAT);
    }
    let mut res = tokio::time::timeout(
        Duration::from_secs(5),
        super::HTTP
            .get(url)
            .header(
                reqwest::header::ACCEPT,
                "audio/*, application/octet-stream, */*;q=0.1",
            )
            .header(reqwest::header::ACCEPT_ENCODING, "identity")
            .timeout(Duration::from_secs(80))
            .send(),
    )
    .await
    .map_err(|_| "Сервер не ответил вовремя")?
    .map_err(|e| {
        if e.is_timeout() {
            "Сервер не ответил вовремя"
        } else {
            NETWORK
        }
    })?;
    if res.url().scheme() != "https" {
        return Err(NETWORK);
    }
    let expected = match res.status() {
        reqwest::StatusCode::OK => res.content_length(),
        reqwest::StatusCode::PARTIAL_CONTENT => Some(
            res.headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(complete_range)
                .ok_or("Источник вернул только фрагмент трека")?,
        ),
        reqwest::StatusCode::FORBIDDEN | reqwest::StatusCode::UNAUTHORIZED => {
            return Err("Источник отклонил скачивание");
        }
        _ => return Err(NETWORK),
    };
    if expected.is_some_and(|n| n > LIMIT) {
        return Err(SIZE);
    }
    let path = partial(dir, job)?;
    if res.url().path().ends_with(".m3u8")
        || res
            .headers()
            .get("content-type")
            .and_then(|h| h.to_str().ok())
            .is_some_and(|v| v.to_lowercase().contains("mpegurl"))
    {
        return tokio::time::timeout(Duration::from_secs(90), save_playlist(res, &path, progress))
            .await
            .map_err(|_| NETWORK)?;
    }
    let mut file =
        BufWriter::with_capacity(256 * 1024, File::create_new(path).map_err(|_| STORAGE)?);
    let mut size = 0;
    let mut last = 0;
    let mut prefix = Vec::with_capacity(12);
    while let Some(bytes) = res.chunk().await.map_err(|_| NETWORK)? {
        if prefix.len() < 12 {
            prefix.extend_from_slice(&bytes[..bytes.len().min(12 - prefix.len())]);
            if prefix.len() == 12 {
                extension(&prefix)?;
            }
        }
        size += bytes.len() as u64;
        if size > LIMIT {
            return Err(SIZE);
        }
        file.write_all(&bytes).map_err(|_| STORAGE)?;
        if size - last >= 256 * 1024 {
            if let Some(ch) = progress {
                let _ = ch.send((size, expected.unwrap_or(0)));
            }
            last = size;
        }
    }
    if size < 64 || expected.is_some_and(|n| n != size) {
        return Err(FORMAT);
    }
    file.flush().map_err(|_| STORAGE)?;
    Ok(())
}

#[derive(Deserialize)]
pub struct Info {
    title: String,
    author: String,
    duration: u32,
    cover: Option<String>,
    imported: bool,
    #[serde(default)]
    source: Option<String>,
}

fn commit(dir: &Path, job: &str, info: Info) -> Result<Entry, &'static str> {
    let part = partial(dir, job)?;
    let mut f = File::open(&part).map_err(|_| STORAGE)?;
    let size = f.metadata().map_err(|_| STORAGE)?.len();
    if size < 64 || size > LIMIT {
        return Err(FORMAT);
    }
    let mut buf = vec![0; 65536];
    f.read_exact(&mut buf[..12]).map_err(|_| FORMAT)?;
    let ext = extension(&buf[..12])?;
    let mut hash = Context::new(&SHA256);
    hash.update(&[info.imported as u8]);
    if !info.imported {
        hash.update(info.title.as_bytes());
        hash.update(&[0]);
        hash.update(info.author.as_bytes());
    }
    hash.update(&buf[..12]);
    loop {
        let n = f.read(&mut buf).map_err(|_| STORAGE)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    drop(f);
    let key: String = hash
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let id = format!("{key}.{ext}");
    let target = audio_path(dir, &id)?;
    let meta = target.with_extension("json");
    let entry = Entry {
        id,
        title: info.title,
        author: info.author,
        duration: info.duration,
        cover: info.cover.filter(|s| s.starts_with("https://")),
        imported: info.imported,
        source: info.source.filter(|s| {
            !info.imported && matches!(
                s.as_str(), "itunes" | "yandex" | "spotify" | "vk" |
                "soundcloud" | "audius" | "open"
            )
        }),
        size,
        path: target.to_string_lossy().into_owned(),
    };
    let tmp = dir.join(format!("{job}.tmp"));
    if target.exists() && meta.exists() && target.metadata().is_ok_and(|m| m.len() == size) {
        let _ = fs::remove_file(part);
        return Ok(entry);
    }
    fs::write(&tmp, serde_json::to_vec(&entry).map_err(|_| FORMAT)?).map_err(|_| STORAGE)?;
    if meta.exists() {
        fs::remove_file(&meta).map_err(|_| STORAGE)?;
    }
    fs::rename(part, &target).map_err(|_| STORAGE)?;
    if fs::rename(tmp, meta).is_err() {
        let _ = fs::remove_file(target);
        return Err(STORAGE);
    }
    Ok(entry)
}

#[tauri::command]
pub async fn offline_commit(
    app: AppHandle,
    job: String,
    info: Info,
) -> Result<Entry, &'static str> {
    let dir = library(&app)?;
    tauri::async_runtime::spawn_blocking(move || commit(&dir, &job, info))
        .await
        .map_err(|_| STORAGE)?
}

#[tauri::command]
pub async fn offline_remove(app: AppHandle, id: String) -> Result<(), &'static str> {
    let audio = audio_path(&library(&app)?, &id)?;
    fs::remove_file(&audio).map_err(|_| "Не удалось удалить копию")?;
    let _ = fs::remove_file(audio.with_extension("json"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finite_audio_only() {
        let base = reqwest::Url::parse("https://media.example/test/index.m3u8").unwrap();
        let manifest =
            "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\nfirst.m4s\nsecond.m4s\n#EXT-X-ENDLIST";
        let urls = segments(&base, manifest).unwrap();
        assert_eq!(urls.len(), 3);
        assert_eq!(urls[1].path(), "/test/first.m4s");
        for bad in [
            "https://other.example/a",
            "http://media.example/a",
            "#EXT-X-KEY:METHOD=AES-128",
            "#EXT-X-BYTERANGE:123",
        ] {
            assert!(segments(&base, &manifest.replace("first.m4s", bad)).is_err());
        }
        assert!(segments(&base, manifest.trim_end_matches("#EXT-X-ENDLIST")).is_err());
    }

    #[test]
    fn paths_and_formats() {
        assert_eq!(complete_range("bytes 0-3999/4000"), Some(4000));
        assert_eq!(complete_range("bytes 0-3999/8000"), None);
        assert_eq!(complete_range("bytes 4000-7999/8000"), None);
        assert_eq!(complete_range("bytes 0-3999/*"), None);
        let dir = Path::new("music");
        assert!(partial(dir, "../private").is_err());
        assert!(audio_path(dir, "../track.mp3").is_err());
        assert!(audio_path(dir, &format!("{}.exe", "a".repeat(64))).is_err());
        assert!(extension(b"<html>Error").is_err());
        assert!(extension(b"#EXTM3U").is_err());
        assert_eq!(extension(b"ID3").unwrap(), "mp3");
        assert_eq!(extension(b"RIFF1234WAVE").unwrap(), "wav");
        assert_eq!(extension(b"1234ftypM4A ").unwrap(), "m4a");
        assert_eq!(extension(b"fLaC").unwrap(), "flac");
        assert_eq!(extension(b"OggS").unwrap(), "ogg");
    }
    #[test]
    fn imported_copies_reuse_content_but_distinguish_recordings() {
        let dir = std::env::temp_dir().join(format!("interplay-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let job = "b".repeat(32);
        let save = |byte: u8| {
            let mut data = [byte; 512];
            data[..3].copy_from_slice(b"ID3");
            append_chunk(&dir, &job, 0, &BASE64_STANDARD.encode(&data[..256])).unwrap();
            assert!(append_chunk(&dir, &job, 125, "AAAA").is_err());
            append_chunk(&dir, &job, 256, &BASE64_STANDARD.encode(&data[256..])).unwrap();
            commit(
                &dir,
                &job,
                Info {
                    title: "Трек".into(),
                    author: "Автор".into(),
                    duration: 3,
                    cover: None,
                    imported: true,
                    source: None,
                },
            )
            .unwrap()
        };
        let a = save(1);
        assert_eq!(a.id, save(1).id);
        let b = save(2);
        assert_ne!(a.id, b.id);
        let timestamp = std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        for (id, modified) in [
            (&a.id, timestamp),
            (&b.id, timestamp + Duration::from_secs(2)),
        ] {
            OpenOptions::new()
                .write(true)
                .open(audio_path(&dir, id).unwrap())
                .unwrap()
                .set_times(fs::FileTimes::new().set_modified(modified))
                .unwrap();
        }
        let sorted = read_library(&dir).unwrap();
        assert_eq!(sorted.len(), 2);
        assert_eq!(sorted[0].id, b.id);
        assert_eq!(sorted[1].id, a.id);
        fs::write(audio_path(&dir, &a.id).unwrap(), b"broken").unwrap();
        let visible = read_library(&dir).unwrap();
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].id, b.id);
        assert_eq!(save(1).id, a.id);
        for item in [a, b] {
            let audio = audio_path(&dir, &item.id).unwrap();
            let json = audio.with_extension("json");
            let restored: Entry = serde_json::from_slice(&fs::read(&json).unwrap()).unwrap();
            assert_eq!(restored.id, item.id);
            assert_eq!(restored.size, 512);
            fs::remove_file(audio).unwrap();
            fs::remove_file(json).unwrap();
        }
        fs::remove_dir(dir).unwrap();
    }
}

#[cfg(test)]
#[test]
#[ignore = "Live catalogue and offline storage integration"]
fn live_offline_probe() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let q = "onda andar credits song";
            let url = super::resolve_audio_inner("", q, true, &[], 137, Some(("ONDA ANDAR", "credits song")))
                .await
                .expect("playable match");
            let dir = std::env::temp_dir().join(format!("interplay-probe-{}", std::process::id()));
            fs::create_dir(&dir).unwrap();
            let job = "e".repeat(32);
            let start = std::time::Instant::now();
            println!("HLS {}", url.contains(".m3u8"));
            fetch(&dir, &job, &url, None).await.unwrap();
            let entry = commit(
                &dir,
                &job,
                Info {
                    title: "credits song".into(),
                    author: "ONDA ANDAR".into(),
                    duration: 137,
                    cover: None,
                    imported: false,
                    source: Some("soundcloud".into()),
                },
            )
            .unwrap();
            assert_eq!(read_library(&dir).unwrap()[0].id, entry.id);
            println!("{} bytes {:?} {}", entry.size, start.elapsed(), entry.path);
            assert!(entry.size > 500000);
            fs::remove_file(&entry.path).unwrap();
            fs::remove_file(dir.join(format!("{}.json", entry.id.split('.').next().unwrap())))
                .unwrap();
            fs::remove_dir(dir).unwrap();
        })
}
