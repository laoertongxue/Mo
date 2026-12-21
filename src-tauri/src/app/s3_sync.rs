//! S3 兼容存储的文件同步（SigV4，直连）。
//!
//! 这是**同步**配置：和 `S3Config`（图片预签名服务）分开。
//! 同步是手动触发的；发生冲突时把远端内容另存为同目录的
//! `<文件名>.s3-remote-时间.md`，绝不静默覆盖本地。
//!
//! 密钥暂时保存在本机 settings.json（后续可迁移到系统钥匙串）。

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use chrono::Utc;
use hmac::{Hmac, Mac};
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::blocking::Client;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::settings::SyncConfig;

#[derive(Serialize, Clone, Debug)]
pub struct SyncResult {
    pub action: String,
    pub message: String,
    pub remote_key: String,
    pub conflict_path: Option<String>,
    /// 本地未改、远端更新时，把远端全文交给前端先落进编辑器，保存后写盘。
    pub remote_text: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct SyncState {
    // 当前目标继续沿用旧版顶层字段，其他目标仅保存基线，不恢复过期下载确认。
    #[serde(default)]
    other_files: HashMap<String, HashMap<String, String>>,
    #[serde(default)]
    target: String,
    #[serde(default)]
    pending_downloads: HashMap<String, String>,
    #[serde(default)]
    files: HashMap<String, String>,
    #[serde(default)]
    root: String,
    #[serde(default)]
    prefix: String,
}

static SYNC_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn scoped_state(cfg: &SyncConfig) -> Result<SyncState, String> {
    let root = Path::new(cfg.root.trim())
        .canonicalize()
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .into_owned();
    let prefix = cfg.prefix.trim().trim_matches('/').to_string();
    let target = sha256_hex(
        &serde_json::to_vec(&(
            cfg.endpoint.trim(),
            cfg.bucket.trim(),
            cfg.region.trim(),
            cfg.access_key.trim(),
            &root,
            &prefix,
        ))
        .map_err(|e| e.to_string())?,
    );
    let mut state = load_state();
    if state.target == target && state.root == root && state.prefix == prefix {
        return Ok(state);
    }
    // 没有目标标识的历史记录无法安全归属，不参与任一目标的删除判断。
    if !state.target.is_empty() && state.target != target {
        state.other_files.insert(state.target, state.files);
    }
    let files = state.other_files.remove(&target).unwrap_or_default();
    Ok(SyncState {
        root,
        prefix,
        target,
        files,
        other_files: state.other_files,
        ..Default::default()
    })
}

fn state_path() -> PathBuf {
    super::settings::data_dir().join("sync-state.json")
}

fn load_state_at(path: &Path) -> SyncState {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn load_state() -> SyncState {
    load_state_at(&state_path())
}

fn save_state_at(path: &Path, state: &SyncState) -> Result<(), String> {
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    super::atomic::atomic_write(path, text.as_bytes())
}

fn save_state(state: &SyncState) -> Result<(), String> {
    save_state_at(&state_path(), state)
}

/// 编辑器下载只在保存并回读一致后推进基线。新编辑或保存失败仍保留原基线。
pub fn confirm_download(path: &str, remote: &str) -> Result<(), String> {
    let _guard = SYNC_LOCK.lock().map_err(|_| "同步状态不可用".to_string())?;
    let target = Path::new(path).canonicalize().map_err(|e| e.to_string())?;
    if std::fs::read(&target).map_err(|e| e.to_string())? != remote.as_bytes() {
        return Err("保存后的文档与下载版本不同，未更新同步记录".into());
    }
    let mut state = load_state();
    let key = target.to_string_lossy().into_owned();
    let hash = sha256_hex(remote.as_bytes());
    if state.pending_downloads.remove(&key).as_ref() != Some(&hash) {
        return Err("下载版本或同步目标已变化，未更新同步记录".into());
    }
    state.files.insert(key, hash);
    save_state(&state)
}

/// 同步状态里的键来自 `canonicalize`：Windows 上带 `\\?\` 前缀，迁移时按去前缀后的路径匹配。
fn same_state_key(stored: &str, path: &str) -> bool {
    let norm = |p: &str| super::files::strip_verbatim(Path::new(p));
    norm(stored) == norm(path)
}

/// 沿用旧键的写法（Windows 的 `\\?\` / `\\?\UNC\` 前缀）生成新键。
fn with_verbatim_style(template: &str, key: &str) -> String {
    let key = super::files::strip_verbatim(Path::new(key));
    if template.starts_with(r"\\?\UNC\") {
        format!(r"\\?\UNC\{key}")
    } else if template.starts_with(r"\\?\") {
        format!(r"\\?\{key}")
    } else {
        key
    }
}

/// 重命名后把 S3 同步状态里的文件键从旧路径迁到新路径（只改本地状态，不搬远端对象）。
pub fn rename_path_key(old: &str, new: &str) -> Result<(), String> {
    let _guard = SYNC_LOCK.lock().map_err(|_| "同步状态不可用".to_string())?;
    rename_path_key_at(&state_path(), old, new)
}

fn rename_path_key_at(path: &Path, old: &str, new: &str) -> Result<(), String> {
    if old == new || !path.exists() {
        return Ok(());
    }
    let Ok(text) = std::fs::read_to_string(path) else {
        return Ok(());
    };
    let Ok(mut state) = serde_json::from_str::<SyncState>(&text) else {
        return Ok(());
    };
    let mut changed = false;
    for files in std::iter::once(&mut state.files)
        .chain(state.other_files.values_mut())
        .chain(std::iter::once(&mut state.pending_downloads))
    {
        let Some(stored_old) = files.keys().find(|k| same_state_key(k, old)).cloned() else {
            continue;
        };
        if let Some(hash) = files.remove(&stored_old) {
            // 目标位置已有自己的基线时保留目标。
            if !files.keys().any(|k| same_state_key(k, new)) {
                files.insert(with_verbatim_style(&stored_old, new), hash);
            }
            changed = true;
        }
    }
    if !changed {
        return Ok(());
    }
    save_state_at(path, &state)
}

fn uri_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn canonical_query(query: &[(&str, &str)]) -> String {
    let mut pairs: Vec<(String, String)> = query
        .iter()
        .map(|(k, v)| (uri_encode(k), uri_encode(v)))
        .collect();
    pairs.sort();
    pairs
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())
}

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC key");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

struct S3Client {
    endpoint: reqwest::Url,
    bucket: String,
    region: String,
    access_key: String,
    secret_key: String,
    http: Client,
}

impl S3Client {
    fn new(cfg: &SyncConfig) -> Result<Self, String> {
        if cfg.endpoint.trim().is_empty() {
            return Err("请填写 S3 地址".to_string());
        }
        let endpoint =
            reqwest::Url::parse(cfg.endpoint.trim()).map_err(|e| format!("S3 地址不合法：{e}"))?;
        if endpoint.scheme() != "https" && endpoint.scheme() != "http" {
            return Err("S3 地址必须是 http(s)".to_string());
        }
        if cfg.bucket.trim().is_empty() {
            return Err("请填写 bucket".to_string());
        }
        if cfg.region.trim().is_empty() {
            return Err("请填写 region".to_string());
        }
        let mut secret = cfg.secret_key.clone();
        if secret.is_empty() {
            if let Ok(Some(s)) = super::secrets::get_secret() {
                secret = s;
            }
        }
        if cfg.access_key.trim().is_empty() || secret.is_empty() {
            return Err("请填写 Access Key / Secret Key".to_string());
        }
        let http = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            endpoint,
            bucket: cfg.bucket.trim().to_string(),
            region: cfg.region.trim().to_string(),
            access_key: cfg.access_key.trim().to_string(),
            secret_key: secret,
            http,
        })
    }

    fn object_url(&self, key: &str) -> Result<reqwest::Url, String> {
        let mut url = self.endpoint.clone();
        let base = url.path().trim_end_matches('/').to_string();
        // 对象名中的字面 % 不能被 URL 解释成另一条已编码的路径。
        if key.split('/').any(|part| matches!(part, "." | "..")) {
            return Err("远端路径包含相对目录".into());
        }
        let key = key.split('/').map(uri_encode).collect::<Vec<_>>().join("/");
        let path = format!("{base}/{}/{}", self.bucket, key);
        url.set_path(&path);
        Ok(url)
    }

    fn bucket_url(&self) -> Result<reqwest::Url, String> {
        let mut url = self.endpoint.clone();
        let base = url.path().trim_end_matches('/').to_string();
        url.set_path(&format!("{base}/{}", self.bucket));
        Ok(url)
    }

    fn request(
        &self,
        method: Method,
        url: reqwest::Url,
        query: &[(&str, &str)],
        body: Vec<u8>,
    ) -> Result<reqwest::blocking::Response, String> {
        self.request_if(method, url, query, body, None)
    }

    fn request_if(
        &self,
        method: Method,
        mut url: reqwest::Url,
        query: &[(&str, &str)],
        body: Vec<u8>,
        condition: Option<(&str, &str)>,
    ) -> Result<reqwest::blocking::Response, String> {
        if !query.is_empty() {
            // 查询串必须与签名用的 canonical_query 逐字节一致（空格 %20、~ 不编码），
            // 否则 prefix 含空格或 ~ 时 List 会被签名校验拒绝。
            url.set_query(Some(&canonical_query(query)));
        }
        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date = now.format("%Y%m%d").to_string();
        let payload_hash = sha256_hex(&body);
        let host = match url.port() {
            Some(p) => format!("{}:{}", url.host_str().unwrap_or(""), p),
            None => url.host_str().unwrap_or("").to_string(),
        };
        let (extra_header, extra_name) = condition
            .map(|(name, value)| (format!("{name}:{value}\n"), format!("{name};")))
            .unwrap_or_default();
        let canonical_headers =
            format!("host:{host}\n{extra_header}x-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n");
        let signed_headers = format!("host;{extra_name}x-amz-content-sha256;x-amz-date");
        let canonical_request = format!(
            "{}\n{}\n{}\n{}\n{}\n{}",
            method.as_str(),
            url.path(),
            canonical_query(query),
            canonical_headers,
            signed_headers,
            payload_hash
        );
        let scope = format!("{date}/{}/s3/aws4_request", self.region);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{}\n{}\n{}",
            amz_date,
            scope,
            sha256_hex(canonical_request.as_bytes())
        );
        let k_date = hmac(
            format!("AWS4{}", self.secret_key).as_bytes(),
            date.as_bytes(),
        );
        let k_region = hmac(&k_date, self.region.as_bytes());
        let k_service = hmac(&k_region, b"s3");
        let k_signing = hmac(&k_service, b"aws4_request");
        let signature = hmac(&k_signing, string_to_sign.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let authorization = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.access_key
        );
        let mut req = self
            .http
            .request(method, url)
            .header("x-amz-content-sha256", payload_hash)
            .header("x-amz-date", amz_date)
            .header("authorization", authorization);
        if let Some((name, value)) = condition {
            req = req.header(name, value);
        }
        if !body.is_empty() {
            req = req
                .header("content-type", "text/markdown; charset=utf-8")
                .body(body);
        }
        req.send().map_err(|e| format!("S3 请求失败：{e}"))
    }

    fn test(&self) -> Result<String, String> {
        let url = self.bucket_url()?;
        let res = self.request(Method::HEAD, url, &[], Vec::new())?;
        if res.status().is_success() {
            Ok(format!(
                "S3 连接正常 · {} / {}",
                self.endpoint.host_str().unwrap_or(""),
                self.bucket
            ))
        } else {
            Err(format!(
                "S3 返回 HTTP {}（检查地址、bucket、region、Access Key 和策略）",
                res.status().as_u16()
            ))
        }
    }

    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(self.versioned(key)?.map(|v| v.body))
    }

    fn versioned(&self, key: &str) -> Result<Option<Object>, String> {
        let url = self.object_url(key)?;
        let res = self.request(Method::GET, url, &[], Vec::new())?;
        if res.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !res.status().is_success() {
            return Err(format!("读取远端失败：HTTP {}", res.status().as_u16()));
        }
        let etag = res
            .headers()
            .get("etag")
            .and_then(|h| h.to_str().ok())
            .filter(|s| {
                s.len() >= 2
                    && s.starts_with('"')
                    && s.ends_with('"')
                    && !s[1..s.len() - 1].contains('"')
            })
            .map(str::to_owned);
        Ok(Some(Object {
            etag,
            body: res.bytes().map_err(|e| e.to_string())?.to_vec(),
        }))
    }

    fn put(
        &self,
        key: &str,
        body: Vec<u8>,
        existing: bool,
        etag: Option<&str>,
    ) -> Result<(), String> {
        let url = self.object_url(key)?;
        let condition = if existing {
            ("if-match", etag.ok_or("缺少 ETag，无法安全覆盖")?)
        } else {
            ("if-none-match", "*")
        };
        let res = self.request_if(Method::PUT, url, &[], body, Some(condition))?;
        if !res.status().is_success() {
            return Err(format!("上传远端失败：HTTP {}", res.status().as_u16()));
        }
        Ok(())
    }

    fn delete(&self, key: &str, etag: &str) -> Result<(), String> {
        let url = self.object_url(key)?;
        let res = self.request_if(
            Method::DELETE,
            url,
            &[],
            Vec::new(),
            Some(("if-match", etag)),
        )?;
        if res.status().is_success() {
            Ok(())
        } else {
            Err(format!("删除远端失败：HTTP {}", res.status().as_u16()))
        }
    }

    fn list_keys(&self, prefix: &str) -> Result<Vec<String>, String> {
        let mut all = Vec::new();
        let mut token: Option<String> = None;
        for _ in 0..100 {
            let mut query: Vec<(&str, &str)> =
                vec![("list-type", "2"), ("prefix", prefix), ("max-keys", "1000")];
            if let Some(t) = &token {
                query.push(("continuation-token", t.as_str()));
            }
            let url = self.bucket_url()?;
            let res = self.request(Method::GET, url, &query, Vec::new())?;
            if !res.status().is_success() {
                return Err(format!(
                    "列取远端失败：HTTP {}（需要 ListBucket 权限）",
                    res.status().as_u16()
                ));
            }
            let text = res.text().map_err(|e| e.to_string())?;
            let (keys, truncated, next) = parse_list_xml(&text)?;
            all.extend(keys);
            if !truncated {
                return Ok(all);
            }
            let Some(next) = next else {
                return Err("远端列表不完整".into());
            };
            token = Some(next);
        }
        Err("远端对象超过单次同步上限（100,000 个）".to_string())
    }
}

fn parse_list_xml(xml: &str) -> Result<(Vec<String>, bool, Option<String>), String> {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut keys = Vec::new();
    let mut truncated = false;
    let mut next: Option<String> = None;
    let mut current: Vec<u8> = Vec::new();
    let mut text = String::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                current = e.name().as_ref().to_vec();
                text.clear();
            }
            Ok(Event::Text(e)) => {
                if matches!(
                    current.as_slice(),
                    b"Key" | b"IsTruncated" | b"NextContinuationToken"
                ) {
                    let s = e
                        .decode()
                        .map_err(|err| format!("解析远端列表失败：{err}"))?;
                    text.push_str(&s);
                }
            }
            Ok(Event::GeneralRef(e)) => {
                if matches!(
                    current.as_slice(),
                    b"Key" | b"IsTruncated" | b"NextContinuationToken"
                ) {
                    if let Some(ch) = e
                        .resolve_char_ref()
                        .map_err(|err| format!("解析远端列表失败：{err}"))?
                    {
                        text.push(ch);
                    } else {
                        let name = e
                            .decode()
                            .map_err(|err| format!("解析远端列表失败：{err}"))?;
                        let raw = format!("&{name};");
                        let decoded = quick_xml::escape::unescape(&raw)
                            .map_err(|err| format!("解析远端列表失败：{err}"))?;
                        text.push_str(&decoded);
                    }
                }
            }
            Ok(Event::End(e)) => {
                match e.name().as_ref() {
                    b"Key" => keys.push(text.clone()),
                    b"IsTruncated" => truncated = text.eq_ignore_ascii_case("true"),
                    b"NextContinuationToken" => next = Some(text.clone()),
                    _ => {}
                }
                current.clear();
                text.clear();
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析远端列表失败：{e}")),
            _ => {}
        }
        buf.clear();
    }
    Ok((keys, truncated, next))
}

fn relative_key(cfg: &SyncConfig, path: &str) -> Result<String, String> {
    let root = Path::new(cfg.root.trim())
        .canonicalize()
        .map_err(|e| format!("同步根目录不可用：{e}"))?;
    let file = Path::new(path)
        .canonicalize()
        .map_err(|e| format!("文件路径不可用：{e}"))?;
    let rel = file
        .strip_prefix(&root)
        .map_err(|_| "当前文件不在同步根目录下".to_string())?;
    let rel = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/");
    let prefix = cfg.prefix.trim().trim_matches('/');
    Ok(if prefix.is_empty() {
        rel
    } else {
        format!("{prefix}/{rel}")
    })
}

/// 同步一个文件；冲突时只写 conflict 副本，不覆盖本地。
pub fn sync_file(cfg: &SyncConfig, path: &str, local: &[u8]) -> Result<SyncResult, String> {
    let _guard = SYNC_LOCK.lock().map_err(|_| "同步状态不可用".to_string())?;
    sync_to(cfg, path, local, Destination::Editor)
}

#[derive(PartialEq)]
enum Destination {
    Editor,
    OpenInLibrary,
    #[cfg(test)]
    ClosedFile,
}

fn invalid_document(path: &Path, bytes: &[u8]) -> bool {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    ["md", "markdown", "mdown", "mkd"]
        .iter()
        .any(|e| ext.eq_ignore_ascii_case(e))
        && (bytes.contains(&0) || std::str::from_utf8(bytes).is_err())
}

fn sync_to(
    cfg: &SyncConfig,
    path: &str,
    local: &[u8],
    dest: Destination,
) -> Result<SyncResult, String> {
    if !cfg.enabled {
        return Err("S3 同步未启用".to_string());
    }
    let client = S3Client::new(cfg)?;
    let key = relative_key(cfg, path)?;
    let local_hash = sha256_hex(local);
    let remote = client.versioned(&key)?;
    let mut state = scoped_state(cfg)?;
    let path_key = Path::new(path)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(path))
        .to_string_lossy()
        .to_string();

    state.pending_downloads.remove(&path_key);
    let Some(Object { body: remote, etag }) = remote else {
        if state.files.get(&path_key) == Some(&local_hash) {
            return Ok(SyncResult {
                action: "conflict".into(),
                message: "远端已删除，本地未修改，已保留本地文件。请通过目录同步确认删除。".into(),
                remote_key: key,
                conflict_path: None,
                remote_text: None,
            });
        }
        client.put(&key, local.to_vec(), false, None)?;
        state.files.insert(path_key, local_hash);
        save_state(&state)?;
        return Ok(SyncResult {
            action: "uploaded".to_string(),
            message: "远端没有这个文件，已上传".to_string(),
            remote_key: key,
            conflict_path: None,
            remote_text: None,
        });
    };
    let remote_hash = sha256_hex(&remote);
    if remote_hash == local_hash {
        state.files.insert(path_key, local_hash);
        save_state(&state)?;
        return Ok(SyncResult {
            action: "in_sync".to_string(),
            message: "本地与远端一致".to_string(),
            remote_key: key,
            conflict_path: None,
            remote_text: None,
        });
    }

    let last = state.files.get(&path_key).cloned();
    if last.as_deref() == Some(remote_hash.as_str()) {
        client.put(&key, local.to_vec(), true, etag.as_deref())?;
        state.files.insert(path_key, local_hash);
        save_state(&state)?;
        return Ok(SyncResult {
            action: "uploaded".to_string(),
            message: "本地较新，已上传".to_string(),
            remote_key: key,
            conflict_path: None,
            remote_text: None,
        });
    }

    // 在写盘或推进基线之前决定去向。目录同步不能替编辑器覆盖打开的文档。
    let target = Path::new(path);
    let reason = if last.as_deref() != Some(local_hash.as_str()) {
        "本地和远端都改过"
    } else if dest == Destination::OpenInLibrary {
        "文档正在编辑器中打开"
    } else if invalid_document(target, &remote)
        || (dest == Destination::Editor
            && (remote.contains(&0) || std::str::from_utf8(&remote).is_err()))
    {
        "远端文档不是有效的 UTF-8 文本"
    } else if dest == Destination::Editor {
        state.pending_downloads.insert(path_key, remote_hash);
        save_state(&state)?;
        return Ok(SyncResult {
            action: "downloaded".into(),
            message: "已取回远端版本".into(),
            remote_key: key,
            conflict_path: None,
            remote_text: Some(String::from_utf8(remote).map_err(|e| e.to_string())?),
        });
    } else if std::fs::read(target).map_err(|e| e.to_string())? != local {
        "同步期间本地内容已变化"
    } else {
        super::atomic::atomic_write(target, &remote)?;
        state.files.insert(path_key, remote_hash);
        save_state(&state)?;
        return Ok(SyncResult {
            action: "downloaded".into(),
            message: "远端有新版本，已取回并写盘".into(),
            remote_key: key,
            conflict_path: None,
            remote_text: None,
        });
    };
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S-%f").to_string();
    let conflict_str = conflict_copy(target, &remote, &stamp)?;
    Ok(SyncResult {
        action: "conflict".into(),
        message: format!("{reason}，远端内容已另存为冲突副本，本地未覆盖"),
        remote_key: key,
        conflict_path: Some(conflict_str),
        remote_text: None,
    })
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct SyncRootResult {
    pub uploaded: usize,
    pub downloaded: usize,
    pub deleted_remote: usize,
    pub trashed_local: usize,
    pub conflicts: usize,
    pub in_sync: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
    pub conflict_paths: Vec<String>,
    /// 这次因为没确认而没有执行的删除（远端删除 + 本地回收站）。
    pub pending_deletes: usize,
    pub pending_delete_names: Vec<String>,
    pub pending_plan: String,
    pub sync_target: String,
    pub planned_uploads: usize,
    pub planned_downloads: usize,
    pub planned_conflicts: usize,
    pub planned_upload_names: Vec<String>,
    pub planned_download_names: Vec<String>,
    pub planned_conflict_names: Vec<String>,
    pub planned_skip_names: Vec<String>,
}

fn collect_local_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        // 用 file_type() 而不是 is_dir()：后者跟随符号链接，链接环会无限递归。
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            if name.starts_with('.') || name == "node_modules" || name == "target" {
                continue;
            }
            collect_local_files(&path, out);
        } else if kind.is_file() && syncable(&path) && !name.contains(".s3-remote-") {
            out.push(path);
        }
    }
}

fn syncable(path: &Path) -> bool {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "md" | "markdown" | "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "pdf"
    )
}

/// 冲突副本保留原扩展名（png/pdf 等不能被写成伪 .md 混进笔记书架）。
fn conflict_copy_path(path: &Path, stamp: &str) -> PathBuf {
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".to_string());
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().into_owned())
        .unwrap_or_else(|| "md".to_string());
    path.with_file_name(format!("{stem}.s3-remote-{stamp}.{ext}"))
}

fn conflict_copy(path: &Path, bytes: &[u8], stamp: &str) -> Result<String, String> {
    let conflict = conflict_copy_path(path, stamp);
    super::atomic::atomic_write(&conflict, bytes)?;
    Ok(conflict.to_string_lossy().to_string())
}

struct Object {
    body: Vec<u8>,
    etag: Option<String>,
}

#[derive(Serialize, Clone, Copy)]
enum Action {
    Upload,
    Download,
    Equal,
    ConflictCopy,
    KeepRemote,
    Trash,
    Delete,
    Forget,
    Skip,
}

#[derive(Serialize)]
struct Step {
    path: String,
    key: String,
    baseline: Option<String>,
    local: Option<String>,
    remote: Option<String>,
    etag: Option<String>,
    action: Action,
}

fn local_bytes(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() && path.canonicalize().ok().as_deref() == Some(path) => {
            std::fs::read(path)
                .map(Some)
                .map_err(|e| format!("读取失败：{e}"))
        }
        _ => Err("读取失败或路径已变化".into()),
    }
}

fn hash_of(bytes: Option<&[u8]>) -> Option<String> {
    bytes.map(sha256_hex)
}

/// 预览和确认均重新计算有序快照。确认不匹配时连基线也不写。
pub fn sync_root(
    cfg: &SyncConfig,
    open_paths: &[String],
    allow_delete: bool,
    confirmed_plan: Option<&str>,
) -> Result<SyncRootResult, String> {
    use Action::*;
    let _guard = SYNC_LOCK.lock().map_err(|_| "同步状态不可用".to_string())?;
    if !cfg.enabled {
        return Err("S3 同步未启用".into());
    }
    let client = S3Client::new(cfg)?;
    let mut state = scoped_state(cfg)?;
    let root = PathBuf::from(&state.root);
    if !root.is_dir() {
        return Err("同步根目录不可用".into());
    }
    let prefix = if state.prefix.is_empty() {
        String::new()
    } else {
        format!("{}/", state.prefix)
    };
    let mut url = client.bucket_url()?;
    url.set_query(None);
    url.set_fragment(None);
    let _ = url.set_password(None);
    let _ = url.set_username("");
    let mut result = SyncRootResult {
        sync_target: format!("{} ↔ {}/{}", state.root, url, state.prefix),
        ..Default::default()
    };
    let open: HashSet<_> = open_paths
        .iter()
        .map(|s| {
            Path::new(s)
                .canonicalize()
                .unwrap_or_else(|_| PathBuf::from(s))
        })
        .collect();
    let mut files = Vec::new();
    collect_local_files(&root, &mut files);
    let mut paths = std::collections::BTreeSet::new();
    files.extend(state.files.keys().map(PathBuf::from));
    for path in &files {
        if let Some(rel) = relative_path(&root, path) {
            if download_target(&root, &rel).as_ref() == Some(path) && syncable(path) {
                paths.insert(rel);
            }
        }
    }
    let mut listed = HashSet::new();
    for key in client.list_keys(&prefix)? {
        let Some(rel) = key.strip_prefix(&prefix) else {
            continue;
        };
        if safe_remote_rel(rel).as_deref() != Some(rel) {
            result
                .errors
                .push(format!("远端 key 已忽略（路径不安全）：{key}"));
            result.planned_skip_names.push(rel.to_string());
            continue;
        }
        if syncable(Path::new(rel)) {
            paths.insert(rel.to_owned());
            listed.insert(key);
        }
    }

    let mut steps = Vec::new();
    for rel in paths {
        let file = download_target(&root, &rel).ok_or("同步路径不安全")?;
        let path = file.to_string_lossy().into_owned();
        let key = format!("{prefix}{rel}");
        let baseline = state.files.get(&path).cloned();
        let local = match local_bytes(&file) {
            Ok(bytes) => hash_of(bytes.as_deref()),
            Err(e) => {
                result.errors.push(format!("{rel}：{e}"));
                result.planned_skip_names.push(rel.to_string());
                continue;
            }
        };
        let object = match client.versioned(&key) {
            Ok(o) if o.is_some() == listed.contains(&key) => o,
            Ok(_) => {
                result
                    .errors
                    .push(format!("{rel}：远端列表与读取结果不一致，请重新同步"));
                result.planned_skip_names.push(rel.to_string());
                continue;
            }
            Err(e) => {
                result.errors.push(format!("{rel}：{e}"));
                result.planned_skip_names.push(rel.to_string());
                continue;
            }
        };
        let remote = hash_of(object.as_ref().map(|o| o.body.as_slice()));
        let etag = object.as_ref().and_then(|o| o.etag.clone());
        let opened = open.contains(&file);
        let action = match (&local, &remote, &baseline) {
            (None, None, _) => Forget,
            (None, Some(r), Some(b)) if r != b => KeepRemote,
            (None, Some(_), Some(_)) if opened => Skip,
            (None, Some(_), Some(_)) if etag.is_none() => {
                result
                    .errors
                    .push(format!("{rel}：远端缺少有效 ETag，无法安全删除"));
                result.planned_skip_names.push(rel.to_string());
                continue;
            }
            (None, Some(_), Some(_)) => Delete,
            (Some(l), None, Some(b)) if l == b && opened => Skip,
            (Some(l), None, Some(b)) if l == b => Trash,
            (Some(_), None, _) => Upload,
            (Some(l), Some(r), _) if l == r => Equal,
            (Some(_), Some(r), Some(b)) if r == b => Upload,
            (_, Some(_), _) if opened || local != baseline => ConflictCopy,
            (_, Some(_), _)
                if object
                    .as_ref()
                    .is_some_and(|o| invalid_document(&file, &o.body)) =>
            {
                if local.is_none() {
                    result
                        .errors
                        .push(format!("{rel}：远端文档不是有效的 UTF-8 文本"));
                    result.planned_skip_names.push(rel.to_string());
                    continue;
                }
                ConflictCopy
            }
            _ => Download,
        };
        if matches!(action, Upload) && remote.is_some() && etag.is_none() {
            result
                .errors
                .push(format!("{rel}：远端缺少有效 ETag，无法安全覆盖"));
            result.planned_skip_names.push(rel);
            continue;
        }
        match action {
            Delete => result.pending_delete_names.push(format!("删除远端：{rel}")),
            Trash => result
                .pending_delete_names
                .push(format!("本地移入回收站：{rel}")),
            Upload => result.planned_upload_names.push(rel),
            Download => result.planned_download_names.push(rel),
            KeepRemote | ConflictCopy => result.planned_conflict_names.push(rel),
            Skip => result.planned_skip_names.push(rel),
            _ => {}
        }
        steps.push(Step {
            path,
            key,
            baseline,
            local,
            remote,
            etag,
            action,
        });
    }
    result.planned_uploads = result.planned_upload_names.len();
    result.planned_downloads = result.planned_download_names.len();
    result.planned_conflicts = result.planned_conflict_names.len();
    result.pending_deletes = result.pending_delete_names.len();
    let plan = sha256_hex(
        &serde_json::to_vec(&(&state.target, &steps, &result.errors)).map_err(|e| e.to_string())?,
    );
    result.skipped = result.errors.len();
    if !result.errors.is_empty()
        || confirmed_plan != Some(plan.as_str())
        || (result.pending_deletes > 0 && !allow_delete)
    {
        result.pending_plan = plan;
        return Ok(result);
    }
    result.pending_deletes = 0;
    result.pending_delete_names.clear();
    for step in steps {
        let outcome = (|| -> Result<(), String> {
            let file = Path::new(&step.path);
            let local = local_bytes(file)?;
            if hash_of(local.as_deref()) != step.local {
                return Err("本地版本已变化，请重新同步".into());
            }
            let hash = match step.action {
                Delete => {
                    client.delete(&step.key, step.etag.as_deref().ok_or("缺少 ETag")?)?;
                    result.deleted_remote += 1;
                    None
                }
                Trash => {
                    if client.get(&step.key)?.is_some()
                        || hash_of(local_bytes(file)?.as_deref()) != step.local
                    {
                        return Err("版本已变化，取消回收".into());
                    }
                    super::trash::trash_path(&step.path)?;
                    result.trashed_local += 1;
                    None
                }
                Forget => None,
                Skip => {
                    result.skipped += 1;
                    return Ok(());
                }
                KeepRemote => {
                    result.conflicts += 1;
                    result.errors.push(format!(
                        "{}：本地已删除，远端已修改，已保留远端版本",
                        step.key
                    ));
                    return Ok(());
                }
                Equal => {
                    result.in_sync += 1;
                    step.local.clone()
                }
                Upload => {
                    client.put(
                        &step.key,
                        local.ok_or("本地文件已移走")?,
                        step.remote.is_some(),
                        step.etag.as_deref(),
                    )?;
                    result.uploaded += 1;
                    step.local.clone()
                }
                Download | ConflictCopy => {
                    let obj = client.versioned(&step.key)?.ok_or("远端文件已移走")?;
                    if obj.etag != step.etag || Some(sha256_hex(&obj.body)) != step.remote {
                        return Err("远端版本已变化".into());
                    }
                    let dir = file.parent().ok_or("无效路径")?;
                    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
                    if dir.canonicalize().map_err(|e| e.to_string())? != dir
                        || hash_of(local_bytes(file)?.as_deref()) != step.local
                    {
                        return Err("本地路径或版本已变化".into());
                    }
                    if matches!(step.action, ConflictCopy) {
                        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S-%f").to_string();
                        result
                            .conflict_paths
                            .push(conflict_copy(file, &obj.body, &stamp)?);
                        result.conflicts += 1;
                        return Ok(());
                    }
                    super::atomic::atomic_write(file, &obj.body)?;
                    result.downloaded += 1;
                    step.remote.clone()
                }
            };
            state.pending_downloads.remove(&step.path);
            if let Some(hash) = hash {
                state.files.insert(step.path.clone(), hash);
            } else {
                state.files.remove(&step.path);
            }
            Ok(())
        })();
        if let Err(e) = outcome {
            if e.contains("412") || e.contains("409") {
                result.conflicts += 1;
            }
            result.errors.push(format!("{}：{e}", step.key));
            result.skipped += 1;
        }
    }
    save_state(&state)?;
    Ok(result)
}

/// 校验并规范化远端相对 key（去掉同步前缀后的部分），只接受同步根内的普通相对路径。
///
/// 先把 `\` 当分隔符归一化，再逐段检查：空段、`.`、`..`、NUL、冒号（盘符/ADS）以及
/// 任何非 `Component::Normal` 的段一律拒绝。这样 `/abs.md`、`a/../../b.md`、`C:/x.md`、
/// `a\..\b.md`、`a//b.md` 都进不了 `root.join(rel)`。
fn safe_remote_rel(rel: &str) -> Option<String> {
    let normalized = rel.replace('\\', "/");
    if normalized.contains('\0') || normalized.contains(':') {
        return None;
    }
    let mut segs = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return None;
        }
        // 逐段交给 Path 再确认一次：只允许普通段，拒绝根/前缀/父目录等组件。
        let mut comps = Path::new(seg).components();
        if !matches!(
            (comps.next(), comps.next()),
            (Some(Component::Normal(_)), None)
        ) {
            return None;
        }
        segs.push(seg);
    }
    Some(segs.join("/"))
}

/// 远端 key 在同步根下的落盘目标：基于 canonical 的 `root` 逐段拼接，
/// 每一段都必须是普通相对段；非法 key 返回 None（调用方跳过并记错误）。
fn download_target(root: &Path, rel: &str) -> Option<PathBuf> {
    let rel = safe_remote_rel(rel)?;
    let mut target = root.to_path_buf();
    for seg in rel.split('/') {
        let mut comps = Path::new(seg).components();
        if !matches!(
            (comps.next(), comps.next()),
            (Some(Component::Normal(_)), None)
        ) {
            return None;
        }
        target.push(seg);
    }
    Some(target)
}

fn relative_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    Some(
        rel.components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

pub fn test_connection(cfg: &SyncConfig) -> Result<String, String> {
    S3Client::new(cfg)?.test()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> SyncConfig {
        SyncConfig {
            enabled: true,
            endpoint: "https://s3.example.com".to_string(),
            bucket: "notes".to_string(),
            region: "us-east-1".to_string(),
            access_key: "AK".to_string(),
            secret_key: "SK".to_string(),
            ..SyncConfig::default()
        }
    }

    #[test]
    fn object_url_keeps_path_style_and_encodes_space() {
        let c = S3Client::new(&cfg()).unwrap();
        let u = c.object_url("folder/a b.md").unwrap();
        assert_eq!(u.path(), "/notes/folder/a%20b.md");
        assert_eq!(
            c.object_url("a%20b.md").unwrap().path(),
            "/notes/a%2520b.md"
        );
        assert_eq!(u.host_str(), Some("s3.example.com"));
    }

    #[test]
    fn parse_list_page_reads_keys_and_token() {
        let xml = r#"<?xml version="1.0"?><ListBucketResult>
            <Contents><Key>notes/a.md</Key></Contents>
            <Contents><Key>notes/b.md</Key></Contents>
            <IsTruncated>true</IsTruncated>
            <NextContinuationToken>tok+/=</NextContinuationToken>
        </ListBucketResult>"#;
        let (keys, truncated, next) = parse_list_xml(xml).unwrap();
        assert_eq!(keys, vec!["notes/a.md", "notes/b.md"]);
        assert!(truncated);
        assert_eq!(next.as_deref(), Some("tok+/="));
    }

    #[test]
    fn 远端key只接受同步根内的普通相对路径() {
        let root = Path::new("/tmp/md-sync-root");
        let rejected = [
            "",
            "/abs.md",
            "a/../../b.md",
            "a/../b.md",
            "../b.md",
            "..",
            ".",
            "C:/x.md",
            "C:\\x.md",
            "a\\..\\b.md",
            "\\abs.md",
            "a//b.md",
            "a/./b.md",
            "dir/",
            "a\0b.md",
            "a:b.md",
            "//server/share/x.md",
        ];
        for bad in rejected {
            assert!(
                safe_remote_rel(bad).is_none(),
                "应拒绝非法远端 key：{bad:?}"
            );
            assert!(
                download_target(root, bad).is_none(),
                "非法 key 不应得到落盘路径：{bad:?}"
            );
        }

        for (raw, want) in [
            ("dir/ok.md", "dir/ok.md"),
            ("a b.md", "a b.md"),
            ("a/带 空格.md", "a/带 空格.md"),
            ("a\\b.md", "a/b.md"),
        ] {
            assert_eq!(safe_remote_rel(raw).as_deref(), Some(want), "raw={raw:?}");
            let target = download_target(root, raw).expect("合法 key 应有落盘路径");
            assert_eq!(target, root.join(want));
            assert!(
                target.starts_with(root),
                "落盘目标必须在同步根内：{}",
                target.display()
            );
        }
    }

    fn state_tmp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("md_s3_state_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    struct MockS3 {
        url: String,
        seen: Arc<Mutex<Vec<String>>>,
        stop: Arc<AtomicBool>,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl MockS3 {
        /// 本地假 S3：List 请求回空列表，其他 GET 回 `object`，其余回 200 空体。
        fn start(object: Vec<u8>) -> Self {
            Self::serve(object, None, false)
        }
        fn serve(object: Vec<u8>, keys: Option<Vec<String>>, reject_match: bool) -> Self {
            use std::io::{Read, Write};
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let seen = Arc::new(Mutex::new(Vec::new()));
            let stop = Arc::new(AtomicBool::new(false));
            let (seen2, stop2) = (seen.clone(), stop.clone());
            let handle = std::thread::spawn(move || {
                while !stop2.load(Ordering::Relaxed) {
                    let (mut s, _) = match listener.accept() {
                        Ok(x) => x,
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            std::thread::sleep(std::time::Duration::from_millis(5));
                            continue;
                        }
                        Err(_) => break,
                    };
                    // macOS accepted sockets can inherit O_NONBLOCK. A short gap before
                    // the request arrives must not be interpreted as an empty request.
                    s.set_nonblocking(false).unwrap();
                    s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 4096];
                    let mut head_end = None;
                    let mut content_len = 0usize;
                    while let Ok(n) = s.read(&mut chunk) {
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        if head_end.is_none() {
                            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                head_end = Some(pos + 4);
                                let head = String::from_utf8_lossy(&buf[..pos]);
                                content_len = head
                                    .lines()
                                    .find_map(|l| {
                                        let (k, v) = l.split_once(':')?;
                                        k.eq_ignore_ascii_case("content-length")
                                            .then(|| v.trim().parse().ok())
                                            .flatten()
                                    })
                                    .unwrap_or(0);
                            }
                        }
                        if let Some(he) = head_end {
                            if buf.len() >= he + content_len {
                                break;
                            }
                        }
                    }
                    let line = String::from_utf8_lossy(&buf)
                        .lines()
                        .next()
                        .unwrap_or("")
                        .to_string();
                    let deleting = line.starts_with("DELETE ");
                    let conditional = String::from_utf8_lossy(&buf)
                        .lines()
                        .any(|h| h.eq_ignore_ascii_case("if-match: \"v1\""));
                    let creating = String::from_utf8_lossy(&buf)
                        .lines()
                        .any(|h| h.eq_ignore_ascii_case("if-none-match: *"));
                    seen2.lock().unwrap().push(
                        if (deleting || line.starts_with("PUT ")) && conditional {
                            format!("{line} conditional")
                        } else if creating {
                            format!("{line} create-only")
                        } else {
                            line.clone()
                        },
                    );
                    let mut status = "200 OK";
                    let body = if line.starts_with("GET ") && line.contains("list-type=2") {
                        let contents = keys
                            .iter()
                            .flatten()
                            .map(|key| format!("<Contents><Key>{key}</Key></Contents>"))
                            .collect::<String>();
                        format!("<ListBucketResult>{contents}<IsTruncated>false</IsTruncated></ListBucketResult>").into_bytes()
                    } else if line.starts_with("GET ") {
                        if keys
                            .as_ref()
                            .is_some_and(|ks| !ks.iter().any(|k| line.contains(&format!("/{k} "))))
                        {
                            status = "404 Not Found";
                            Vec::new()
                        } else {
                            object.clone()
                        }
                    } else {
                        if (deleting && !conditional)
                            || (reject_match
                                && conditional
                                && (deleting || line.starts_with("PUT ")))
                        {
                            status = "412 Precondition Failed";
                        }
                        Vec::new()
                    };
                    let head=format!("HTTP/1.1 {status}\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len());
                    let _ = s.write_all(head.as_bytes());
                    let _ = s.write_all(&body);
                }
            });
            Self {
                url,
                seen,
                stop,
                handle: Some(handle),
            }
        }

        fn requests(&self) -> Vec<String> {
            self.seen.lock().unwrap().clone()
        }
    }

    impl Drop for MockS3 {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            if let Some(h) = self.handle.take() {
                let _ = h.join();
            }
        }
    }

    #[test]
    fn parse_list_page_unescapes_keys_and_token() {
        let xml = r#"<?xml version="1.0"?><ListBucketResult>
            <Contents><Key>notes/R&amp;D &lt;1&gt;.md</Key></Contents>
            <IsTruncated>true</IsTruncated>
            <NextContinuationToken>a&amp;b</NextContinuationToken>
        </ListBucketResult>"#;
        let (keys, truncated, next) = parse_list_xml(xml).unwrap();
        assert_eq!(keys, vec!["notes/R&D <1>.md"]);
        assert!(truncated);
        assert_eq!(next.as_deref(), Some("a&b"));
    }

    #[cfg(unix)]
    #[test]
    fn 目录符号链接环不会无限递归() {
        let d = state_tmp_dir("loop");
        std::fs::write(d.join("a.md"), "x").unwrap();
        std::os::unix::fs::symlink(&d, d.join("loop")).unwrap();
        let mut out = Vec::new();
        collect_local_files(&d, &mut out);
        assert_eq!(out.len(), 1, "{out:?}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 冲突副本保留原扩展名() {
        let d = state_tmp_dir("conflict_ext");
        let p = d.join("pic.png");
        std::fs::write(&p, b"a").unwrap();
        let c = conflict_copy(&p, b"remote", "20260101-000000").unwrap();
        assert!(c.ends_with("pic.s3-remote-20260101-000000.png"), "{c}");
        assert_eq!(std::fs::read(&c).unwrap(), b"remote");
        let md = d.join("note.md");
        let c2 = conflict_copy(&md, b"x", "s").unwrap();
        assert!(c2.ends_with("note.s3-remote-s.md"), "{c2}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 远端异常文档或并发编辑不能覆盖本地或推进基线() {
        let data = crate::app::settings::use_test_data_dir("s3_protected");
        let root = state_tmp_dir("protected").canonicalize().unwrap();
        let path = root.join("note.MD").to_string_lossy().to_string();
        let old = b"saved";
        std::fs::write(&path, old).unwrap();
        let mut c = cfg();
        c.root = root.to_string_lossy().to_string();
        let mut state = SyncState {
            root: c.root.clone(),
            ..Default::default()
        };
        state.files.insert(path.clone(), sha256_hex(old));
        save_state(&state).unwrap();
        for bytes in [vec![255], vec![0, 1]] {
            let srv = MockS3::start(bytes.clone());
            c.endpoint = srv.url.clone();
            state.target = scoped_state(&c).unwrap().target;
            save_state(&state).unwrap();
            for dest in [
                Destination::Editor,
                Destination::OpenInLibrary,
                Destination::ClosedFile,
            ] {
                let result = sync_to(&c, &path, old, dest).unwrap();
                assert_eq!(result.action, "conflict");
                assert_eq!(std::fs::read(result.conflict_path.unwrap()).unwrap(), bytes);
                assert_eq!(std::fs::read(&path).unwrap(), old);
                assert_eq!(load_state().files[&path], sha256_hex(old));
            }
        }
        let srv = MockS3::start(b"remote".to_vec());
        c.endpoint = srv.url.clone();
        state.target = scoped_state(&c).unwrap().target;
        save_state(&state).unwrap();
        assert_eq!(
            sync_file(&c, &path, old).unwrap().remote_text.as_deref(),
            Some("remote")
        );
        assert_eq!(std::fs::read(&path).unwrap(), old);
        std::fs::write(&path, b"new edit").unwrap();
        assert_eq!(
            sync_to(&c, &path, old, Destination::ClosedFile)
                .unwrap()
                .action,
            "conflict"
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"new edit");
        assert_eq!(load_state().files[&path], sha256_hex(old));
        assert!(confirm_download(&path, "remote").is_err());
        assert_eq!(load_state().files[&path], sha256_hex(old));
        std::fs::write(&path, "remote").unwrap();
        confirm_download(&path, "remote").unwrap();
        assert_eq!(load_state().files[&path], sha256_hex(b"remote"));
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(data);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn 远端二进制更新直接落盘而不是造伪md冲突副本() {
        let data = crate::app::settings::use_test_data_dir("s3_binary");
        let root = state_tmp_dir("binary_root");
        let path = root.join("pic.png");
        let old = b"OLD".to_vec();
        let new = vec![0x89, b'P', b'N', b'G', 0, 1, 2];
        std::fs::write(&path, &old).unwrap();
        let canon_root = root.canonicalize().unwrap();
        let key_path = path.canonicalize().unwrap().to_string_lossy().to_string();
        let mut state = SyncState {
            root: canon_root.to_string_lossy().to_string(),
            ..Default::default()
        };
        state.files.insert(key_path.clone(), sha256_hex(&old));
        save_state(&state).unwrap();
        let srv = MockS3::start(new.clone());
        let mut c = cfg();
        c.endpoint = srv.url.clone();
        c.root = canon_root.to_string_lossy().to_string();
        state.target = scoped_state(&c).unwrap().target;
        save_state(&state).unwrap();
        let protected = sync_to(&c, &key_path, &old, Destination::OpenInLibrary).unwrap();
        assert_eq!(protected.action, "conflict");
        assert_eq!(std::fs::read(&path).unwrap(), old);
        let copy = protected.conflict_path.unwrap();
        assert_eq!(std::fs::read(&copy).unwrap(), new);
        std::fs::remove_file(copy).unwrap();
        let r = sync_to(&c, &key_path, &old, Destination::ClosedFile).unwrap();
        assert_eq!(r.action, "downloaded");
        assert!(r.remote_text.is_none());
        assert_eq!(std::fs::read(&path).unwrap(), new, "二进制远端更新应落盘");
        let after = load_state();
        assert_eq!(
            after.files.get(&key_path).map(String::as_str),
            Some(sha256_hex(&new).as_str())
        );
        let names: Vec<String> = std::fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert!(
            !names.iter().any(|n| n.contains(".s3-remote-")),
            "{names:?}"
        );
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(&data);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn 删除传播读本地失败时报错且不上传空内容() {
        use std::os::unix::fs::PermissionsExt;
        let data = crate::app::settings::use_test_data_dir("s3_read_fail");
        let root = state_tmp_dir("read_fail_root");
        let file = root.join("note.md");
        std::fs::write(&file, "正文").unwrap();
        let canon_root = root.canonicalize().unwrap();
        let canon_file = file.canonicalize().unwrap();
        let key_path = canon_file.to_string_lossy().to_string();
        let last = sha256_hex("旧基线".as_bytes());
        let mut state = SyncState {
            root: canon_root.to_string_lossy().to_string(),
            ..Default::default()
        };
        state.files.insert(key_path.clone(), last.clone());
        save_state(&state).unwrap();

        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read(&file).is_ok() {
            // root 等环境无视权限位，跳过本断言。
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
            crate::app::settings::clear_test_data_dir();
            let _ = std::fs::remove_dir_all(&data);
            let _ = std::fs::remove_dir_all(&root);
            return;
        }
        let srv = MockS3::start(Vec::new());
        let mut c = cfg();
        c.endpoint = srv.url.clone();
        c.root = canon_root.to_string_lossy().to_string();
        state.target = scoped_state(&c).unwrap().target;
        save_state(&state).unwrap();
        let res = sync_root(&c, &[], false, None).unwrap();
        assert_eq!(res.uploaded, 0, "读失败不应上传空内容");
        assert!(
            res.errors.iter().any(|e| e.contains("读取失败")),
            "{:?}",
            res.errors
        );
        assert!(
            srv.requests().iter().all(|l| l.starts_with("GET ")),
            "不应发出上传请求：{:?}",
            srv.requests()
        );
        let after = load_state();
        assert_eq!(
            after.files.get(&key_path).map(String::as_str),
            Some(last.as_str()),
            "状态基线不能被空内容 hash 覆盖"
        );
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(&data);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn 列表查询串与签名规则一致() {
        let srv = MockS3::start(Vec::new());
        let mut c = cfg();
        c.endpoint = srv.url.clone();
        let client = S3Client::new(&c).unwrap();
        assert!(client.list_keys("a b~c").unwrap().is_empty());
        let req = srv.requests().remove(0);
        assert!(
            req.contains("prefix=a%20b~c"),
            "查询串应与 canonical_query 一致：{req}"
        );
        assert!(!req.contains('+'), "{req}");
    }

    #[test]
    fn rename_path_key_迁移同步状态文件键() {
        let d = state_tmp_dir("migrate");
        let file = d.join("sync-state.json");
        // 状态文件不存在：忽略，不凭空创建。
        rename_path_key_at(&file, "/root/a.md", "/root/b.md").unwrap();
        assert!(!file.exists());

        let mut state = SyncState::default();
        state.files.insert("/root/a.md".into(), "h-a".into());
        state.files.insert("/root/keep.md".into(), "h-keep".into());
        state.root = "/root".into();
        state.prefix = "notes".into();
        save_state_at(&file, &state).unwrap();

        rename_path_key_at(&file, "/root/a.md", "/root/b.md").unwrap();
        let after = load_state_at(&file);
        assert!(!after.files.contains_key("/root/a.md"));
        assert_eq!(
            after.files.get("/root/b.md").map(String::as_str),
            Some("h-a")
        );
        assert_eq!(
            after.files.get("/root/keep.md").map(String::as_str),
            Some("h-keep")
        );
        assert_eq!(after.root, "/root");
        assert_eq!(after.prefix, "notes");

        // 目标键已有记录：保留目标已有基线，迁走的源键不覆盖它。
        let mut state = SyncState::default();
        state.files.insert("/root/a.md".into(), "h-a".into());
        state.files.insert("/root/b.md".into(), "h-b".into());
        save_state_at(&file, &state).unwrap();
        rename_path_key_at(&file, "/root/a.md", "/root/b.md").unwrap();
        let after = load_state_at(&file);
        assert_eq!(
            after.files.get("/root/b.md").map(String::as_str),
            Some("h-b")
        );
        assert!(!after.files.contains_key("/root/a.md"));

        // Windows 的 canonicalize 键带 \\?\ 前缀：按去前缀比较，并沿用原写法。
        let mut state = SyncState::default();
        state.files.insert(r"\\?\C:\root\a.md".into(), "h-a".into());
        save_state_at(&file, &state).unwrap();
        rename_path_key_at(&file, r"C:\root\a.md", r"C:\root\b.md").unwrap();
        let after = load_state_at(&file);
        assert_eq!(
            after.files.get(r"\\?\C:\root\b.md").map(String::as_str),
            Some("h-a")
        );
        assert!(!after.files.contains_key(r"\\?\C:\root\a.md"));
        let _ = std::fs::remove_dir_all(&d);
    }
    #[test]
    fn 真实同步状态入口跟随数据目录覆盖_保存迁移() {
        let d = crate::app::settings::use_test_data_dir("s3_real");
        let state = SyncState {
            root: "/root".into(),
            files: [("/root/a.md".to_string(), "h-a".to_string())].into(),
            ..Default::default()
        };
        save_state(&state).unwrap();
        assert_eq!(state_path(), d.join("sync-state.json"));
        rename_path_key("/root/a.md", "/root/b.md").unwrap();
        let after = load_state();
        assert_eq!(
            after.files.get("/root/b.md").map(String::as_str),
            Some("h-a")
        );
        assert!(!after.files.contains_key("/root/a.md"));
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(&d);
    }
    #[test]
    fn 目录确认绑定完整清单和目标() {
        let data = crate::app::settings::use_test_data_dir("s3_plan");
        let root = state_tmp_dir("plan").canonicalize().unwrap();
        let keys: Vec<_> = (1..=14).map(|i| format!("{i}.md")).collect();
        let srv = MockS3::serve(b"old".to_vec(), Some(keys.clone()), false);
        let mut c = cfg();
        c.root = root.display().to_string();
        c.endpoint = srv.url.clone();
        c.prefix.clear();
        let mut state = scoped_state(&c).unwrap();
        for key in keys {
            state
                .files
                .insert(root.join(key).display().to_string(), sha256_hex(b"old"));
        }
        save_state(&state).unwrap();
        std::fs::write(root.join("14.md"), "old").unwrap();
        let first = sync_root(&c, &[], false, None).unwrap();
        assert_eq!(first.pending_delete_names.len(), 13, "{:?}", first.errors);
        assert!(first
            .pending_delete_names
            .contains(&"删除远端：13.md".to_owned()));
        std::fs::remove_file(root.join("14.md")).unwrap();
        let changed = sync_root(&c, &[], true, Some(&first.pending_plan)).unwrap();
        assert_eq!(changed.pending_deletes, 14);
        assert_ne!(first.pending_plan, changed.pending_plan);
        c.bucket = "another".into();
        let other = sync_root(&c, &[], true, Some(&changed.pending_plan)).unwrap();
        assert_eq!(other.pending_deletes, 0);
        assert_eq!(other.planned_download_names.len(), 14);
        assert_ne!(other.sync_target, changed.sync_target);
        assert!(srv.requests().iter().all(|l| l.starts_with("GET ")));
        c.bucket = "notes".into();
        let done = sync_root(&c, &[], true, Some(&changed.pending_plan)).unwrap();
        assert_eq!(done.deleted_remote, 14, "{:?}", done.errors);
        assert!(done.pending_plan.is_empty());
        assert!(load_state().files.is_empty());
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(data);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn 删除冲突及条件失败保留基线且预览零写入() {
        let data = crate::app::settings::use_test_data_dir("s3_conditions");
        let root = state_tmp_dir("conditions").canonicalize().unwrap();
        let srv = MockS3::serve(
            b"new".to_vec(),
            Some(vec!["changed.md".into(), "race.md".into()]),
            true,
        );
        let mut c = cfg();
        c.root = root.display().to_string();
        c.endpoint = srv.url.clone();
        c.prefix.clear();
        let mut state = scoped_state(&c).unwrap();
        for (name, content) in [
            ("changed.md", "old"),
            ("race.md", "new"),
            ("gone.md", "old"),
        ] {
            state.files.insert(
                root.join(name).display().to_string(),
                sha256_hex(content.as_bytes()),
            );
        }
        save_state(&state).unwrap();
        let gone = root.join("gone.md");
        std::fs::write(&gone, "old").unwrap();
        std::fs::write(root.join("added.md"), "added").unwrap();
        let plan = sync_root(&c, &[], true, None).unwrap();
        assert_eq!(plan.planned_conflict_names, ["changed.md"]);
        assert_eq!(plan.planned_upload_names, ["added.md"]);
        assert!(plan
            .pending_delete_names
            .contains(&"本地移入回收站：gone.md".to_owned()));
        assert_eq!(plan.pending_deletes, 2);
        assert!(gone.is_file());
        let opened = [gone.display().to_string()];
        let revised = sync_root(&c, &opened, true, Some(&plan.pending_plan)).unwrap();
        assert_eq!(revised.planned_skip_names, ["gone.md"]);
        assert_eq!(revised.pending_deletes, 1);
        assert!(srv.requests().iter().all(|l| l.starts_with("GET ")));
        let done = sync_root(&c, &opened, true, Some(&revised.pending_plan)).unwrap();
        assert_eq!(done.deleted_remote, 0);
        assert_eq!(done.conflicts, 2);
        assert_eq!(done.uploaded, 1);
        let requests = srv.requests();
        let deletes: Vec<_> = requests
            .iter()
            .filter(|l| l.starts_with("DELETE "))
            .collect();
        assert_eq!(deletes.len(), 1);
        assert!(deletes[0].contains("/race.md ") && deletes[0].ends_with("conditional"));
        assert!(!requests
            .iter()
            .any(|l| l.starts_with("PUT ") && l.contains("gone.md")));
        assert_eq!(
            load_state().files[&root.join("race.md").display().to_string()],
            sha256_hex(b"new")
        );
        let old_target = state.target;
        c.endpoint = "https://other.example.com".into();
        assert_ne!(old_target, scoped_state(&c).unwrap().target);
        assert!(scoped_state(&c).unwrap().files.is_empty());
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(data);
        let _ = std::fs::remove_dir_all(root);
    }
    #[test]
    fn 单文件条件上传且不复活未修改稿() {
        let data = crate::app::settings::use_test_data_dir("s3_one_conditions");
        let root = state_tmp_dir("one_conditions").canonicalize().unwrap();
        let path = root.join("note.md").display().to_string();
        std::fs::write(&path, b"old").unwrap();
        let mut c = cfg();
        c.root = root.display().to_string();
        c.prefix.clear();
        let missing = MockS3::serve(Vec::new(), Some(Vec::new()), false);
        c.endpoint = missing.url.clone();
        assert_eq!(sync_file(&c, &path, b"old").unwrap().action, "uploaded");
        assert_eq!(sync_file(&c, &path, b"old").unwrap().action, "conflict");
        let puts: Vec<_> = missing
            .requests()
            .into_iter()
            .filter(|l| l.starts_with("PUT "))
            .collect();
        assert_eq!(puts.len(), 1);
        assert!(puts[0].ends_with("create-only"));
        let existing = MockS3::start(b"old".to_vec());
        c.endpoint = existing.url.clone();
        assert_eq!(sync_file(&c, &path, b"old").unwrap().action, "in_sync");
        assert_eq!(sync_file(&c, &path, b"new").unwrap().action, "uploaded");
        assert!(existing
            .requests()
            .iter()
            .any(|l| l.starts_with("PUT ") && l.ends_with("conditional")));
        let race = MockS3::serve(b"old".to_vec(), None, true);
        c.endpoint = race.url.clone();
        assert_eq!(sync_file(&c, &path, b"old").unwrap().action, "in_sync");
        assert!(sync_file(&c, &path, b"new").unwrap_err().contains("412"));
        assert_eq!(load_state().files[&path], sha256_hex(b"old"));
        assert_eq!(
            race.requests()
                .iter()
                .filter(|l| l.starts_with("PUT "))
                .count(),
            1
        );
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(data);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn 跨目标执行后切回恢复旧版基线且重命名同步迁移() {
        let data = crate::app::settings::use_test_data_dir("s3_restore_targets");
        let root = state_tmp_dir("restore_targets").canonicalize().unwrap();
        let path = root.join("note.md").display().to_string();
        let new = root.join("renamed.md").display().to_string();
        let srv = MockS3::serve(b"B".to_vec(), Some(vec!["note.md".into()]), false);
        let mut c = cfg();
        c.endpoint = srv.url.clone();
        c.root = root.display().to_string();
        c.prefix.clear();
        let a = scoped_state(&c).unwrap();
        let legacy = serde_json::json!({"target":a.target,"root":a.root,"prefix":a.prefix,"files":{(path.clone()):sha256_hex(b"A")}});
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(state_path(), legacy.to_string()).unwrap();
        std::fs::write(&path, b"B").unwrap();
        c.bucket = "other".into();
        let plan = sync_root(&c, &[], false, None).unwrap();
        let done = sync_root(&c, &[], false, Some(&plan.pending_plan)).unwrap();
        assert_eq!(done.in_sync, 1, "{:?}", done.errors);
        assert_eq!(load_state().files[&path], sha256_hex(b"B"));
        std::fs::rename(&path, &new).unwrap();
        rename_path_key(&path, &new).unwrap();
        assert_eq!(scoped_state(&c).unwrap().files[&new], sha256_hex(b"B"));
        c.bucket = "notes".into();
        let restored = scoped_state(&c).unwrap();
        assert_eq!(restored.files[&new], sha256_hex(b"A"));
        assert!(!restored.files.contains_key(&path));
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(data);
        let _ = std::fs::remove_dir_all(root);
    }
}
