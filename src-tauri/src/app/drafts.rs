//! 崩溃草稿：写在应用数据目录的 drafts/，不进版本历史，也不写用户的文件。

use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::atomic::atomic_write;

// 欢迎页确认后校验版本和移动正文必须与草稿写入互斥。
static CHANGES: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DraftInfo {
    pub key: String,
    pub error: Option<String>,
    pub path: String,
    pub title: String,
    pub mtime_ms: u64,
    // 字符串保留亚毫秒精度，避免跨 JS 边界时丢失整数精度。
    pub revision: String,
}

#[derive(Serialize, Deserialize)]
pub struct DraftMeta {
    pub path: String,
    pub title: String,
    pub mtime_ms: u64,
}

fn drafts_root() -> PathBuf {
    super::settings::data_dir().join("drafts")
}

fn safe_key(key: &str) -> Result<String, String> {
    if key.is_empty()
        || key.len() > 200
        || key.contains('/')
        || key.contains('\\')
        || key.contains("..")
    {
        return Err("草稿键无效".into());
    }
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("草稿键无效".into());
    }
    Ok(key.to_string())
}

fn listed_key(key: &str) -> bool {
    key.starts_with("untitled-")
        || key
            .strip_prefix('p')
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_hexdigit()))
}

fn revision(info: &std::fs::Metadata) -> Option<String> {
    let time = info.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    #[cfg(unix)]
    let inode = std::os::unix::fs::MetadataExt::ino(info);
    #[cfg(not(unix))]
    let inode = 0;
    Some(format!("{}-{}-{inode}", time.as_nanos(), info.len()))
}

pub fn write_draft(key: &str, path: &str, title: &str, text: &str) -> Result<(), String> {
    let _guard = crate::lock(&CHANGES);
    write_unlocked(key, path, title, text)
}

pub(crate) fn write_snapshot(
    key: &str,
    path: &str,
    title: &str,
    body: &super::files::SaveBody,
) -> Result<(), String> {
    let _guard = crate::lock(&CHANGES);
    store_unlocked(key, path, title, |target| {
        super::atomic::atomic_write_with_commit(
            target,
            |f| body.write_draft(f),
            |(), replace| replace(),
        )
    })
}

fn write_unlocked(key: &str, path: &str, title: &str, text: &str) -> Result<(), String> {
    store_unlocked(key, path, title, |target| {
        atomic_write(target, text.as_bytes())
    })
}

fn store_unlocked(
    key: &str,
    path: &str,
    title: &str,
    write: impl FnOnce(&std::path::Path) -> Result<(), String>,
) -> Result<(), String> {
    let key = safe_key(key)?;
    let dir = drafts_root();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建草稿目录失败：{e}"))?;
    // 旧路径键只有 32 位。即使发生碰撞也不能先写掉别人的正文。
    if key.starts_with('p') || !path.is_empty() {
        if let Some((_, existing)) = open_draft(&dir, &key)? {
            if existing.path.is_empty() || existing.path != path {
                return Err("草稿路径不匹配，已保留原草稿，请从欢迎页恢复".into());
            }
        }
    }
    let meta = DraftMeta {
        path: path.to_string(),
        title: title.to_string(),
        mtime_ms: now_ms(),
    };
    let json = serde_json::to_string(&meta).map_err(|e| e.to_string())?;
    // 先写正文再写 meta：两步之间崩溃时旧 meta 不会把旧正文伪装成最新草稿。
    write(&dir.join(format!("{key}.md")))?;
    atomic_write(&dir.join(format!("{key}.json")), json.as_bytes())?;
    Ok(())
}

pub fn read_draft(key: &str) -> Result<Option<(String, DraftMeta)>, String> {
    let key = safe_key(key)?;
    let Some((mut file, meta)) = open_draft(&drafts_root(), &key)? else {
        return Ok(None);
    };
    let mut text = String::new();
    file.read_to_string(&mut text)
        .map_err(|e| format!("读取草稿正文 {key} 失败：{e}"))?;
    Ok(Some((text, meta)))
}

// 列表与恢复共用检查；枚举时只打开正文，不把所有正文载入内存。
fn open_draft(dir: &Path, key: &str) -> Result<Option<(std::fs::File, DraftMeta)>, String> {
    let file = match std::fs::File::open(dir.join(format!("{key}.md"))) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("打开草稿正文 {key} 失败：{e}")),
    };
    let info = file
        .metadata()
        .map_err(|e| format!("检查草稿正文 {key} 失败：{e}"))?;
    if !info.is_file() {
        return Err(format!("草稿正文 {key} 不是普通文件"));
    }
    let fallback = |reason: &str| DraftMeta {
        path: String::new(),
        title: format!("未命名草稿（元数据{reason}，可恢复正文）"),
        mtime_ms: 0,
    };
    let mut meta = match std::fs::read(dir.join(format!("{key}.json"))) {
        Ok(bytes) => {
            serde_json::from_slice::<DraftMeta>(&bytes).unwrap_or_else(|_| fallback("损坏"))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => fallback("缺失"),
        Err(e) => return Err(format!("读取草稿元数据 {key} 失败：{e}")),
    };
    // 正文先于元数据写入，崩溃后以实际正文时间为准。
    if let Ok(modified) = info.modified() {
        meta.mtime_ms = modified
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
    }
    Ok(Some((file, meta)))
}

fn file_mtime_ms(path: &Path) -> Option<u64> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(
        modified
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
    )
}

/// 仅提供时间顺序提示。外部修改可能晚于草稿，恢复由正文差异决定。
pub fn draft_is_newer(path: &str, draft_mtime_ms: u64) -> bool {
    let Some(file_ms) = file_mtime_ms(Path::new(path)) else {
        return true;
    };
    draft_mtime_ms > file_ms
}

pub fn delete_draft(key: &str) -> Result<(), String> {
    let _guard = crate::lock(&CHANGES);
    let key = safe_key(key)?;
    let dir = drafts_root();
    for ext in ["json", "md"] {
        if let Err(e) = std::fs::remove_file(dir.join(format!("{key}.{ext}"))) {
            if e.kind() != ErrorKind::NotFound {
                return Err(format!("删除草稿 {key}.{ext} 失败：{e}"));
            }
        }
    }
    Ok(())
}

/// 只移动确认时列出的草稿。原文路径只参与比对，绝不用作移动源或恢复目标。
pub fn trash_listed(entry: &DraftInfo) -> Result<(), String> {
    let _guard = crate::lock(&CHANGES);
    let key = safe_key(&entry.key)?;
    if entry.error.is_some() || !listed_key(&key) {
        return Err("无法清除未识别的草稿".into());
    }
    let dir = drafts_root();
    let file = dir.join(format!("{key}.md"));
    let info = std::fs::symlink_metadata(&file).map_err(|e| format!("检查草稿失败：{e}"))?;
    if !info.is_file() {
        return Err("草稿已移除或不是普通文件".into());
    }
    if revision(&info).as_ref() != Some(&entry.revision) {
        return Err("草稿已变化，已保留供重新确认".into());
    }
    let (_, meta) = read_draft(&key)?.ok_or("草稿已不存在")?;
    let title = if meta.title.is_empty() {
        "未命名"
    } else {
        &meta.title
    };
    if meta.mtime_ms != entry.mtime_ms
        || meta.path != entry.path
        || title != entry.title
        || (key.starts_with("untitled-") && !meta.path.is_empty())
    {
        return Err("草稿已变化，已保留供重新确认".into());
    }
    super::trash::move_draft(&file, title)?;
    // 列表以正文为准。仅在正文已安全进入回收站后收拾旧索引。
    let _ = std::fs::remove_file(dir.join(format!("{key}.json")));
    Ok(())
}

pub(super) fn restore_copy(id: &str, title: &str, text: &str) -> Result<(), String> {
    let _guard = crate::lock(&CHANGES);
    let key = safe_key(&format!("untitled-restored-{id}"))?;
    for ext in ["md", "json"] {
        if drafts_root()
            .join(format!("{key}.{ext}"))
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            return Err("已恢复过这份草稿，请在首页查看".into());
        }
    }
    write_unlocked(&key, "", title, text)
}

pub fn list_untitled() -> Result<Vec<DraftInfo>, String> {
    untitled_in(&drafts_root())
}

/// 沿用旧命令名。按正文枚举，原文件改名、丢失或更新都不影响找回。
fn untitled_in(dir: &Path) -> Result<Vec<DraftInfo>, String> {
    let rd = match std::fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("读取草稿目录失败：{e}")),
    };
    let mut out = Vec::new();
    for entry in rd {
        let ent = entry.map_err(|e| format!("枚举草稿失败：{e}"))?;
        let name = ent.file_name();
        let Some(key) = name.to_str().and_then(|n| n.strip_suffix(".md")) else {
            continue;
        };
        if !listed_key(key) || safe_key(key).is_err() {
            continue;
        }
        let (file, meta) = match open_draft(dir, key) {
            Ok(Some(pair)) => pair,
            Ok(None) => continue,
            Err(error) => {
                out.push(DraftInfo {
                    key: key.to_owned(),
                    error: Some(error),
                    title: "草稿暂时不可读".into(),
                    path: String::new(),
                    mtime_ms: 0,
                    revision: String::new(),
                });
                continue;
            }
        };
        if key.starts_with("untitled-") && !meta.path.is_empty() {
            continue;
        }
        out.push(DraftInfo {
            key: key.to_string(),
            error: None,
            revision: file
                .metadata()
                .ok()
                .and_then(|m| revision(&m))
                .unwrap_or_default(),
            path: meta.path,
            title: if meta.title.is_empty() {
                "未命名".into()
            } else {
                meta.title
            },
            mtime_ms: meta.mtime_ms,
        });
    }
    out.sort_by_key(|b| std::cmp::Reverse(b.mtime_ms));
    Ok(out)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 首页清除只移动草稿_恢复为副本且不覆盖同名新稿() {
        use crate::app::trash;
        let d = crate::app::settings::use_test_data_dir("draft_trash_copy");
        let original = d.join("随笔.md");
        std::fs::write(&original, "磁盘原件").unwrap();
        let path = original.to_str().unwrap();
        write_draft("pabc", path, "随笔", "未保存\n第二段").unwrap();
        let entry = list_untitled().unwrap().pop().unwrap();
        trash_listed(&entry).unwrap();
        assert!(list_untitled().unwrap().is_empty());
        assert!(trash_listed(&entry).is_err());
        let item = trash::list().pop().unwrap();
        assert!(item.is_draft && item.original_path.is_empty());
        write_draft("pabc", path, "随笔", "新稿").unwrap();
        assert_eq!(trash::restore(&item.id).unwrap(), "");
        assert!(trash::list().is_empty());
        assert_eq!(list_untitled().unwrap().len(), 2);
        let key = format!("untitled-restored-{}", item.id);
        let (copy, meta) = read_draft(&key).unwrap().unwrap();
        assert_eq!(copy, "未保存\n第二段");
        assert!(meta.path.is_empty());
        assert_eq!(meta.title, "随笔");
        assert_eq!(read_draft("pabc").unwrap().unwrap().0, "新稿");
        assert_eq!(std::fs::read_to_string(original).unwrap(), "磁盘原件");
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn 草稿确认后被改写或回收站不可用时保留正文() {
        let d = crate::app::settings::use_test_data_dir("draft_trash_guard");
        let key = "untitled-guard";
        write_draft(key, "", "未命名", "旧稿").unwrap();
        let entry = list_untitled().unwrap().pop().unwrap();
        write_draft(key, "", "未命名", "写到一半的新稿").unwrap();
        assert!(trash_listed(&entry).is_err());
        assert!(crate::app::trash::list().is_empty());
        let entry = list_untitled().unwrap().pop().unwrap();
        std::fs::write(d.join("trash"), "无法建目录").unwrap();
        assert!(trash_listed(&entry).is_err());
        assert_eq!(read_draft(key).unwrap().unwrap().0, "写到一半的新稿");
        assert_eq!(list_untitled().unwrap().len(), 1);
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn 草稿键只接受安全文件名() {
        assert!(safe_key("untitled-abc123").is_ok());
        assert!(safe_key("0123456789abcdef").is_ok());
        assert!(safe_key("").is_err());
        assert!(safe_key("../x").is_err());
        assert!(safe_key("a/b").is_err());
        assert!(safe_key("a\\b").is_err());
        assert!(safe_key(&"a".repeat(201)).is_err());
    }

    #[test]
    fn 未命名草稿列表不截断且按时间倒序() {
        let d = std::env::temp_dir().join(format!("md_drafts_list_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        // 7 条真实未命名草稿（超过原来的 5 条上限），再加一条绑定文件的草稿干扰。
        for i in 1..=7u64 {
            let body = d.join(format!("untitled-t{i}.md"));
            std::fs::write(&body, "正文").unwrap();
            std::fs::File::options()
                .write(true)
                .open(body)
                .unwrap()
                .set_modified(UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000 + i * 10))
                .unwrap();
            let meta = DraftMeta {
                path: String::new(),
                title: format!("草稿{i}"),
                mtime_ms: 1_000 + i,
            };
            std::fs::write(
                d.join(format!("untitled-t{i}.json")),
                serde_json::to_vec(&meta).unwrap(),
            )
            .unwrap();
        }
        std::fs::write(d.join("untitled-t8.md"), "已绑定").unwrap();
        let bound = DraftMeta {
            path: "/tmp/real.md".into(),
            title: "已保存文档".into(),
            mtime_ms: 9_999,
        };
        std::fs::write(
            d.join("untitled-t8.json"),
            serde_json::to_vec(&bound).unwrap(),
        )
        .unwrap();
        std::fs::write(d.join("other-t9.json"), b"not json").unwrap();

        let list = untitled_in(&d).unwrap();
        assert_eq!(list.len(), 7, "7 条未命名草稿都应返回，不能截断到 5");
        assert_eq!(list[0].key, "untitled-t7");
        assert_eq!(list[6].key, "untitled-t1");
        assert!(list
            .iter()
            .all(|x| x.path.is_empty() && x.title.starts_with("草稿")));
        assert!(
            list.windows(2).all(|w| w[0].mtime_ms >= w[1].mtime_ms),
            "应按 mtime 倒序"
        );
        let _ = std::fs::remove_dir_all(&d);
    }
    #[test]
    fn 草稿先写正文再写meta_写meta失败时正文已是新的() {
        let d = crate::app::settings::use_test_data_dir("drafts_order");
        write_draft("order", "", "旧", "旧正文").unwrap();
        let dir = d.join("drafts");
        // 把 meta 文件换成同名目录 → 写 meta 必然失败。
        std::fs::remove_file(dir.join("order.json")).unwrap();
        std::fs::create_dir(dir.join("order.json")).unwrap();
        assert!(write_draft("order", "", "新", "新正文").is_err());
        assert_eq!(
            std::fs::read_to_string(dir.join("order.md")).unwrap(),
            "新正文"
        );
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 草稿新旧比较用正文文件时间() {
        let d = crate::app::settings::use_test_data_dir("drafts_mtime");
        write_draft("mtime", "", "标题", "正文").unwrap();
        let body = d.join("drafts").join("mtime.md");
        let target = UNIX_EPOCH + std::time::Duration::from_millis(1_900_000_000_000);
        std::fs::File::options()
            .write(true)
            .open(&body)
            .unwrap()
            .set_modified(target)
            .unwrap();
        let (_, meta) = read_draft("mtime").unwrap().unwrap();
        let body_ms = file_mtime_ms(&body).unwrap();
        assert_eq!(meta.mtime_ms, body_ms, "应返回正文文件的 mtime");
        let doc = d.join("note.md");
        std::fs::write(&doc, "旧").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&doc)
            .unwrap()
            .set_modified(target - std::time::Duration::from_secs(10))
            .unwrap();
        assert!(draft_is_newer(doc.to_str().unwrap(), meta.mtime_ms));
        std::fs::File::options()
            .write(true)
            .open(&doc)
            .unwrap()
            .set_modified(target + std::time::Duration::from_secs(10))
            .unwrap();
        assert!(!draft_is_newer(doc.to_str().unwrap(), meta.mtime_ms));
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 真实草稿入口跟随数据目录覆盖_写入读取列出删除() {
        let d = crate::app::settings::use_test_data_dir("drafts_real");
        write_draft("untitled-real", "", "真实草稿", "正文内容").unwrap();
        let list = list_untitled().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].key, "untitled-real");
        let (text, meta) = read_draft("untitled-real").unwrap().unwrap();
        assert_eq!(text, "正文内容");
        assert_eq!(meta.title, "真实草稿");
        delete_draft("untitled-real").unwrap();
        assert!(read_draft("untitled-real").unwrap().is_none());
        assert!(list_untitled().unwrap().is_empty());
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 元数据丢失或损坏仍能从正文恢复() {
        let d = crate::app::settings::use_test_data_dir("drafts_fallback");
        let dir = drafts_root();
        assert!(list_untitled().unwrap().is_empty());
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("untitled-orphan.json"), "{}").unwrap();
        std::fs::write(dir.join("p123.md"), "绑定路径").unwrap();
        std::fs::write(dir.join("untitled-bad.json"), [0xff_u8]).unwrap();
        for (key, reason) in [("untitled-missing", "缺失"), ("untitled-bad", "损坏")] {
            std::fs::write(dir.join(format!("{key}.md")), "可恢复内容").unwrap();
            let list = list_untitled().unwrap();
            let entry = list.iter().find(|item| item.key == key).unwrap();
            assert!(entry.title.contains(reason) && entry.title.contains("可恢复正文"));
            let (text, meta) = read_draft(key).unwrap().unwrap();
            assert_eq!(text, "可恢复内容");
            assert_eq!(meta.title, entry.title);
            assert_eq!(meta.mtime_ms, entry.mtime_ms);
        }
        let list = list_untitled().unwrap();
        assert_eq!(list.len(), 3);
        assert!(list.iter().any(|d| d.key == "p123" && d.path.is_empty()));
        delete_draft("untitled-missing").unwrap();
        delete_draft("untitled-missing").unwrap();
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn 原件更新改名丢失仍能找回且拒绝跨路径覆盖() {
        let d = crate::app::settings::use_test_data_dir("drafts_path_safety");
        let doc = d.join("a.md");
        let other = d.join("b.md");
        let path = doc.to_str().unwrap();
        write_draft("pabc", path, "a", "草稿").unwrap();
        std::fs::write(&doc, "外部修改").unwrap();
        let check = || {
            let list = list_untitled().unwrap();
            assert_eq!(list[0].path, path);
            assert_eq!(read_draft("pabc").unwrap().unwrap().0, "草稿");
        };
        check();
        std::fs::rename(&doc, &other).unwrap();
        assert!(write_draft("pabc", other.to_str().unwrap(), "b", "另一稿").is_err());
        check();
        assert_eq!(std::fs::read_to_string(&other).unwrap(), "外部修改");
        std::fs::remove_file(other).unwrap();
        check();
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn 读取和删除错误不能当作草稿不存在() {
        let d = crate::app::settings::use_test_data_dir("drafts_io_error");
        let dir = drafts_root();
        std::fs::create_dir_all(&dir).unwrap();
        let body = dir.join("untitled-io.md");
        let meta = dir.join("untitled-io.json");
        // 用同名目录稳定触发 I/O 错误，即使测试进程有管理员权限。
        std::fs::write(&body, "正文").unwrap();
        std::fs::create_dir(&meta).unwrap();
        assert!(read_draft("untitled-io").is_err());
        write_draft("untitled-valid", "", "正常稿", "可恢复").unwrap();
        let list = list_untitled().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].title, "正常稿");
        assert!(list[1].error.is_some());
        assert!(delete_draft("untitled-io").is_err());
        assert_eq!(std::fs::read_to_string(&body).unwrap(), "正文");
        std::fs::remove_dir(meta).unwrap();
        std::fs::remove_file(&body).unwrap();
        std::fs::create_dir(body).unwrap();
        assert!(read_draft("untitled-io").is_err());
        assert!(list_untitled()
            .unwrap()
            .iter()
            .any(|d| d.key == "untitled-io" && d.error.is_some()));
        assert!(delete_draft("untitled-io").is_err());
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(d);
    }

    #[cfg(unix)]
    #[test]
    fn 草稿目录权限恢复后可重试() {
        use std::os::unix::fs::PermissionsExt;
        let d = crate::app::settings::use_test_data_dir("drafts_permissions");
        write_draft("untitled-locked", "", "权限测试", "正文").unwrap();
        let dir = drafts_root();
        let original = dir.metadata().unwrap().permissions();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o000)).unwrap();
        // 特权进程可能仍可访问，按实际系统调用结果判断。
        let denied =
            std::fs::read_dir(&dir).is_err_and(|e| e.kind() == ErrorKind::PermissionDenied);
        let listed = list_untitled();
        let read = read_draft("untitled-locked");
        std::fs::set_permissions(&dir, original).unwrap();
        if denied {
            assert!(listed.is_err());
            assert!(read.is_err());
        }
        assert_eq!(list_untitled().unwrap().len(), 1);
        assert_eq!(read_draft("untitled-locked").unwrap().unwrap().0, "正文");
        crate::app::settings::clear_test_data_dir();
        let _ = std::fs::remove_dir_all(d);
    }
}
