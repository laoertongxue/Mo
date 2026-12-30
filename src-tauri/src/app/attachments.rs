//! 另存时跟随文稿的本地图片。保持 Markdown 原字节和撤销栈不变。
use super::{
    files::{strip_verbatim, DocSession},
    media,
};
use quick_xml::{events::Event, Reader};
use std::collections::BTreeSet;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

/// 从实际渲染的块取图。代码示例不是附件，引用式图片和 HTML 图片也应计入。
pub fn sources(doc: &DocSession) -> Result<Vec<String>, String> {
    let mut urls = Vec::new();
    for (index, block) in doc.editor.index.blocks.iter().enumerate() {
        let src = block.editing_source(&doc.editor.doc);
        if !src.contains("![") && !src.contains('<') && doc.editor.defs.footnotes.is_empty() {
            continue;
        }
        for html in doc.blocks_html(index, 1) {
            if !html.contains("<img") {
                continue;
            }
            let mut reader = Reader::from_str(&html);
            reader.config_mut().check_end_names = false;
            reader.config_mut().allow_unmatched_ends = true;
            loop {
                let event = reader
                    .read_event()
                    .map_err(|_| "图片标记无法解析，请先检查文稿")?;
                match event {
                    Event::Eof => break,
                    Event::Start(tag) | Event::Empty(tag)
                        if tag.name().as_ref().eq_ignore_ascii_case(b"img") =>
                    {
                        for attr in tag.html_attributes() {
                            let attr = attr.map_err(|_| "图片属性无法解析，请先检查文稿")?;
                            if attr.key.as_ref().eq_ignore_ascii_case(b"src") {
                                let value = attr
                                    .decoded_and_normalized_value(
                                        quick_xml::XmlVersion::Implicit1_0,
                                        reader.decoder(),
                                    )
                                    .map_err(|_| "图片地址无法解析，请先检查文稿")?;
                                urls.push(value.into_owned());
                                break;
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    Ok(urls)
}

#[derive(Debug)]
pub enum CopyError {
    Conflict(PathBuf),
    Failed(String),
}
impl From<String> for CopyError {
    fn from(msg: String) -> Self {
        Self::Failed(msg)
    }
}
impl From<std::io::Error> for CopyError {
    fn from(e: std::io::Error) -> Self {
        Self::Failed(format!("无法复制文稿图片：{e}"))
    }
}

// 仅回收本次独占创建且内容未被其他程序改写的文件。绝不递归清理已有目录。
#[derive(Default)]
struct Copies {
    files: Vec<(PathBuf, [u8; 32])>,
    dirs: Vec<PathBuf>,
}
use sha2::{Digest, Sha256};
impl Drop for Copies {
    fn drop(&mut self) {
        for (path, digest) in &self.files {
            if fs::read(path).is_ok_and(|data| &<[u8; 32]>::from(Sha256::digest(data)) == digest) {
                let _ = fs::remove_file(path);
            }
        }
        for dir in self.dirs.iter().rev() {
            let _ = fs::remove_dir(dir);
        }
    }
}

pub fn save(doc: &mut DocSession, path: &str) -> Result<bool, CopyError> {
    let dst = Path::new(path);
    let base = dst.parent().ok_or("文稿保存位置无效".to_string())?;
    if doc.path.is_empty() || Path::new(&doc.path).parent() == Some(base) {
        return Ok(doc.save_as(path)?);
    }
    // Windows 的授权路径通常不含扩展前缀，canonicalize 返回的子目录却带前缀。
    // 两侧沿用会话路径格式，仍按路径组件核对原授权目录，不跟随它的新指向。
    let base_key = PathBuf::from(strip_verbatim(base));
    let mut copies = Copies::default();
    let mut seen = BTreeSet::new();
    for src in sources(doc)? {
        let url = src.trim();
        if url.starts_with("//")
            || ["https:", "http:", "data:", "blob:"].iter().any(|scheme| {
                url.get(..scheme.len())
                    .is_some_and(|v| v.eq_ignore_ascii_case(scheme))
            })
        {
            continue;
        }
        let decoded = media::local_image_url(url);
        let rel = Path::new(decoded.as_ref());
        if !seen.insert(rel.to_owned()) {
            continue;
        }
        if rel
            .components()
            .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
            || !rel.extension().and_then(|x| x.to_str()).is_some_and(|ext| {
                media::EXT_WHITELIST.contains(&ext.to_ascii_lowercase().as_str())
            })
            || decoded.contains([':', '\\', '\0'])
            || base.join(rel) == dst
        {
            return Err(format!("请先将图片改为文稿目录内的相对路径：{}", rel.display()).into());
        }
        let bytes = media::read_image_in_doc(&doc.path, url)
            .map_err(|e| format!("无法复制图片“{}”，请先修复原图。{e}", rel.display()))?;
        let mut dir = base.to_owned();
        for component in rel.parent().unwrap_or(Path::new("")).components() {
            if let Component::Normal(name) = component {
                dir.push(name);
                match fs::create_dir(&dir) {
                    Ok(()) => copies.dirs.push(dir.clone()),
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(e) => return Err(e.into()),
                }
                if !fs::symlink_metadata(&dir)?.is_dir()
                    || !Path::new(&strip_verbatim(&dir.canonicalize()?)).starts_with(&base_key)
                {
                    return Err(format!("无法安全复制图片到 {}", dir.display()).into());
                }
            }
        }
        let target = base.join(rel);
        match fs::File::create_new(&target) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
                    drop(file);
                    let _ = fs::remove_file(&target);
                    return Err(e.into());
                }
                copies.files.push((target, Sha256::digest(&bytes).into()));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if !fs::symlink_metadata(&target)?.is_file() || fs::read(&target)? != bytes {
                    return Err(CopyError::Conflict(rel.to_owned()));
                }
            }
            Err(e) => return Err(e.into()),
        }
    }
    let result = doc.save_as(path)?;
    copies.files.clear();
    copies.dirs.clear();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn copy_only_rendered_images_and_roll_back_on_conflict() {
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "mo-images-{}-{}",
            std::process::id(),
            crate::backup_timestamp()
        ));
        let src = root.join("src");
        let dest = root.join("out");
        fs::create_dir_all(src.join("附件")).unwrap();
        fs::create_dir_all(dest.join("附件")).unwrap();
        let orig = src.join("稿.md");
        let dst = dest.join("副本.md");
        let md="![图](<附件/红 蓝.png>){width=96}\r\n\r\n![引用][pic]\r\n\r\n[pic]: img.png\r\n\r\n`![跳过](missing.png)`\r\n\r\n![网络](https://example.org/photo.jpg)";
        fs::write(&orig, md).unwrap();
        fs::write(src.join("附件/红 蓝.png"), b"first").unwrap();
        fs::write(src.join("img.png"), b"second").unwrap();
        fs::write(dest.join("img.png"), b"other").unwrap();
        let mut doc = DocSession::open(orig.to_str().unwrap()).unwrap();
        let before = doc.path.clone();
        // 采用与原生另存对话框授权后相同的路径格式。
        let target = crate::app::files::canonical_key(dst.to_str().unwrap()).unwrap();
        let path = target.as_str();
        let first = save(&mut doc, path);
        assert!(matches!(first, Err(CopyError::Conflict(_))), "{first:?}");
        assert!(!dst.exists() && !dest.join("附件/红 蓝.png").exists());
        assert_eq!(fs::read(dest.join("img.png")).unwrap(), b"other");
        assert_eq!(doc.path, before);
        fs::remove_file(dest.join("img.png")).unwrap();
        save(&mut doc, path).unwrap();
        assert_eq!(fs::read_to_string(&dst).unwrap(), md);
        assert_eq!(fs::read(dest.join("附件/红 蓝.png")).unwrap(), b"first");
        assert_eq!(fs::read(dest.join("img.png")).unwrap(), b"second");
        let mut again = DocSession::open(orig.to_str().unwrap()).unwrap();
        save(&mut again, path).unwrap();
        fs::remove_file(src.join("img.png")).unwrap();
        let mut missing = DocSession::open(orig.to_str().unwrap()).unwrap();
        assert!(matches!(
            save(&mut missing, path),
            Err(CopyError::Failed(_))
        ));
        #[cfg(unix)]
        {
            fs::create_dir(root.join("links")).unwrap();
            std::os::unix::fs::symlink(&src, root.join("links/附件")).unwrap();
            assert!(matches!(
                save(&mut missing, root.join("links/稿.md").to_str().unwrap()),
                Err(CopyError::Failed(_))
            ));
        }
        fs::remove_dir_all(root).unwrap();
    }
}
