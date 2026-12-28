use ring::{digest, signature};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    time::Duration,
};
use tauri::Manager;

const REPO: &str = "ryuuasu/interplay-releases";
const PLATFORM: &str = std::env::consts::OS;
const INVALID: &str = "Не удалось проверить подлинность обновления.";
const NETWORK: &str = "Не удалось связаться с GitHub. Попробуйте позже.";
const SAVE: &str = "Не удалось сохранить установщик. Проверьте свободное место.";
const KEY: &str = include_str!("update-public.key.txt");

#[derive(Deserialize)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Serialize, Deserialize)]
pub struct Release {
    version: String,
    platform: String,
    features: Vec<String>,
    fixes: Vec<String>,
    size: u64,
    sha256: String,
}

fn hex(s: &str) -> Result<Vec<u8>, &'static str> {
    if !s.is_ascii() || s.len() % 2 != 0 {
        return Err(INVALID);
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| INVALID))
        .collect()
}

fn numbers(v: &str) -> Result<[u32; 3], &'static str> {
    let mut parts = v.split('.');
    let mut result = [0; 3];
    for n in &mut result {
        let p = parts.next().ok_or(INVALID)?;
        *n = p.parse().map_err(|_| INVALID)?;
        if p != n.to_string() {
            return Err(INVALID);
        }
    }
    if parts.next().is_some() {
        return Err(INVALID);
    }
    Ok(result)
}

#[tauri::command]
pub async fn check_update() -> Result<Option<Release>, &'static str> {
    if !matches!(PLATFORM, "android" | "windows" | "ios") {
        return Ok(None);
    }
    let url = format!("https://raw.githubusercontent.com/{REPO}/main/{PLATFORM}.json");
    let mut res = super::HTTP.get(url).send().await.map_err(|_| NETWORK)?;
    if res.status() == 404 {
        return Ok(None);
    }
    if !res.status().is_success() {
        return Err(NETWORK);
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| NETWORK)? {
        if data.len() + chunk.len() > 65536 {
            return Err(INVALID);
        }
        data.extend_from_slice(&chunk);
    }
    let e: Envelope = serde_json::from_slice(&data).map_err(|_| INVALID)?;
    signature::UnparsedPublicKey::new(&signature::ED25519, hex(KEY.trim())?)
        .verify(e.payload.as_bytes(), &hex(&e.signature)?)
        .map_err(|_| INVALID)?;
    let r: Release = serde_json::from_str(&e.payload).map_err(|_| INVALID)?;
    if r.platform != PLATFORM || !(1..=536870912).contains(&r.size) || hex(&r.sha256)?.len() != 32 {
        return Err(INVALID);
    }
    Ok((numbers(&r.version)? > numbers(env!("CARGO_PKG_VERSION"))?).then_some(r))
}

fn cached_package(path: &std::path::Path, release: &Release) -> std::io::Result<bool> {
    let mut input = fs::File::open(path)?;
    if input.metadata()?.len() != release.size {
        return Ok(false);
    }
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut buf = vec![0; 65536];
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(hash.finish().as_ref() == hex(&release.sha256).unwrap_or_default().as_slice())
}

#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    version: String,
    download_only: bool,
) -> Result<(), &'static str> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.try_lock().map_err(|_| "Обновление уже загружается.")?;
    let ext = match PLATFORM {
        "windows" => "exe",
        "android" => "apk",
        "ios" => "ipa",
        _ => return Err("Платформа не поддерживается."),
    };
    let r = check_update()
        .await?
        .filter(|r| r.version == version)
        .ok_or("Версия изменилась. Проверьте обновления ещё раз.")?;
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|_| SAVE)?
        .join("updates");
    fs::create_dir_all(&dir).map_err(|_| SAVE)?;
    let target = dir.join(format!("INTERPLAY.{ext}"));
    let partial = dir.join("download.part");
    let url = format!(
        "https://github.com/{REPO}/releases/download/v{version}-{PLATFORM}/INTERPLAY-{version}.{ext}"
    );
    let result = async {
        if cached_package(&target, &r).unwrap_or(false) {
            return Ok(());
        }
        let mut res = super::HTTP
            .get(url)
            .timeout(Duration::from_secs(600))
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|_| NETWORK)?;
        let mut out = std::io::BufWriter::with_capacity(256 * 1024, fs::File::create(&partial).map_err(|_| SAVE)?);
        let mut hash = digest::Context::new(&digest::SHA256);
        let mut remaining = r.size;
        while let Some(chunk) = res.chunk().await.map_err(|_| NETWORK)? {
            remaining = remaining.checked_sub(chunk.len() as u64).ok_or(INVALID)?;
            hash.update(&chunk);
            out.write_all(&chunk).map_err(|_| SAVE)?;
        }
        if remaining != 0 || hash.finish().as_ref() != hex(&r.sha256)?.as_slice() {
            return Err(INVALID);
        }
        out.flush().map_err(|_| SAVE)?;
        out.get_ref().sync_all().map_err(|_| SAVE)?;
        drop(out);
        fs::rename(&partial, &target).map_err(|_| SAVE)
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result?;
    if download_only {
        return Ok(());
    }
    #[cfg(target_os = "ios")]
    {
        unsafe extern "C" { fn ipx_share_update(path: *const std::ffi::c_char); }
        let path = std::ffi::CString::new(target.to_str().ok_or(SAVE)?).map_err(|_| SAVE)?;
        // The native bridge copies the path before dispatching to UIKit.
        unsafe { ipx_share_update(path.as_ptr()); }
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(target)
            .spawn()
            .map_err(|_| "Не удалось открыть установщик.")?;
        app.exit(0);
    }
    Ok(())
}
