#[cfg(windows)]
use serde_json::{Value, json};

#[cfg(windows)]
fn presence(
    title: String,
    artist: String,
    cover: Option<String>,
    album: Option<String>,
    start: Option<u64>,
    end: Option<u64>,
) -> Result<(), String> {
    const APP_ID: &str = "1583909988512960725";
    use std::{
        fs::{File, OpenOptions},
        io::{Read, Write},
        sync::Mutex,
    };
    static PIPE: Mutex<Option<File>> = Mutex::new(None);
    fn packet(pipe: &mut File, op: u32, body: Value) -> Result<Value, String> {
        let data = body.to_string();
        let mut frame = op.to_le_bytes().to_vec();
        frame.extend((data.len() as u32).to_le_bytes());
        frame.extend(data.as_bytes());
        pipe.write_all(&frame).map_err(|e| e.to_string())?;
        let mut header = [0; 8];
        pipe.read_exact(&mut header).map_err(|e| e.to_string())?;
        let size = u32::from_le_bytes(header[4..].try_into().unwrap());
        if size > 65536 {
            return Err("Некорректный ответ Discord".into());
        }
        let mut bytes = vec![0; size as usize];
        pipe.read_exact(&mut bytes).map_err(|e| e.to_string())?;
        let response: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        if response["evt"] == "ERROR" || header[0] == 2 {
            return Err("Discord отклонил запрос".into());
        }
        Ok(response)
    }
    let mut slot = PIPE.lock().map_err(|_| "Ошибка Discord")?;
    if title.is_empty() {
        *slot = None;
        return Ok(());
    }
    if slot.is_none() {
        let mut pipe = (0..10)
            .find_map(|i| {
                OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(format!(r"\\.\pipe\discord-ipc-{i}"))
                    .ok()
            })
            .ok_or("Запустите Discord на компьютере")?;
        let reply = packet(&mut pipe, 0, json!({"v":1,"client_id":APP_ID}))?;
        if reply["evt"] != "READY" {
            return Err("Нет соединения с Discord".into());
        }
        *slot = Some(pipe);
    }
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_string();
    let mut activity = json!({"type":2,"details":title,"state":artist,"status_display_type":1});
    if let (Some(a), Some(b)) = (start, end) {
        if a < b {
            activity["timestamps"] = json!({"start":a,"end":b});
        }
    }
    if let Some(url) = cover.filter(|u| u.starts_with("https://") && u.len() <= 2048) {
        activity["assets"] = json!({"large_image":url});
        if let Some(name) = album.as_deref().map(str::trim) {
            if !name.is_empty() && name.to_lowercase() != title.trim().to_lowercase() {
                activity["assets"]["large_text"] = json!(name);
            }
        }
    }
    let pipe = slot.as_mut().unwrap();
    let send = |pipe: &mut File, activity: &Value, suffix: &str| {
        packet(
            pipe,
            1,
            json!({"cmd":"SET_ACTIVITY","nonce":format!("{nonce}{suffix}"),"args":{"pid":std::process::id(),"activity":activity}}),
        )
    };
    let mut result = send(pipe, &activity, "");
    // Older clients can reject external artwork. Retain the track and timer.
    if matches!(&result, Err(e) if e == "Discord отклонил запрос") {
        if let Some(fields) = activity.as_object_mut() {
            fields.remove("assets");
            fields.remove("status_display_type");
        }
        result = send(pipe, &activity, "-plain");
    }
    if result.is_err() {
        *slot = None
    }
    result.map(|_| ())
}

#[tauri::command]
pub async fn discord_presence(
    title: String,
    artist: String,
    cover: Option<String>,
    album: Option<String>,
    start: Option<u64>,
    end: Option<u64>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            presence(title, artist, cover, album, start, end)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (title, artist, cover, album, start, end);
        Err("Discord доступен в Windows".into())
    }
}
