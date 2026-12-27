//! 图片存盘：把粘贴/拖入的图片写到文档旁边，返回能写进 markdown 的相对路径。
//!
//! 相对路径是**相对文档所在目录**的（Typora 的做法），
//! 这样文档整体挪走或连同图片一起提交到 git 时都不会断链。

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// 允许的图片扩展名白名单——**不信任前端传进来的扩展名**。
const EXT_WHITELIST: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];

/// 图片存盘后的结果。
#[derive(serde::Serialize, Clone, Debug)]
pub struct SavedImage {
    /// 落盘的绝对路径
    pub abs_path: String,
    /// 写进 markdown 的**相对路径**（正斜杠，如 "notes.assets/1712345678901-a1b2c3d4.png"）
    pub rel_path: String,
}

/// 把图片字节存到文档旁边。
///
/// `folder` 为空 → 默认 `<文档所在目录>/<文档文件名去扩展名>.assets/`；
/// `folder` 非空 → 相对**文档所在目录**的子目录（也允许是多级，如 "img/sub"）。
///
/// `ext` 是扩展名（不带点，如 "png"）。
pub fn save_image_near(
    doc_path: &str,
    bytes: &[u8],
    ext: &str,
    folder: &str,
) -> Result<SavedImage, String> {
    let ext = ext.trim().to_ascii_lowercase();
    if !EXT_WHITELIST.contains(&ext.as_str()) {
        return Err(format!("不支持的图片格式：{ext}"));
    }
    if doc_path.trim().is_empty() {
        return Err("文档还没保存，先存盘（Ctrl+S）再插图".to_string());
    }

    let doc = Path::new(doc_path);
    // 文档没写目录（"notes.md"）时按当前目录算
    let doc_dir = doc
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    if !doc_dir.is_dir() {
        return Err(format!("文档所在目录不存在：{}", doc_dir.display()));
    }

    // 子目录名（相对文档目录，写进 markdown 时用正斜杠）
    let rel_dir = if folder.trim().is_empty() {
        let stem = doc
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or_else(|| format!("文档路径无效：{doc_path}"))?;
        format!("{stem}.assets")
    } else {
        check_subdir(folder)?
    };

    let dir = doc_dir.join(&rel_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录 {} 失败：{e}", dir.display()))?;

    let (name, path) = write_new(&dir, &ext, bytes)?;
    let abs = std::path::absolute(&path)
        .map_err(|e| format!("取绝对路径 {} 失败：{e}", path.display()))?;

    Ok(SavedImage {
        abs_path: abs.to_string_lossy().into_owned(),
        rel_path: format!("{rel_dir}/{name}"),
    })
}

/// 读文档目录里的一张图。`src` 可以是相对路径或绝对路径，解析后必须仍在文档目录中。
///
/// 不走 asset 协议：那个范围一旦放开就收不回来，后面打开的笔记还能用它读之前的目录。
pub fn read_image_in_doc(doc_path: &str, src: &str) -> Result<Vec<u8>, String> {
    let path = image_path_in_doc(doc_path, src)?;
    std::fs::read(&path).map_err(|e| format!("读取图片失败：{e}"))
}

/// Markdown 渲染器把中文、空格等转为 URL 转义。只解一层 UTF-8，
/// 不把转义的分隔符或盘符变成路径结构，解码后仍需通过原有目录校验。
pub(super) fn local_image_url(src: &str) -> std::borrow::Cow<'_, str> {
    use std::borrow::Cow;
    if !src.contains('%') {
        return Cow::Borrowed(src);
    }
    let Ok(decoded) = percent_encoding::percent_decode_str(src).decode_utf8() else {
        return Cow::Borrowed(src);
    };
    if decoded
        .matches(['/', '\\', ':', '\0'])
        .ne(src.matches(['/', '\\', ':', '\0']))
        || decoded
            .split(['/', '\\'])
            .zip(src.split(['/', '\\']))
            .any(|(part, original)| part != original && matches!(part, "." | ".."))
    {
        return Cow::Borrowed(src);
    }
    decoded
}

fn image_path_in_doc(doc_path: &str, src: &str) -> Result<PathBuf, String> {
    if doc_path.trim().is_empty() {
        return Err("文档还没保存，先存盘再显示本地图片".to_string());
    }
    let decoded = local_image_url(src.trim());
    let src = decoded.as_ref();
    if src.is_empty() || src.contains('\0') {
        return Err("图片路径无效".to_string());
    }
    let lower = src.to_ascii_lowercase();
    if lower.starts_with("http:")
        || lower.starts_with("https:")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("asset:")
        || lower.starts_with("//")
    {
        return Err("不是文档目录里的图片".to_string());
    }
    let doc_dir = Path::new(doc_path)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let doc_dir = std::fs::canonicalize(doc_dir).map_err(|e| format!("文档目录无效：{e}"))?;
    let joined = if Path::new(src).is_absolute() {
        PathBuf::from(src)
    } else {
        doc_dir.join(src)
    };
    let real = std::fs::canonicalize(&joined).map_err(|_| "图片不在文档目录里".to_string())?;
    if !contained(&doc_dir, &real) {
        return Err("图片不在文档目录里".to_string());
    }
    Ok(real)
}

/// `file` 必须是 `dir` 下面的文件，不能只是字符串前缀（`docs` 不能盖住 `docs-secret`），
/// 且按组件精确比较——大小写折叠会让 Linux 大小写敏感卷上的 `/Docs` 冒充 `/docs`。
fn contained(dir: &Path, file: &Path) -> bool {
    file.strip_prefix(dir)
        .map(|rel| !rel.as_os_str().is_empty())
        .unwrap_or(false)
}

/// 校验图片子目录：必须是文档目录下的**相对**路径，且不能含 ".."（防目录穿越）。
fn check_subdir(folder: &str) -> Result<String, String> {
    let mut parts: Vec<String> = Vec::new();
    for c in Path::new(folder.trim()).components() {
        match c {
            Component::Normal(s) => parts.push(s.to_string_lossy().into_owned()),
            Component::CurDir => {}
            Component::ParentDir => return Err(format!("图片目录不能超出文档目录：{folder}")),
            Component::RootDir | Component::Prefix(_) => {
                return Err(format!("图片目录必须是相对路径：{folder}"))
            }
        }
    }
    if parts.is_empty() {
        return Err(format!("图片目录无效：{folder}"));
    }
    Ok(parts.join("/"))
}

/// 在 `dir` 里写一个新文件；同名就加 -1、-2…
///
/// 用 `create_new` 保证**绝不覆盖**已有文件（而不是先查再写，那有竞态）。
fn write_new(dir: &Path, ext: &str, bytes: &[u8]) -> Result<(String, PathBuf), String> {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let rand = rand_hex8();
    for n in 0..100u32 {
        let name = if n == 0 {
            format!("{ts}-{rand}.{ext}")
        } else {
            format!("{ts}-{rand}-{n}.{ext}")
        };
        let path = dir.join(&name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                f.write_all(bytes)
                    .map_err(|e| format!("写入 {} 失败：{e}", path.display()))?;
                return Ok((name, path));
            }
            // 同名了 → 换名重试
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("写入 {} 失败：{e}", path.display())),
        }
    }
    Err("写入图片失败：文件名冲突过多".to_string())
}

/// 8 位十六进制随机后缀：没有 rand 依赖，借 `RandomState` 的随机种子 + 时间戳凑。
pub(crate) fn rand_hex8() -> String {
    let mut h = RandomState::new().build_hasher();
    h.write_u64(std::process::id() as u64);
    h.write_u64(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0),
    );
    format!("{:08x}", h.finish() as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每个测试一个独立临时目录（进程号 + 测试名），跑完删掉。
    fn tmp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("md_editor_media_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn 存到文档旁边并给出相对路径() {
        let d = tmp_dir("near");
        let doc = d.join("notes.md");
        std::fs::write(&doc, "# 标题\n").unwrap();

        let r = save_image_near(doc.to_str().unwrap(), b"png-bytes", "png", "").unwrap();
        assert!(
            r.rel_path.starts_with("notes.assets/"),
            "rel_path 不对：{}",
            r.rel_path
        );
        assert!(r.rel_path.ends_with(".png"));
        assert!(Path::new(&r.abs_path).is_absolute());

        let p = d.join(&r.rel_path);
        assert!(p.is_file(), "图片没落到磁盘：{}", p.display());
        assert_eq!(std::fs::read(&p).unwrap(), b"png-bytes");
        assert_eq!(std::fs::read(&r.abs_path).unwrap(), b"png-bytes");

        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 自定义子目录落在文档目录下() {
        let d = tmp_dir("folder");
        let doc = d.join("notes.md");
        std::fs::write(&doc, "").unwrap();

        // 大写扩展名也要认（统一转小写）
        let r = save_image_near(doc.to_str().unwrap(), b"x", "PNG", "img").unwrap();
        assert!(
            r.rel_path.starts_with("img/"),
            "rel_path 不对：{}",
            r.rel_path
        );
        assert!(r.rel_path.ends_with(".png"));
        assert!(d.join("img").is_dir());
        assert!(d.join(&r.rel_path).is_file());

        // 多级子目录也允许
        let r2 = save_image_near(doc.to_str().unwrap(), b"x", "png", "img/sub").unwrap();
        assert!(r2.rel_path.starts_with("img/sub/"), "{}", r2.rel_path);
        assert!(d.join("img").join("sub").is_dir());
        assert!(d.join(&r2.rel_path).is_file());

        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 目录穿越被拒() {
        let d = tmp_dir("escape");
        let doc = d.join("notes.md");
        std::fs::write(&doc, "").unwrap();

        let e = save_image_near(doc.to_str().unwrap(), b"x", "png", "../逃逸").unwrap_err();
        assert!(e.contains("超出文档目录"), "错误信息不对：{e}");
        // 绝对路径同样不行（Windows 是盘符，Unix 是根目录——写死 Windows 路径在 Unix 上不算绝对路径）
        let abs = if cfg!(windows) { "C:\\temp" } else { "/tmp" };
        let e2 = save_image_near(doc.to_str().unwrap(), b"x", "png", abs).unwrap_err();
        assert!(e2.contains("相对路径"), "错误信息不对：{e2}");

        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 不认识的扩展名被拒() {
        let d = tmp_dir("ext");
        let doc = d.join("notes.md");
        std::fs::write(&doc, "").unwrap();

        let e = save_image_near(doc.to_str().unwrap(), b"x", "exe", "").unwrap_err();
        assert!(e.contains("不支持"), "错误信息不对：{e}");
        // 没落任何文件
        assert!(!d.join("notes.assets").exists());

        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn contained按路径组件精确比较且不折叠大小写() {
        assert!(contained(Path::new("/a/docs"), Path::new("/a/docs/x.png")));
        assert!(!contained(
            Path::new("/a/docs"),
            Path::new("/a/docs-secret/x.png")
        ));
        assert!(!contained(Path::new("/a/docs"), Path::new("/a/Docs/x.png")));
        assert!(!contained(Path::new("/a/docs"), Path::new("/a/docs")));
    }

    #[test]
    fn 连存两次不覆盖() {
        let d = tmp_dir("twice");
        let doc = d.join("notes.md");
        std::fs::write(&doc, "").unwrap();

        let a = save_image_near(doc.to_str().unwrap(), b"AAA", "png", "").unwrap();
        let b = save_image_near(doc.to_str().unwrap(), b"BBB", "png", "").unwrap();
        assert_ne!(a.rel_path, b.rel_path, "两次存盘文件名撞了");
        assert_eq!(std::fs::read(d.join(&a.rel_path)).unwrap(), b"AAA");
        assert_eq!(std::fs::read(d.join(&b.rel_path)).unwrap(), b"BBB");

        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn local_images_accept_encoded_names_without_changing_path_structure() {
        let dir = tmp_dir("encoded");
        let doc = dir.join("稿.md");
        std::fs::write(dir.join("图 1.png"), b"PNG").unwrap();
        for src in ["图 1.png", "%E5%9B%BE%201.png", "./%E5%9B%BE%201.png"] {
            assert_eq!(
                read_image_in_doc(doc.to_str().unwrap(), src).unwrap(),
                b"PNG"
            );
        }
        assert_eq!(local_image_url("a%2520b.png"), "a%20b.png");
        for src in [
            "%2e%2e/other.png",
            "%2fetc",
            "x%5cy",
            "c%3Afoo",
            "%00",
            "%FF",
        ] {
            assert_eq!(local_image_url(src), src);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 本地图片出了文档目录就读不到() {
        let d = tmp_dir("imgscope");
        let doc = d.join("notes.md");
        std::fs::write(&doc, "").unwrap();
        std::fs::write(d.join("a.png"), b"PNG").unwrap();
        let outside = tmp_dir("imgout");
        let secret = outside.join("secret.png");
        std::fs::write(&secret, b"SECRET").unwrap();

        assert_eq!(
            read_image_in_doc(doc.to_str().unwrap(), "a.png").unwrap(),
            b"PNG"
        );
        let up = format!(
            "../{}/secret.png",
            outside.file_name().unwrap().to_string_lossy()
        );
        let escaped = read_image_in_doc(doc.to_str().unwrap(), &up).unwrap_err();
        assert!(escaped.contains("文档目录"), "{escaped}");
        let abs = read_image_in_doc(doc.to_str().unwrap(), secret.to_str().unwrap()).unwrap_err();
        assert!(abs.contains("文档目录"), "{abs}");
        assert_eq!(std::fs::read(&secret).unwrap(), b"SECRET");

        let _ = std::fs::remove_dir_all(&d);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn 没存盘的文档明确报错() {
        // 新建文档还没存盘 → 没有"文档所在目录" → 明确告诉用户先存盘。
        let e = save_image_near("", b"x", "png", "").unwrap_err();
        assert!(e.contains("先存盘"), "错误信息不对：{e}");
    }

    #[test]
    fn 文档目录不存在时报错() {
        let d = tmp_dir("nodir");
        let doc = d.join("missing").join("notes.md");

        let e = save_image_near(doc.to_str().unwrap(), b"x", "png", "").unwrap_err();
        assert!(e.contains("不存在"), "错误信息不对：{e}");

        let _ = std::fs::remove_dir_all(&d);
    }
}
