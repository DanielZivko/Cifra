use serde::Serialize;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

static AUDIO_SERVER_PORT: OnceLock<u16> = OnceLock::new();

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheDownloadResult {
    ok: bool,
    cached: bool,
    filename: String,
    size_bytes: u64,
    audio_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveExportResult {
    path: String,
    filename: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OAuthLoopbackResult {
    code: Option<String>,
    state: Option<String>,
    redirect_uri: Option<String>,
    error: Option<String>,
}

fn cache_dir() -> PathBuf {
    let dir = std::env::temp_dir().join("cifra-audio-cache");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn is_valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_audio_filename(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    is_valid_video_id(stem)
        && matches!(ext.to_ascii_lowercase().as_str(), "mp3" | "m4a" | "webm" | "opus")
}

fn mime_for_filename(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "webm" => "audio/webm",
        "opus" => "audio/ogg",
        _ => "application/octet-stream",
    }
}

fn find_cached_file_in(dir: &Path, video_id: &str) -> Option<(String, u64)> {
    for ext in ["mp3", "m4a", "webm", "opus"] {
        let filename = format!("{video_id}.{ext}");
        let full = dir.join(&filename);
        if let Ok(meta) = fs::metadata(&full) {
            if meta.len() > 4096 {
                return Some((filename, meta.len()));
            }
        }
    }
    None
}

fn find_cached_file(video_id: &str) -> Option<(String, u64)> {
    let dir = cache_dir();
    find_cached_file_in(&dir, video_id)
}

fn cleanup_old_cache() {
    let dir = cache_dir();
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, SystemTime)> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            let name = p.file_name()?.to_str()?;
            if !is_valid_audio_filename(name) {
                return None;
            }
            let modified = e.metadata().ok()?.modified().ok()?;
            Some((p, modified))
        })
        .collect();

    files.sort_by(|a, b| b.1.cmp(&a.1));
    let max_age = Duration::from_secs(60 * 60 * 24 * 7);
    let now = SystemTime::now();
    for (idx, (path, mtime)) in files.into_iter().enumerate() {
        let expired = now.duration_since(mtime).map(|d| d > max_age).unwrap_or(false);
        if idx >= 40 || expired {
            let _ = fs::remove_file(path);
        }
    }
}

fn is_executable_file(p: &Path) -> bool {
    fs::metadata(p).map(|m| m.is_file()).unwrap_or(false)
}

fn user_home_dir() -> String {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_default()
}

fn find_yt_dlp() -> Option<PathBuf> {
    let home = user_home_dir();
    let bin_name = if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    let mut candidates = vec![
        PathBuf::from(&home).join(".local/share/youtube-mp3").join(bin_name),
        PathBuf::from("/opt/homebrew/bin/yt-dlp"),
        PathBuf::from("/usr/local/bin/yt-dlp"),
        PathBuf::from(&home).join(".local/bin").join(bin_name),
    ];
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            candidates.push(dir.join(bin_name));
        }
    }
    candidates.into_iter().find(|p| is_executable_file(p))
}

fn find_ffmpeg(app: &AppHandle) -> Option<PathBuf> {
    let home = user_home_dir();
    let bin_name = if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join(bin_name));
        candidates.push(res_dir.join("ffmpeg"));
    }
    candidates.push(PathBuf::from(&home).join(".local/share/youtube-mp3").join(bin_name));
    candidates.push(PathBuf::from("/opt/homebrew/bin/ffmpeg"));
    candidates.push(PathBuf::from("/usr/local/bin/ffmpeg"));
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            candidates.push(dir.join(bin_name));
        }
    }
    candidates.into_iter().find(|p| is_executable_file(p))
}

/// Lightweight zero-dependency localhost HTTP Range server so WKWebView <audio>
/// streams cached MP3 files with instant <5ms seeking (zero tauri:// seek lag!).
fn start_audio_http_server() -> u16 {
    *AUDIO_SERVER_PORT.get_or_init(|| {
        let listener =
            TcpListener::bind("127.0.0.1:0").expect("failed to bind local audio cache server");
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                thread::spawn(move || {
                    handle_http_client(stream);
                });
            }
        });
        port
    })
}

fn handle_http_client(mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let Ok(cloned) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(cloned);

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
        return;
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("");

    let mut range_header: Option<String> = None;
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    break;
                }
                if let Some((k, v)) = trimmed.split_once(':') {
                    if k.eq_ignore_ascii_case("range") {
                        range_header = Some(v.trim().to_string());
                    }
                }
            }
        }
    }

    if method == "OPTIONS" {
        let _ = stream.write_all(
            b"HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\n\r\n",
        );
        return;
    }

    if method != "GET" && method != "HEAD" {
        let _ = stream.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n");
        return;
    }

    let path_clean = raw_path.split('?').next().unwrap_or("");
    let Some(filename) = path_clean.strip_prefix("/file/") else {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        return;
    };

    if !is_valid_audio_filename(filename) {
        let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
        return;
    }

    let full_path = cache_dir().join(filename);
    let Ok(mut file) = File::open(&full_path) else {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        return;
    };
    let Ok(meta) = file.metadata() else {
        return;
    };
    let file_size = meta.len();
    let content_type = mime_for_filename(filename);

    let (status_line, start, end) = if let Some(rh) = range_header {
        if let Some(spec) = rh.strip_prefix("bytes=") {
            let first_range = spec.split(',').next().unwrap_or("");
            let (s_str, e_str) = first_range.split_once('-').unwrap_or(("", ""));
            let start = s_str.parse::<u64>().unwrap_or(0);
            let end = e_str
                .parse::<u64>()
                .unwrap_or(file_size.saturating_sub(1))
                .min(file_size.saturating_sub(1));
            if start >= file_size || start > end {
                let resp = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{file_size}\r\nContent-Length: 0\r\n\r\n"
                );
                let _ = stream.write_all(resp.as_bytes());
                return;
            }
            ("HTTP/1.1 206 Partial Content", start, end)
        } else {
            ("HTTP/1.1 200 OK", 0, file_size.saturating_sub(1))
        }
    } else {
        ("HTTP/1.1 200 OK", 0, file_size.saturating_sub(1))
    };

    let chunk_len = end - start + 1;
    let headers = if status_line.contains("206") {
        format!(
            "{status_line}\r\nContent-Type: {content_type}\r\nContent-Length: {chunk_len}\r\nContent-Range: bytes {start}-{end}/{file_size}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
        )
    } else {
        format!(
            "{status_line}\r\nContent-Type: {content_type}\r\nContent-Length: {chunk_len}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
        )
    };

    if stream.write_all(headers.as_bytes()).is_err() {
        return;
    }
    if method == "HEAD" {
        return;
    }

    if file.seek(SeekFrom::Start(start)).is_err() {
        return;
    }
    let mut remaining = chunk_len;
    let mut buf = [0u8; 64 * 1024];
    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        match file.read(&mut buf[..to_read]) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if stream.write_all(&buf[..n]).is_err() {
                    break;
                }
                remaining -= n as u64;
            }
        }
    }
}

#[tauri::command]
async fn download_youtube_mp3(
    app: AppHandle,
    video_id: String,
) -> Result<CacheDownloadResult, String> {
    let vid = video_id.trim().to_string();
    if !is_valid_video_id(&vid) {
        return Err("ID de vídeo YouTube inválido.".to_string());
    }
    let port = start_audio_http_server();

    if let Some((filename, size_bytes)) = find_cached_file(&vid) {
        return Ok(CacheDownloadResult {
            ok: true,
            cached: true,
            audio_url: format!("http://127.0.0.1:{port}/file/{filename}"),
            filename,
            size_bytes,
        });
    }

    let yt_dlp = find_yt_dlp().ok_or_else(|| {
        "yt-dlp não encontrado (~/.local/share/youtube-mp3/yt-dlp ou PATH).".to_string()
    })?;
    let ffmpeg = find_ffmpeg(&app);

    let (filename, size_bytes) = tauri::async_runtime::spawn_blocking(move || -> Result<(String, u64), String> {
        cleanup_old_cache();
        let dir = cache_dir();
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let staging_dir = dir.join(".staging").join(format!("{vid}-{nonce}"));
        let _ = fs::create_dir_all(&staging_dir);
        let out_template = staging_dir.join(format!("{vid}.%(ext)s"));
        let watch_url = format!("https://www.youtube.com/watch?v={vid}");

        let run_once = |use_impersonate: bool| -> Result<(), String> {
            let mut cmd = Command::new(&yt_dlp);
            cmd.args(["--no-playlist", "--no-part", "--no-warnings"]);
            if use_impersonate {
                cmd.args(["--impersonate", "chrome"]);
            }
            if let Some(ref ff) = ffmpeg {
                cmd.arg("--ffmpeg-location").arg(ff);
                cmd.args(["-x", "--audio-format", "mp3", "--audio-quality", "96K"]);
            } else {
                cmd.args(["-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio"]);
            }
            cmd.arg("-o").arg(&out_template).arg(&watch_url);

            let output = cmd.output().map_err(|e| format!("Falha ao executar yt-dlp: {e}"))?;
            if output.status.success() {
                Ok(())
            } else {
                let stderr = String::from_utf8_lossy(&output.stderr);
                let tail: Vec<&str> = stderr.trim().lines().rev().take(2).collect();
                let msg = tail.into_iter().rev().collect::<Vec<_>>().join(" ");
                Err(if msg.is_empty() {
                    format!("yt-dlp falhou ({})", output.status)
                } else {
                    msg
                })
            }
        };

        let dl_res = if let Err(err) = run_once(true) {
            if err.to_ascii_lowercase().contains("impersonate")
                || err.to_ascii_lowercase().contains("curl_cffi")
            {
                run_once(false)
            } else {
                Err(err)
            }
        } else {
            Ok(())
        };

        let result = dl_res.and_then(|_| {
            let (filename, size_bytes) = find_cached_file_in(&staging_dir, &vid)
                .ok_or_else(|| "MP3 baixado não encontrado no cache.".to_string())?;
            for ext in ["mp3", "m4a", "webm", "opus"] {
                let _ = fs::remove_file(dir.join(format!("{vid}.{ext}")));
            }
            let src = staging_dir.join(&filename);
            let dst = dir.join(&filename);
            if fs::rename(&src, &dst).is_err() {
                fs::copy(&src, &dst).map_err(|e| format!("Falha ao salvar MP3 no cache: {e}"))?;
            }
            Ok((filename, size_bytes))
        });

        let _ = fs::remove_dir_all(&staging_dir);
        result
    })
    .await
    .map_err(|e| format!("Erro interno ao baixar áudio: {e}"))??;

    Ok(CacheDownloadResult {
        ok: true,
        cached: false,
        audio_url: format!("http://127.0.0.1:{port}/file/{filename}"),
        filename,
        size_bytes,
    })
}

#[tauri::command]
async fn fetch_oembed_json(url: String) -> Result<String, String> {
    if !url.starts_with("https://www.youtube.com/oembed")
        && !url.starts_with("https://open.spotify.com/oembed")
    {
        return Err("URL não permitida.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let curl_bin = if cfg!(target_os = "windows") {
            "curl.exe"
        } else {
            "/usr/bin/curl"
        };
        let out = Command::new(curl_bin)
            .args(["-fsSL", "--max-time", "8", &url])
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).to_string())
        } else {
            Err("Falha ao buscar metadados.".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_export_file(filename: String, bytes: Vec<u8>) -> Result<SaveExportResult, String> {
    let clean_name: String = Path::new(&filename)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("cifra-export")
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | '\0'))
        .collect();

    let home = user_home_dir();
    if home.is_empty() {
        return Err("Pasta HOME/USERPROFILE não encontrada.".to_string());
    }
    let downloads = PathBuf::from(&home).join("Downloads");
    let target_dir = if downloads.exists() {
        downloads
    } else {
        PathBuf::from(&home)
    };
    let full_path = target_dir.join(&clean_name);

    fs::write(&full_path, &bytes).map_err(|e| format!("Erro ao salvar arquivo: {e}"))?;

    // Reveal the exported PDF/MusicXML smoothly in Finder (macOS) or Explorer (Windows)
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg("-R").arg(&full_path).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer")
            .arg(format!("/select,{}", full_path.to_string_lossy()))
            .spawn();
    }

    Ok(SaveExportResult {
        path: full_path.to_string_lossy().to_string(),
        filename: clean_name,
    })
}

#[tauri::command]
async fn install_app_update(download_url: String, filename: String) -> Result<String, String> {
    if !download_url.starts_with("https://github.com/DanielZivko/Cifra/")
        && !download_url.starts_with("https://objects.githubusercontent.com/")
    {
        return Err("URL de atualização não permitida.".to_string());
    }
    let clean_name: String = Path::new(&filename)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Cifra-Update.exe")
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | '\0'))
        .collect();

    tauri::async_runtime::spawn_blocking(move || {
        let dest = std::env::temp_dir().join(&clean_name);
        let curl_bin = if cfg!(target_os = "windows") {
            "curl.exe"
        } else {
            "/usr/bin/curl"
        };
        let out = Command::new(curl_bin)
            .args(["-fsSL", "--max-time", "180", "-o"])
            .arg(&dest)
            .arg(&download_url)
            .output()
            .map_err(|e| format!("Falha ao baixar atualização: {e}"))?;

        if !out.status.success() {
            return Err("Falha ao baixar instalador do GitHub.".to_string());
        }

        #[cfg(target_os = "windows")]
        {
            Command::new("cmd")
                .args(["/C", "start", "", &dest.to_string_lossy()])
                .spawn()
                .map_err(|e| format!("Falha ao abrir instalador: {e}"))?;
        }
        #[cfg(target_os = "macos")]
        {
            Command::new("open")
                .arg(&dest)
                .spawn()
                .map_err(|e| format!("Falha ao abrir pacote: {e}"))?;
        }

        Ok("Instalador iniciado! Siga as instruções na tela.".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn url_decode_component(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Ok(hi), Ok(lo)) = (
                    u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 2]).unwrap_or(""), 16),
                    u8::from_str_radix(std::str::from_utf8(&bytes[i + 2..i + 3]).unwrap_or(""), 16),
                ) {
                    out.push((hi << 4) | lo);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

#[tauri::command]
async fn start_google_oauth_loopback(
    auth_url_template: String,
    state: String,
) -> Result<OAuthLoopbackResult, String> {
    if !auth_url_template.starts_with("https://accounts.google.com/") {
        return Err("URL Google OAuth não permitida.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || -> Result<OAuthLoopbackResult, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("Falha ao abrir porta local para OAuth: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .port();
        let redirect_uri = format!("http://127.0.0.1:{port}/oauth/google/callback");
        let encoded_placeholder = "http%3A%2F%2F127.0.0.1%2F__PORT__%2Foauth%2Fgoogle%2Fcallback";
        let encoded_redirect = format!("http%3A%2F%2F127.0.0.1%3A{port}%2Foauth%2Fgoogle%2Fcallback");
        let auth_url = auth_url_template
            .replace(encoded_placeholder, &encoded_redirect)
            .replace("http://127.0.0.1/__PORT__/oauth/google/callback", &redirect_uri);

        #[cfg(target_os = "windows")]
        {
            Command::new("cmd")
                .args(["/C", "start", "", &auth_url])
                .spawn()
                .map_err(|e| format!("Falha ao abrir navegador padrão: {e}"))?;
        }
        #[cfg(target_os = "macos")]
        {
            Command::new("open")
                .arg(&auth_url)
                .spawn()
                .map_err(|e| format!("Falha ao abrir navegador padrão: {e}"))?;
        }
        #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
        {
            Command::new("xdg-open")
                .arg(&auth_url)
                .spawn()
                .map_err(|e| format!("Falha ao abrir navegador padrão: {e}"))?;
        }

        let _ = listener.set_nonblocking(true);
        let deadline = std::time::Instant::now() + Duration::from_secs(180);

        loop {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let Ok(cloned) = stream.try_clone() else {
                        continue;
                    };
                    let mut reader = BufReader::new(cloned);
                    let mut req_line = String::new();
                    if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
                        continue;
                    }
                    let raw_target = req_line.split_whitespace().nth(1).unwrap_or("");
                    if !raw_target.starts_with("/oauth/google/callback") {
                        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
                        continue;
                    }

                    let query = raw_target.split_once('?').map(|(_, q)| q).unwrap_or("");
                    let mut code: Option<String> = None;
                    let mut ret_state: Option<String> = None;
                    let mut error: Option<String> = None;

                    for pair in query.split('&') {
                        if let Some((k, v)) = pair.split_once('=') {
                            let val = url_decode_component(v);
                            match k {
                                "code" => code = Some(val),
                                "state" => ret_state = Some(val),
                                "error" => error = Some(val),
                                _ => {}
                            }
                        }
                    }

                    let html = if error.is_none() {
                        "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Cifra</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#242424;color:#f5f5f5;font-family:sans-serif;text-align:center}.card{background:#2f2f2f;border-radius:16px;padding:28px 32px}h1{color:#fbbf24;margin:0 0 8px;font-size:18px}p{margin:0;color:#d4d4d4;font-size:13px}</style></head><body><div class=\"card\"><h1>Login Google concluído!</h1><p>Você já pode fechar esta aba e voltar para o Cifra.</p></div></body></html>"
                    } else {
                        "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Cifra</title></head><body><h1>Login cancelado</h1><p>Você pode fechar esta aba.</p></body></html>"
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        html.len(),
                        html
                    );
                    let _ = stream.write_all(resp.as_bytes());

                    return Ok(OAuthLoopbackResult {
                        code,
                        state: ret_state.or(Some(state)),
                        redirect_uri: Some(redirect_uri),
                        error,
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if std::time::Instant::now() >= deadline {
                        return Err("Tempo esgotado aguardando o login Google no navegador.".to_string());
                    }
                    thread::sleep(Duration::from_millis(120));
                }
                Err(e) => {
                    return Err(format!("Erro no servidor local de OAuth: {e}"));
                }
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn run() {
    start_audio_http_server();

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            download_youtube_mp3,
            fetch_oembed_json,
            save_export_file,
            install_app_update,
            start_google_oauth_loopback,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Cifra");
}
