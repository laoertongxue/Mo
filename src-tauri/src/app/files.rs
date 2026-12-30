//! 打开文件 → 建块索引 → **按需**渲染块。
//!
//! M1 的前提：打开时不能把整篇渲染出来（实测 2.6 MB 全量渲染要 79.6 ms Rust 加
//! 523 ms 首次布局），所以这里只做「读文件 + 建块索引」，块 HTML 由前端
//! 按视口范围来取。
//!
//! M2 起这里多了一件事：文档要能被编辑，所以持有的是 `Editor`
//! （源码 + 块索引 + 撤销栈），不是只读的 `Document`。

use crate::doc::{
    blocks::{meta_of, prose_blocks, BlockIndex},
    defs::DocDefs,
    model::Document,
    pages::{PageEncoder, Pages},
};
use std::cell::RefCell;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;

use serde::Serialize;
use sha2::{Digest, Sha256};

use super::atomic::atomic_write_checked;
use crate::doc::blocks::{BlockKind, BlockMeta};
use crate::doc::edit::Editor;
use crate::doc::render::render_block;

/// 块类型编码搬到 `doc::blocks::kind` 了，这里转出一下保持调用点不变。
pub use crate::doc::blocks::kind;

/// 打开后的文档概览。
#[derive(Serialize)]
pub struct DocMeta {
    pub path: String,
    pub byte_len: u64,
    pub block_count: u32,
    pub blocks: Vec<OpenBlock>,
}

/// 在收集时压缩普通段落，避免每段常驻多个空 Vec。序列化的字段名和原有协议一致。
#[derive(Serialize, Debug)]
#[serde(untagged)]
pub enum OpenBlock {
    Paragraph {
        kind: u8,
        lines: u32,
        chars: u32,
        est_chars: u32,
        u16_start: u32,
        start_line: u32,
    },
    Detailed(Box<BlockMeta>),
    /// 大文稿首次传输使用等步长区间。数量、行数、字符数、估算字数、
    /// 首项 UTF-16 和行号、两个步长。只合并布局，不复用正文或 DOM。
    Run([u32; 8]),
    /// 首开专用，复用先前同种同文块的布局，附当前 UTF-16 起点和行号。
    Repeat([u32; 3]),
}

pub(crate) fn push_layout(blocks: &mut Vec<OpenBlock>, meta: BlockMeta) {
    match OpenBlock::from(meta) {
        OpenBlock::Paragraph {
            lines,
            chars,
            est_chars,
            u16_start,
            start_line,
            ..
        } => {
            if let Some(OpenBlock::Run([count, n, raw, visible, u, l, du, dl])) = blocks.last_mut()
            {
                if (*n, *raw, *visible) == (lines, chars, est_chars) {
                    if *count == 1 {
                        *du = u16_start - *u;
                        *dl = start_line - *l;
                    }
                    if u16_start - *u == count.saturating_mul(*du)
                        && start_line - *l == count.saturating_mul(*dl)
                    {
                        *count += 1;
                        return;
                    }
                }
            }
            blocks.push(OpenBlock::Run([
                1, lines, chars, est_chars, u16_start, start_line, 0, 0,
            ]));
        }
        other => blocks.push(other),
    }
}

impl From<BlockMeta> for OpenBlock {
    fn from(b: BlockMeta) -> Self {
        if b.kind == kind::PARAGRAPH
            && b.blank_offsets.is_empty()
            && !b.has_media
            && b.heavy_kind == 0
            && b.code_span_count == 0
        {
            Self::Paragraph {
                kind: b.kind,
                lines: b.lines,
                chars: b.chars,
                est_chars: b.est_chars,
                u16_start: b.u16_start,
                start_line: b.start_line,
            }
        } else {
            Self::Detailed(Box::new(b))
        }
    }
}

/// 保存结果：路径 + 是否刮掉了 Enter 占位 ZWSP（前端据此重同步块表）。
#[derive(Serialize)]
pub struct SaveOut {
    pub path: String,
    pub scrubbed: bool,
}

/// 上次和磁盘对齐时的版本。保存前用它判断文件有没有被别人改过。
#[derive(Clone, Copy, PartialEq, Eq)]
struct DiskStamp {
    len: u64,
    fp: [u8; 32],
}

/// 本次保存的不可变正文。只有需要刮掉占位符时才保留额外的原稿用于回写核对。
pub(crate) struct PendingSave {
    pub path: String,
    expected: Option<DiskStamp>,
    body: SaveBody,
    before_scrub: Option<SaveBody>,
}

pub(crate) enum SaveBody {
    Plain(String),
    Paged(Box<Pages>),
}

impl SaveBody {
    fn chunks(&self, mut write: impl FnMut(&[u8]) -> std::io::Result<()>) -> std::io::Result<()> {
        match self {
            Self::Plain(text) => write(text.as_bytes()),
            Self::Paged(pages) => pages.write_chunks(write),
        }
    }

    /// 长稿源码跨进程传输直接吃不可变页。不拼接全文，也不生成带转义的 JSON 字符串。
    pub(crate) fn source_gzip(&self) -> std::io::Result<Vec<u8>> {
        // 压缩率随文稿而变。分配一次未初始化的容量，不用逐级扩容并复制整段输出。
        // 预留有上限，极大文稿按需增长；预留失败也不阻止按页压缩。
        let raw_len = match self {
            Self::Plain(text) => text.len(),
            Self::Paged(pages) => pages.len(),
        };
        let mut output = Vec::new();
        let _ = output.try_reserve_exact(raw_len.min(16 * 1024 * 1024));
        let mut encoder = flate2::write::GzEncoder::new(output, flate2::Compression::fast());
        self.chunks(|bytes| encoder.write_all(bytes))?;
        encoder.finish()
    }

    pub(crate) fn write_draft(&self, file: &mut std::fs::File) -> std::io::Result<()> {
        self.chunks(|chunk| file.write_all(chunk))
    }

    fn write_document(&self, file: &mut std::fs::File) -> std::io::Result<DiskStamp> {
        let mut len = 0;
        let mut hash = Sha256::new();
        self.chunks(|bytes| {
            file.write_all(bytes)?;
            hash.update(bytes);
            len += bytes.len() as u64;
            Ok(())
        })?;
        Ok(DiskStamp {
            len,
            fp: hash.finalize().into(),
        })
    }
}

impl PendingSave {
    pub(crate) fn verify(&self) -> Result<(), String> {
        DocSession::check_target(Path::new(&self.path), self.expected.as_ref())
    }

    /// 历史版本必须与打开时或上次保存的字节一致。在复制旧稿时核对，
    /// 避免保存前为了指纹、历史 ID 和写入连续读三遍同一份旧稿。
    pub(crate) fn protect(&self) -> Result<(), String> {
        let path = Path::new(&self.path);
        DocSession::check_access(path, self.expected.as_ref())?;
        if let Some(previous) = self.expected {
            super::history::protect_previous(&self.path, previous.len, previous.fp)?;
        }
        Ok(())
    }

    pub(crate) fn write(
        &self,
        sessions: &std::sync::Mutex<HashMap<String, DocSession>>,
        tab: &str,
    ) -> Result<bool, String> {
        super::atomic::atomic_write_with_commit(
            Path::new(&self.path),
            |file| self.body.write_document(file),
            |next, replace| {
                self.verify()?;
                let mut docs = crate::lock(sessions);
                let doc = docs.get_mut(tab).ok_or("文稿已关闭，已停止保存")?;
                if doc.path != self.path || doc.stamp != self.expected {
                    return Err("文稿路径或已保存版本已变化，已停止保存".into());
                }
                replace()?;
                // 保存期间文稿可以继续编辑。只更新磁盘基准，不覆盖后来的编辑或撤销栈。
                doc.stamp = Some(next);
                let still_original = match &self.before_scrub {
                    None => false,
                    Some(SaveBody::Plain(old)) => old == doc.editor.doc.text(),
                    Some(SaveBody::Paged(old)) => doc.editor.doc.matches_snapshot(old),
                };
                Ok(still_original && doc.editor.scrub_zwsp_placeholders())
            },
        )
    }
}

/// 已打开的文档：源码 + 块索引 + 撤销栈。
pub struct DocSession {
    pub path: String,
    pub editor: Editor,
    /// `None`：这份文档还没和磁盘上的文件对齐过（新建、还没另存为）。
    stamp: Option<DiskStamp>,
    // 每个标签独立。以完整源码和块类型验证命中，避免改稿后复用旧 HTML。
    rendered: RefCell<HashMap<String, (BlockKind, String)>>,
}

impl DocSession {
    pub(crate) fn release_view_cache(&mut self) {
        self.editor.doc.release_page_cache();
        self.rendered.get_mut().clear();
    }

    /// 先验证页内全部行都是普通正文或 ATX 标题，才允许跨页使用独立索引。
    /// 任一页具有复杂语法或没有安全切分点，回退到整篇解析。
    pub fn open_indexed(path: &str) -> Result<(Self, DocMeta), String> {
        let path = canonical_key(path)?;
        let file = std::fs::File::open(&path).map_err(|e| format!("读取 {path} 失败：{e}"))?;
        if file.metadata().is_ok_and(|m| m.len() >= 8 * 1024 * 1024) {
            if let Some(pair) = Self::read_pages(&path, BufReader::with_capacity(65536, file))? {
                return Ok(pair);
            }
        }
        let session = Self::open(&path)?;
        let meta = session.layout(true);
        Ok((session, meta))
    }

    fn read_pages(path: &str, mut reader: impl BufRead) -> Result<Option<(Self, DocMeta)>, String> {
        // 扫描、文件指纹、压缩各自按原顺序处理，队列各暂存一页。
        // 直接传递 String 的所有权，避免指纹计算阻塞压缩或复制正文。
        std::thread::scope(|scope| {
            let (tx, rx) = std::sync::mpsc::sync_channel::<String>(1);
            let (ready, pending) = std::sync::mpsc::sync_channel(1);
            let fingerprint = scope.spawn(move || {
                let mut hash = Sha256::new();
                for part in rx {
                    hash.update(part.as_bytes());
                    ready.send(part).map_err(|_| "正文压缩中断")?;
                }
                Ok::<_, &str>(hash)
            });
            let worker = scope.spawn(move || {
                let mut pages = Pages::default();
                let mut encoder = PageEncoder::default();
                for part in pending {
                    pages.push(part, &mut encoder);
                }
                pages
            });

            // 单页行表就绪即可读取下一页。元数据分析与读取并行，仍按文件顺序合并。
            let (layout_tx, layout_rx) = std::sync::mpsc::sync_channel::<(
                Document,
                Vec<crate::doc::blocks::Block>,
                usize,
                usize,
                usize,
            )>(1);
            let layout = scope.spawn(move || {
                let mut index = BlockIndex::default();
                let mut blocks = Vec::new();
                for (part, local, lines, bytes, u16s) in layout_rx {
                    for mut b in local {
                        let mut m = meta_of(&part, &b);
                        m.start_line += lines as u32;
                        m.u16_start += u16s as u32;
                        push_layout(&mut blocks, m);
                        b.start_byte += bytes;
                        b.end_byte += bytes;
                        b.start_line += lines;
                        b.end_line += lines;
                        index.blocks.push(b);
                    }
                    tx.send(part.into_text()).map_err(|_| "正文分页中断")?;
                }
                Ok::<_, &str>((index, blocks))
            });
            let mut doc = Document::new("");
            let mut bytes = 0usize;
            let mut u16s = 0usize;
            let mut crlf = false;
            loop {
                let mut chunk = Vec::with_capacity(65536 + 1024);
                loop {
                    let at = chunk.len();
                    let n = reader
                        .by_ref()
                        .take(262145)
                        .read_until(b'\n', &mut chunk)
                        .map_err(|e| format!("读取 {path} 失败：{e}"))?;
                    if n == 0 {
                        break;
                    }
                    if chunk.len() > 262144 {
                        return Ok(None);
                    }
                    if chunk.len() >= 65536 && matches!(&chunk[at..], b"\n" | b"\r\n") {
                        break;
                    }
                }
                if chunk.is_empty() {
                    break;
                }
                let chunk =
                    String::from_utf8(chunk).map_err(|_| format!("{path} 不是合法的 UTF-8"))?;
                let Some(local) = prose_blocks(&chunk) else {
                    return Ok(None);
                };
                crlf |= chunk.contains("\r\n");
                let part = Document::from_string(chunk);
                let lines = doc.line_count() - 1;
                doc.extend_page(&part, bytes, u16s);
                let len = part.len();
                let units = part.byte_to_utf16(len);
                layout_tx
                    .send((part, local, lines, bytes, u16s))
                    .map_err(|_| "段落布局中断")?;
                bytes += len;
                u16s += units;
            }
            if bytes == 0 {
                return Ok(None);
            }
            drop(layout_tx);
            let (index, blocks) = layout.join().map_err(|_| "段落布局失败")??;
            let hash = fingerprint.join().map_err(|_| "文件指纹计算失败")??;
            let pages = worker.join().map_err(|_| "正文分页失败")?;
            doc.attach(pages);
            let stamp = DiskStamp {
                len: bytes as u64,
                fp: hash.finalize().into(),
            };
            let block_count = index.len() as u32;
            let session = Self {
                // 内部也可单独调用 read_pages；沿用打开时父目录的真实位置。
                path: if Path::new(path).is_absolute() {
                    canonical_key(path)?
                } else {
                    path.to_owned()
                },
                editor: Editor::from_parts(doc, index, DocDefs::default(), crlf),
                stamp: Some(stamp),
                rendered: RefCell::default(),
            };
            let meta = DocMeta {
                path: path.to_owned(),
                byte_len: bytes as u64,
                block_count,
                blocks,
            };
            Ok(Some((session, meta)))
        })
    }

    pub fn open(path: &str) -> Result<Self, String> {
        let path = canonical_key(path)?;
        let bytes = std::fs::read(&path).map_err(|e| format!("读取 {path} 失败：{e}"))?;
        let stamp = DiskStamp::from_bytes(&bytes);
        let text = String::from_utf8(bytes).map_err(|_| format!("{path} 不是合法的 UTF-8"))?;
        Ok(Self {
            path,
            editor: Editor::from_string(text),
            stamp: Some(stamp),
            rendered: RefCell::default(),
        })
    }

    /// **新建的空文档**（还没存过盘，路径为空）。
    ///
    /// 存盘走 `save_as`（另存为）——没有路径就没法"原样写回"。
    pub fn empty() -> Self {
        Self {
            path: String::new(),
            editor: Editor::new(""),
            stamp: None,
            rendered: RefCell::default(),
        }
    }

    /// 文档标题（文件名；没存过盘就是"未命名"）。
    pub fn title(&self) -> String {
        if self.path.is_empty() {
            return "未命名".to_string();
        }
        std::path::Path::new(&self.path)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| self.path.clone())
    }

    /// 块元数据（前端算高度用）。
    pub fn meta(&self) -> DocMeta {
        self.layout(false)
    }

    /// 保存清理占位段后保留完整块表的语义，按行段发送布局，逐批释放解压页。
    pub(crate) fn compact_meta(&mut self) -> DocMeta {
        let editor = &mut self.editor;
        let mut blocks = Vec::new();
        for (i, block) in editor.index.blocks.iter().enumerate() {
            if i % 256 == 0 {
                editor.doc.trim_pages(block.start_byte..block.end_byte);
            }
            push_layout(&mut blocks, meta_of(&editor.doc, block));
        }
        editor.doc.release_page_cache();
        DocMeta {
            path: self.path.clone(),
            byte_len: editor.doc.len() as u64,
            block_count: editor.index.len() as u32,
            blocks,
        }
    }

    fn layout(&self, compact: bool) -> DocMeta {
        // 未显式协商压缩的调用方仍接收完整对象。
        // 只保存本轮最多 256 个索引，引用现有条目，不长期持有正文或复制整份缓存。
        let mut blocks: Vec<OpenBlock> = Vec::with_capacity(self.editor.index.len());
        let mut layouts = HashMap::<&str, (BlockKind, usize)>::new();
        let doc = &self.editor.doc;
        // 含全局定义的块可能随位置改变脚注编号，禁止跨块复用其渲染结果。
        let compact =
            compact && self.editor.defs.refs.is_empty() && self.editor.defs.footnotes.is_empty();
        for block in &self.editor.index.blocks {
            let src = block.source(doc);
            if compact && src.len() <= 8192 && block.blank_offsets(doc).is_empty() {
                if let Some(&(kind, slot)) = layouts.get(src) {
                    if kind == block.kind {
                        blocks.push(OpenBlock::Repeat([
                            slot as u32,
                            doc.byte_to_utf16(block.start_byte) as u32,
                            block.start_line as u32,
                        ]));
                        continue;
                    }
                }
                if layouts.len() >= 256 {
                    layouts.clear();
                }
                layouts.insert(src, (block.kind, blocks.len()));
            }
            blocks.push(meta_of(doc, block).into());
        }
        DocMeta {
            path: self.path.clone(),
            byte_len: self.editor.doc.len() as u64,
            block_count: self.editor.index.len() as u32,
            blocks,
        }
    }

    /// 渲染 `[from, from + count)` 区间的块。
    pub fn blocks_html(&self, from: usize, count: usize) -> Vec<String> {
        let ed = &self.editor;
        // 引用链接与脚注依赖其他块；导出与整篇测量也不挤占视口缓存。
        if count > 128 || !ed.defs.refs.is_empty() || !ed.defs.footnotes.is_empty() {
            return ed.blocks_html(from, count);
        }
        let mut cache = self.rendered.borrow_mut();
        ed.index
            .blocks
            .iter()
            .skip(from)
            .take(count)
            .map(|block| {
                let src = block.editing_source(&ed.doc);
                if src.len() <= 8192 {
                    if let Some((kind, html)) = cache.get(src) {
                        if *kind == block.kind {
                            return html.clone();
                        }
                    }
                }
                let html = render_block(&ed.doc, block, &ed.defs);
                if src.len() + html.len() <= 16384 && src.len() <= 8192 {
                    if cache.len() >= 96 {
                        cache.clear();
                    }
                    cache.insert(src.to_owned(), (block.kind, html.clone()));
                }
                html
            })
            .collect()
    }

    /// **原样写回磁盘**（Model B：磁盘上的字节就是内存里这段文本）。
    ///
    /// 不做任何行尾转换、不重排格式 → 没改过的文件写回去后 `git diff` 为空。
    /// 磁盘上的版本和打开时（或上次保存时）对不上，就拒绝覆盖。
    /// 落盘前会刮掉文末 Enter 占位 ZWSP（不入撤销栈）；`scrubbed` 表示改过内存文本。
    pub fn save(&mut self) -> Result<bool, String> {
        if self.path.is_empty() {
            return Err("还没有保存路径".to_string());
        }
        self.write_document(self.path.clone())
    }

    pub fn save_as(&mut self, path: &str) -> Result<bool, String> {
        let path = canonical_key(path)?;
        self.write_document(path)
    }

    pub(crate) fn verify_disk(&self) -> Result<(), String> {
        Self::check_target(Path::new(&self.path), self.stamp.as_ref())
    }

    pub(crate) fn draft_snapshot(&self) -> SaveBody {
        // 草稿必须保留占位和原始换行，不能套用正式保存的清理规则。
        self.editor
            .doc
            .snapshot_pages()
            .map(SaveBody::Paged)
            .unwrap_or_else(|| SaveBody::Plain(self.editor.doc.copy_text()))
    }

    pub(crate) fn prepare_save(&self) -> Result<PendingSave, String> {
        if self.path.is_empty() {
            return Err("还没有保存路径".into());
        }
        let (body, before_scrub) = if let Some((pages, original)) = self.editor.save_pages() {
            (SaveBody::Paged(pages), original.map(SaveBody::Paged))
        } else {
            let text = self.editor.text_for_save();
            let original =
                matches!(text, std::borrow::Cow::Owned(_)).then(|| self.editor.doc.copy_text());
            (
                SaveBody::Plain(text.into_owned()),
                original.map(SaveBody::Plain),
            )
        };
        Ok(PendingSave {
            path: self.path.clone(),
            expected: self.stamp,
            body,
            before_scrub,
        })
    }

    fn write_document(&mut self, path: String) -> Result<bool, String> {
        let target = Path::new(&path);
        let same = path == self.path;
        let existing = if !same && target.try_exists().map_err(|e| e.to_string())? {
            let data = std::fs::read(target).map_err(|e| format!("无法核对另存目标：{e}"))?;
            Some(DiskStamp::from_bytes(&data))
        } else {
            None
        };
        let expected = if same {
            self.stamp.as_ref()
        } else {
            existing.as_ref()
        };
        let verify = || Self::check_target(target, expected);
        verify()?;
        let text = self.editor.text_for_save();
        atomic_write_checked(target, text.as_bytes(), verify)?;
        self.stamp = Some(DiskStamp::from_bytes(text.as_bytes()));
        let scrubbed = matches!(text, std::borrow::Cow::Owned(_));
        self.path = path;
        if scrubbed {
            self.editor.scrub_zwsp_placeholders();
        }
        Ok(scrubbed)
    }

    /// 文件还在，并且内容和上次对齐时一致（只改了修改时间也算一致）。
    ///
    /// 不能因为 mtime/长度相同就放行：rsync -t、云盘回写、粗粒度时间戳
    /// （FAT/exFAT 2 秒窗口）都可能让同长度改写保留原 mtime。同长度时一律读盘比指纹，
    /// 只有长度变化才提前拒绝。
    fn check_access(path: &Path, expected: Option<&DiskStamp>) -> Result<(), String> {
        let meta = match std::fs::symlink_metadata(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && expected.is_none() => {
                return Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err("磁盘上的文件已经不在了，没有覆盖。请另存为。".into())
            }
            Err(e) => return Err(format!("无法核对文件：{e}")),
            Ok(meta) => meta,
        };
        if !meta.is_file() || canonical_key(&path.to_string_lossy())? != path.to_string_lossy() {
            return Err("文件路径或类型已改变，没有覆盖。请另存为。".into());
        }
        let Some(stamp) = expected else {
            return Err("另存目标已被创建，请重新选择文件名。".into());
        };
        if meta.permissions().readonly() {
            return Err("文件为只读，没有覆盖。请检查权限或另存为。".into());
        }
        // 同目录 rename 可能绕过文件自身的权限。仅探测写权限，绝不截断原文件。
        std::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .map_err(|e| format!("文件不可写，请检查权限或另存为：{e}"))?;
        if stamp.len != meta.len() {
            return Err("磁盘上的文件已被其他程序修改，没有覆盖。请另存为。".to_string());
        }
        Ok(())
    }

    fn check_target(path: &Path, expected: Option<&DiskStamp>) -> Result<(), String> {
        Self::check_access(path, expected)?;
        let Some(stamp) = expected else { return Ok(()) };
        let mut reader = BufReader::with_capacity(
            128 * 1024,
            std::fs::File::open(path).map_err(|e| format!("读取 {} 失败：{e}", path.display()))?,
        );
        let mut len = 0;
        let mut hash = Sha256::new();
        loop {
            let bytes = reader
                .fill_buf()
                .map_err(|e| format!("读取 {} 失败：{e}", path.display()))?;
            let size = bytes.len();
            if size == 0 {
                break;
            }
            hash.update(bytes);
            len += size as u64;
            reader.consume(size);
        }
        if len == stamp.len && hash.finalize()[..] == stamp.fp {
            return Ok(());
        }
        Err("磁盘上的文件已被其他程序修改，没有覆盖。请另存为。".to_string())
    }
}

impl DiskStamp {
    fn from_bytes(bytes: &[u8]) -> Self {
        Self {
            len: bytes.len() as u64,
            fp: fingerprint(bytes),
        }
    }
}

/// 把路径收成稳定的绝对路径，用来判断两个标签是不是同一份文件。
pub fn canonical_key(path: &str) -> Result<String, String> {
    let path = Path::new(path);
    let resolved = if path.exists() {
        std::fs::canonicalize(path).map_err(|e| format!("路径无效：{e}"))?
    } else {
        let name = path
            .file_name()
            .ok_or_else(|| format!("路径无效：{}", path.display()))?;
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let parent = std::fs::canonicalize(parent).map_err(|e| format!("路径无效：{e}"))?;
        parent.join(name)
    };
    Ok(strip_verbatim(&resolved))
}

pub(crate) fn strip_verbatim(path: &Path) -> String {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    s.into_owned()
}

fn fingerprint(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

/// 从命令行参数里挑出真实存在的文件路径。
///
/// Windows/Linux 双击 .md 打开本应用时，路径就在 argv 里（M0.10）。
pub fn paths_in_args(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| std::path::Path::new(a).is_file())
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn 后台保存只提交快照并保留随后输入及撤销栈() {
        let p = std::env::temp_dir().join(format!("mo-pending-{}.md", std::process::id()));
        std::fs::write(&p, "甲\r\n\r\n乙").unwrap();
        let mut doc = DocSession::open(p.to_str().unwrap()).unwrap();
        doc.editor.edit(1, 1, "1");
        let first = doc.prepare_save().unwrap();
        first.verify().unwrap();
        let docs = Mutex::new(HashMap::from([("t".to_string(), doc)]));
        let edit = |docs: &Mutex<HashMap<String, DocSession>>| {
            let mut guard = docs.lock().unwrap();
            guard.get_mut("t").unwrap().editor.edit(2, 2, "2");
        };
        edit(&docs);
        assert!(!first.write(&docs, "t").unwrap());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "甲1\r\n\r\n乙");
        let second = {
            let mut guard = docs.lock().unwrap();
            let doc = guard.get_mut("t").unwrap();
            assert_eq!(doc.editor.doc.text(), "甲12\r\n\r\n乙");
            doc.editor.undo().unwrap();
            assert_eq!(doc.editor.doc.text(), "甲1\r\n\r\n乙");
            doc.editor.redo().unwrap();
            doc.prepare_save().unwrap()
        };
        second.verify().unwrap();
        second.write(&docs, "t").unwrap();
        assert!(first.write(&docs, "t").is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "甲12\r\n\r\n乙");
        std::fs::remove_file(p).unwrap();
    }

    #[test]
    fn 后台保存拒绝换路径关稿和等长外改且不删除新占位内容() {
        let dir = std::env::temp_dir().join(format!("mo-pending-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let p = dir.join("原稿.md");
        std::fs::write(&p, "aa").unwrap();
        let mut doc = DocSession::open(p.to_str().unwrap()).unwrap();
        doc.editor.edit_placeholder(2, 2, "\n\n\u{200b}");
        let pending = doc.prepare_save().unwrap();
        pending.verify().unwrap();
        let docs = Mutex::new(HashMap::new());
        assert!(pending.write(&docs, "t").is_err());
        let original = doc.path.clone();
        doc.path = dir.join("新稿.md").to_string_lossy().into_owned();
        docs.lock().unwrap().insert("t".into(), doc);
        assert!(pending.write(&docs, "t").is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "aa");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        let modified = {
            let mut guard = docs.lock().unwrap();
            let doc = guard.get_mut("t").unwrap();
            doc.path = original;
            doc.editor.edit(0, 0, "新");
            doc.editor.doc.copy_text()
        };
        assert!(!pending.write(&docs, "t").unwrap());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "aa\n\n");
        let next = {
            let guard = docs.lock().unwrap();
            assert_eq!(guard["t"].editor.doc.text(), modified);
            guard["t"].prepare_save().unwrap()
        };
        next.verify().unwrap();
        std::fs::write(&p, "bb\n\n").unwrap();
        assert!(next.write(&docs, "t").is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "bb\n\n");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn 保存保护以磁盘基线校验历史并拒绝覆盖晚到的外部修改() {
        use super::super::{history, settings};
        let dir = settings::use_test_data_dir("save-protection");
        let path = dir.join("校验.md");
        let original = ("甲😀乙".repeat(40) + "\r\n\r\n").repeat(25000);
        let changed = original.replacen('甲', "丙", 1);
        std::fs::write(&path, &original).unwrap();
        // 历史查询沿用打开时的授权键，兼容 macOS 的目录别名和 Windows 的扩展路径前缀。
        let key = canonical_key(path.to_str().unwrap()).unwrap();
        let file = key.as_str();
        let mut doc = DocSession::open_indexed(path.to_str().unwrap()).unwrap().0;
        assert_eq!(doc.path, file);
        doc.editor.edit(1, 1, "修订");
        let save = doc.prepare_save().unwrap();
        std::fs::write(&path, &changed).unwrap();
        assert!(save.protect().is_err());
        assert!(history::list(file).unwrap().is_empty());
        std::fs::write(&path, &original).unwrap();
        save.protect().unwrap();
        save.protect().unwrap();
        let index = history::list(file).unwrap();
        assert_eq!(index.len(), 1);
        assert!(history::read(file, &index[0].id).unwrap() == original);
        let docs = Mutex::new(HashMap::from([("t".into(), doc)]));
        std::fs::write(&path, &changed).unwrap();
        assert!(save.write(&docs, "t").is_err());
        assert!(std::fs::read_to_string(&path).unwrap() == changed);
        std::fs::write(&path, &original).unwrap();
        save.write(&docs, "t").unwrap();
        let mut sessions = docs.lock().unwrap();
        let doc = sessions.get_mut("t").unwrap();
        doc.verify_disk().unwrap();
        assert!(std::fs::read_to_string(&path).unwrap() == original.replacen('甲', "甲修订", 1));
        let compact = doc.compact_meta();
        assert_eq!(compact.block_count as usize, doc.editor.index.len());
        assert!(compact.blocks.len() < 8);
        assert!(doc.editor.doc.snapshot_pages().is_some());
        settings::clear_test_data_dir();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn 分页指纹与逐字节计算一致() {
        let data: Vec<u8> = (0..=255).collect();
        let expected = DiskStamp::from_bytes(&data);
        for i in 0..=data.len() {
            let mut h = Sha256::new();
            h.update(&data[..i]);
            h.update(&data[i..]);
            assert_eq!(h.finalize()[..], expected.fp);
        }
    }

    #[test]
    fn 分页打开与连续全文的索引渲染和撤销一致() {
        for nl in ["\n", "\r\n"] {
            let text = (0..3500)
                .map(|i| format!("第{i}段 **中文** 😀 和 English。{nl}{nl}"))
                .collect::<String>()
                + "# 末章"
                + nl
                + "最后😀一段";
            let (mut s, meta) = DocSession::read_pages("test", text.as_bytes())
                .unwrap()
                .unwrap();
            let mut reference = DocSession::empty();
            reference.path = "test".into();
            reference.editor = Editor::new(&text);
            let mut expanded = Vec::new();
            assert!(meta.blocks.len() < meta.block_count as usize);
            for block in meta.blocks {
                match block {
                    OpenBlock::Run([count, lines, chars, est_chars, u, l, du, dl]) => {
                        for i in 0..count {
                            expanded.push(OpenBlock::Paragraph {
                                kind: kind::PARAGRAPH,
                                lines,
                                chars,
                                est_chars,
                                u16_start: u + i * du,
                                start_line: l + i * dl,
                            });
                        }
                    }
                    other => expanded.push(other),
                }
            }
            let meta = DocMeta {
                blocks: expanded,
                ..meta
            };
            assert_eq!(
                serde_json::to_value(&meta).unwrap(),
                serde_json::to_value(reference.meta()).unwrap()
            );
            assert_eq!(s.stamp.as_ref().unwrap().fp, fingerprint(text.as_bytes()));
            for index in [0, 1701, 3499, 3501] {
                assert_eq!(s.blocks_html(index, 2), reference.blocks_html(index, 2));
                let at = reference.editor.meta_all()[index].u16_start + 1;
                let a = s.editor.edit(at, at, "雨后");
                let mut b = reference.editor.edit(at, at, "雨后");
                // 版本令牌按文稿实例隔离。先验证各自令牌，再逐字段比较排版和编辑结果。
                assert_eq!(a.source_version, s.editor.doc.serial);
                assert_eq!(b.source_version, reference.editor.doc.serial);
                assert_ne!(a.source_version, b.source_version);
                b.source_version = a.source_version;
                assert_eq!(
                    serde_json::to_value(a).unwrap(),
                    serde_json::to_value(b).unwrap()
                );
            }
            assert_eq!(s.editor.doc.copy_text(), reference.editor.doc.text());
            for _ in 0..4 {
                s.editor.undo().unwrap();
            }
            assert_eq!(s.editor.doc.copy_text(), text);
            for _ in 0..4 {
                s.editor.redo().unwrap();
            }
            assert_eq!(s.editor.doc.text(), reference.editor.doc.text());
        }
    }

    #[test]
    fn 分页遇到特殊结构或超长单行回退且拒绝坏编码() {
        let prefix = "甲乙丙\n\n".repeat(10000);
        for tail in [
            "~~~rust\nlet x=1;\n~~~",
            "[x]: /link",
            "|a|\n|-|",
            "a\rb",
            "  - 嵌套",
        ] {
            let text = format!("{prefix}{tail}");
            assert!(DocSession::read_pages("test", text.as_bytes())
                .unwrap()
                .is_none());
        }
        assert!(
            DocSession::read_pages("test", "中文".repeat(50000).as_bytes())
                .unwrap()
                .is_none()
        );
        assert!(DocSession::read_pages("test", &b"bad\xff"[..]).is_err());
    }

    #[test]
    fn 源码跨进程传输保留原始换行和占位符() {
        use std::io::Read;
        let text = "甲😀\r\n\r\n\u{200b}乙\n\n".repeat(23000);
        let (mut doc, _) = DocSession::read_pages("source", text.as_bytes()).unwrap().unwrap();
        let snapshot = doc.draft_snapshot();
        assert!(matches!(snapshot, SaveBody::Paged(_)));
        doc.editor.edit(1, 1, "新");
        // 带 BOM 的原文会走普通文档路径，分页路径拒绝以 BOM 开头的页。
        let plain = format!("\u{feff}{text}");
        for (body, expected) in [(snapshot, &text), (SaveBody::Plain(plain.clone()), &plain)] {
            let bytes = body.source_gzip().unwrap();
            assert!(bytes.len() < text.len() / 8);
            let mut actual = String::new();
            flate2::read::GzDecoder::new(&bytes[..]).read_to_string(&mut actual).unwrap();
            assert_eq!(actual.len(), expected.len());
            assert!(&actual == expected);
        }
        assert!(doc.editor.doc.snapshot_pages().is_some());
    }

    #[test]
    fn 跨压缩页源码窗口不展开全文且看到编辑后内容() {
        let raw = ("文中😀".repeat(36) + "\r\n\r\n").repeat(3500);
        let (mut doc, _) = DocSession::read_pages("view", raw.as_bytes()).unwrap().unwrap();
        for line in (0..7000).step_by(121) {
            let part = doc.editor.source_page(Some(line), None, 72);
            let start = doc.editor.doc.utf16_to_byte(part.origin);
            assert!(raw[start..].starts_with(&part.raw));
            assert!(doc.editor.doc.snapshot_pages().is_some());
        }
        doc.editor.edit(1,1,"试");
        let part = doc.editor.source_page(None,Some(1),48);
        assert!(part.raw.starts_with("文试中😀"));
        assert!(doc.editor.doc.snapshot_pages().is_some());
    }

    #[test]
    fn 分页草稿与正式保存逐页写入且不展开全文() {
        let dir = super::super::settings::use_test_data_dir("draft-stream");
        let path = dir.join("长稿.md");
        let name = path.to_str().unwrap();
        let text = "春江潮水😀。\r\n\r\n".repeat(23000);
        std::fs::write(&path, &text).unwrap();
        let (mut doc, _) = DocSession::read_pages(name, text.as_bytes())
            .unwrap()
            .unwrap();
        doc.editor.edit(1, 1, "甲");
        let first = doc.draft_snapshot();
        assert!(matches!(first, SaveBody::Paged(_)));
        let pending = doc.prepare_save().unwrap();
        assert!(matches!(pending.body, SaveBody::Paged(_)));
        doc.editor.edit(2, 2, "乙");
        let docs = Mutex::new(HashMap::from([("tab".into(), doc)]));
        super::super::drafts::write_snapshot("p123", name, "长稿", &first).unwrap();
        let expected = text.replacen('春', "春甲", 1);
        let (draft, _) = super::super::drafts::read_draft("p123").unwrap().unwrap();
        assert_eq!(draft, expected);
        pending.verify().unwrap();
        pending.write(&docs, "tab").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), expected.as_bytes());
        let next = docs.lock().unwrap()["tab"].prepare_save().unwrap();
        assert!(matches!(next.body, SaveBody::Paged(_)));
        next.verify().unwrap();
        next.write(&docs, "tab").unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            text.replacen('春', "春甲乙", 1)
        );
        super::super::settings::clear_test_data_dir();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn 段界编辑和后台清理保留分页与行首表() {
        for gap in ["\n\n", "\r\n\r\n"] {
            let source = (0..2500)
                .map(|i| format!("第{i}段😀中文正文{}{}", "行文".repeat(15), gap))
                .collect::<String>();
            let (mut session, _) = DocSession::read_pages("test", source.as_bytes())
                .unwrap()
                .unwrap();
            for i in [0, 1, 538, 1124, 2499] {
                for tail in [true, false] {
                    let block = session.editor.index.blocks[i];
                    let byte = if tail {
                        block.end_byte
                    } else {
                        block.start_byte
                    };
                    let at = session.editor.doc.byte_to_utf16(byte) as u32;
                    let token = if tail {
                        format!("{gap}\u{200b}")
                    } else {
                        gap.to_string()
                    };
                    let out = session.editor.edit_placeholder(at, at, &token);
                    assert_eq!(out.line_delta, 2);
                    let mut expected = source.clone();
                    expected.insert_str(byte, &token);
                    session.release_view_cache();
                    let actual = &session.editor.doc;
                    assert!(actual.snapshot_pages().is_some());
                    assert_eq!(actual.copy_text(), expected);
                    let reference = Document::new(&expected);
                    assert_eq!(actual.line_count(), reference.line_count());
                    for line in 1..=actual.line_count() {
                        assert_eq!(
                            actual.line_start_byte(line),
                            reference.line_start_byte(line)
                        );
                        assert_eq!(
                            actual.line_start_utf16(line),
                            reference.line_start_utf16(line)
                        );
                    }
                    assert_eq!(session.editor.undo().unwrap().line_delta, -2);
                    assert!(session.editor.save_pages().is_some());
                    assert_eq!(session.editor.doc.copy_text(), source);
                    session.editor.redo().unwrap();
                    session.release_view_cache();
                    assert_eq!(session.editor.doc.copy_text(), expected);
                    session.editor.undo().unwrap();
                }
            }
        }
    }

    #[test]
    fn 分页保存遇到空段时不展开全文且保留之后的输入() {
        let dir = super::super::settings::use_test_data_dir("pending-break");
        let name = dir.join("项目.md");
        let path = name.to_str().unwrap();
        let raw = "标题和正文😀。\r\n\r\n".repeat(9200);
        for concurrent in [true, false] {
            std::fs::write(&name, &raw).unwrap();
            let (mut session, _) = DocSession::read_pages(path, raw.as_bytes())
                .unwrap()
                .unwrap();
            let b = session.editor.index.blocks[4098];
            let at = session.editor.doc.byte_to_utf16(b.end_byte) as u32;
            session.editor.edit_placeholder(at, at, "\r\n\r\n\u{200b}");
            let saved = session.prepare_save().unwrap();
            assert!(matches!(saved.body, SaveBody::Paged(_)));
            assert!(matches!(saved.before_scrub, Some(SaveBody::Paged(_))));
            let mut expected = raw.clone();
            expected.insert_str(b.end_byte, "\r\n\r\n");
            if concurrent {
                session.editor.edit(at + 4, at + 5, "下一笔");
            }
            let docs = Mutex::new(HashMap::from([("t".to_owned(), session)]));
            saved.verify().unwrap();
            assert_eq!(saved.write(&docs, "t").unwrap(), !concurrent);
            assert_eq!(std::fs::read_to_string(&name).unwrap(), expected);
            if concurrent {
                expected.insert_str(b.end_byte + 4, "下一笔");
            }
            let mut guard = docs.lock().unwrap();
            let doc = guard.get_mut("t").unwrap();
            assert_eq!(doc.editor.doc.copy_text(), expected);
            assert!(doc.editor.doc.snapshot_pages().is_some());
            let reference = Editor::new(&expected);
            assert_eq!(doc.editor.index.len(), reference.index.len());
            for (a, b) in doc.editor.index.blocks.iter().zip(&reference.index.blocks) {
                assert_eq!(
                    (a.start_line, a.end_line, a.start_byte, a.end_byte),
                    (b.start_line, b.end_line, b.start_byte, b.end_byte)
                );
            }
            doc.editor.undo().unwrap();
            if concurrent {
                doc.editor.undo().unwrap();
            }
            assert_eq!(doc.editor.doc.copy_text(), raw);
        }
        super::super::settings::clear_test_data_dir();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn 分页编辑后保存重开并拒绝覆盖外部版本() {
        let path = std::env::temp_dir().join(format!("mo_pages_{}.md", std::process::id()));
        let text = "春江潮水。\n\n".repeat(13000);
        std::fs::write(&path, &text).unwrap();
        let (mut s, _) = DocSession::read_pages(path.to_str().unwrap(), text.as_bytes())
            .unwrap()
            .unwrap();
        s.editor.edit(1, 1, "测试");
        s.save().unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            text.replacen('春', "春测试", 1)
        );
        s.editor.edit(1, 1, "中文");
        std::fs::write(&path, "另一端").unwrap();
        assert!(s.save().is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "另一端");
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn 滚动缓存不串稿或复用过期的定义() {
        let mut doc = DocSession::empty();
        doc.editor = Editor::new("[指向][ref]\n\n正文\n\n正文");
        assert_eq!(doc.blocks_html(0, 3), doc.editor.blocks_html(0, 3));
        assert_eq!(doc.rendered.borrow().len(), 2);
        let end = doc.editor.doc.text().encode_utf16().count() as u32;
        doc.editor.edit(end, end, "\n\n[ref]: https://example.org");
        let rows = doc.blocks_html(0, 3);
        assert!(rows[0].contains("https://example.org"));
        assert_eq!(rows, doc.editor.blocks_html(0, 3));
        doc.editor.undo().unwrap();
        doc.editor.edit(0, 0, "改");
        assert_eq!(doc.blocks_html(0, 3), doc.editor.blocks_html(0, 3));
        let text = "正文\n\n".repeat(128);
        doc.editor = Editor::new(&text);
        assert_eq!(doc.blocks_html(0, 128), doc.editor.blocks_html(0, 128));
        assert!(doc.blocks_html(usize::MAX, 1).is_empty());
    }

    #[test]
    fn 重复块只复用布局且保留原始坐标() {
        let mut session = DocSession::empty();
        session.editor = Editor::new(
            "## 城市😀\n\n|甲|乙|\n|---|---|\n|一|二|\n\n## 城市😀\n\n|甲|乙|\n|---|---|\n|一|二|",
        );
        let compact = session.layout(true);
        let full = session.editor.meta_all();
        for (i, item) in full.iter().enumerate().take(4).skip(2) {
            let OpenBlock::Repeat([slot, pos, line]) = compact.blocks[i] else {
                panic!("layout not reused")
            };
            assert_eq!(slot as usize, i - 2);
            assert_eq!((pos, line), (item.u16_start, item.start_line));
        }
        assert!(session
            .meta()
            .blocks
            .iter()
            .all(|b| !matches!(b, OpenBlock::Repeat(_))));
    }

    #[test]
    fn 首屏段落精简传输保留坐标与特殊块信息() {
        let session = DocSession {
            path: String::new(),
            stamp: None,
            rendered: RefCell::default(),
            editor: Editor::new("甲😀\n\n图 ![图](a.png)\n\n含 `code`\n\n# 标题\n"),
        };
        let meta = session.meta();
        let compact = serde_json::to_value(&meta).unwrap();
        let full = serde_json::to_value(session.editor.meta_all()).unwrap();
        assert!(std::mem::size_of::<OpenBlock>() < std::mem::size_of::<BlockMeta>() / 2);
        assert_eq!(
            compact["blocks"][0],
            serde_json::json!({
                "kind": 0, "lines":1,"chars":2,"est_chars":2,"u16_start":0,"start_line":1
            })
        );
        for i in 1..4 {
            assert_eq!(compact["blocks"][i], full[i]);
        }
    }

    #[test]
    fn 打开后能按需渲染指定区间的块() {
        let p = std::env::temp_dir().join("md_editor_files_test.md");
        std::fs::write(&p, "# 标题\n\n正文 **粗体**\n\n- 项一\n- 项二\n").unwrap();
        let s = DocSession::open(p.to_str().unwrap()).unwrap();
        let meta = s.meta();
        let blocks = serde_json::to_value(&meta.blocks).unwrap();
        assert_eq!(meta.block_count, 3);
        assert_eq!(blocks[0]["kind"], kind::H1);
        assert_eq!(blocks[1]["kind"], kind::PARAGRAPH);
        assert_eq!(blocks[2]["kind"], kind::LIST);
        assert_eq!(blocks[1]["lines"], 1);
        assert!(blocks[1]["chars"].as_u64().unwrap() > 0);
        // 块的全局 UTF-16 起点：第 2 块在 "# 标题\n\n" 之后
        assert_eq!(blocks[0]["u16_start"], 0);
        assert_eq!(blocks[1]["u16_start"], "# 标题\n\n".chars().count() as u32);

        // 按需渲染：只取第 2 块
        let htmls = s.blocks_html(1, 1);
        assert_eq!(htmls.len(), 1);
        assert!(htmls[0].contains("data-src="));
        assert!(htmls[0].contains("粗体"));

        // 越界要夹住，不能 panic
        assert_eq!(s.blocks_html(99, 5).len(), 0);
        assert_eq!(s.blocks_html(2, 99).len(), 1);
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn 读不存在的文件报错而不是崩() {
        assert!(DocSession::open("definitely-not-here-12345.md").is_err());
    }

    /// 旧 Mac CR-only 文件：打开时块索引/meta/按需渲染都不能因越界或重叠 panic；
    /// 保存时按内存里的 LF 规范写回。
    #[test]
    #[allow(non_snake_case)]
    fn 裸CR文件能打开渲染并按LF保存() {
        let p =
            std::env::temp_dir().join(format!("md_editor_cr_open_test_{}.md", std::process::id()));
        std::fs::write(&p, "alpha\rbeta\r\r# 标题\r\r[c]: http://x\r").unwrap();
        let mut s = DocSession::open(p.to_str().unwrap()).unwrap();
        let meta = s.meta();
        let blocks = serde_json::to_value(&meta.blocks).unwrap();
        assert_eq!(meta.block_count, 3, "块数不对：{:?}", meta.blocks);
        assert_eq!(blocks[0]["kind"], kind::PARAGRAPH);
        assert_eq!(blocks[1]["kind"], kind::H1);
        assert_eq!(blocks[2]["kind"], kind::REFDEF);
        let htmls = s.blocks_html(0, meta.block_count as usize);
        assert_eq!(htmls.len(), 3);
        assert!(htmls.iter().all(|h| !h.contains("data-sourcepos")));
        assert!(htmls[0].contains("alpha"));
        s.save().unwrap();
        assert_eq!(
            std::fs::read_to_string(&p).unwrap(),
            "alpha\nbeta\n\n# 标题\n\n[c]: http://x\n"
        );
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn 同长度同修改时间的外部改写也会被检测() {
        let p =
            std::env::temp_dir().join(format!("md_editor_stamp_test_{}.md", std::process::id()));
        let orig = "# 标题\n\nabcd\n";
        let changed = "# 标题\n\nwxyz\n";
        assert_eq!(orig.len(), changed.len());
        std::fs::write(&p, orig).unwrap();
        let mut s = DocSession::open(p.to_str().unwrap()).unwrap();
        let mtime = std::fs::metadata(&p).unwrap().modified().unwrap();

        std::fs::write(&p, changed).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&p)
            .unwrap()
            .set_modified(mtime)
            .unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().modified().unwrap(), mtime);
        assert_eq!(std::fs::metadata(&p).unwrap().len(), orig.len() as u64);

        let err = s.save().unwrap_err();
        assert!(
            err.contains("其他程序"),
            "同长度同 mtime 改写被漏过了：{err}"
        );
        assert_eq!(
            std::fs::read_to_string(&p).unwrap(),
            changed,
            "外部修改被覆盖了"
        );
        let _ = std::fs::remove_file(&p);
    }

    /// M0.6：保存是**原样写回**——没改过的文件写回去后字节一模一样。
    #[test]
    fn 保存是原样写回() {
        let p = std::env::temp_dir().join("md_editor_save_test.md");
        let orig = "# 标题\r\n\r\n正文 **粗体**\r\n";
        std::fs::write(&p, orig).unwrap();
        let mut s = DocSession::open(p.to_str().unwrap()).unwrap();

        // 没改过 → 写回去字节不变
        s.save().unwrap();
        assert_eq!(
            std::fs::read(&p).unwrap(),
            orig.as_bytes(),
            "未改动却写坏了文件"
        );

        // 改一个字 → 写回去只有那一处变了（行尾仍是 CRLF）
        // 注意：`edit` 收的是**全局 UTF-16** 偏移，不是字节偏移（"标题"是中文，两者不等）。
        let at = orig.find("正文").unwrap();
        let u16 = s.editor.doc.byte_to_utf16(at) as u32;
        s.editor.edit(u16, u16, "新");
        s.save().unwrap();
        let after = std::fs::read_to_string(&p).unwrap();
        assert!(
            after.starts_with("# 标题\r\n\r\n新正文"),
            "写回内容不对：{after:?}"
        );
        assert!(after.contains("\r\n"), "行尾风格被改了：{after:?}");

        // 另存为：内容写到新路径，归属路径换过去
        let p2 = std::env::temp_dir().join("md_editor_save_test2.md");
        assert!(!s.save_as(p2.to_str().unwrap()).unwrap());
        assert_eq!(s.path, canonical_key(p2.to_str().unwrap()).unwrap());
        assert_eq!(std::fs::read_to_string(&p2).unwrap(), after);

        // Enter 占位 ZWSP 落盘前刮掉，磁盘上不留幽灵字符
        let p3 = std::env::temp_dir().join("md_editor_save_zwsp.md");
        let mut z = DocSession::empty();
        z.editor.edit(0, 0, "hi");
        let end = z.editor.doc.text().encode_utf16().count() as u32;
        z.editor.edit_placeholder(end, end, "\n\n\u{200b}");
        assert!(z.editor.doc.text().contains('\u{200b}'));
        assert!(z.save_as(p3.to_str().unwrap()).unwrap());
        let disk = std::fs::read_to_string(&p3).unwrap();
        assert!(!disk.contains('\u{200b}'), "磁盘仍有 ZWSP：{disk:?}");
        assert_eq!(disk, "hi\n\n");
        let _ = std::fs::remove_file(&p3);

        // 别人改过盘 → 拒绝覆盖，磁盘上仍是那份改动
        std::fs::write(&p2, "外部修改\n").unwrap();
        let err = s.save().unwrap_err();
        assert!(err.contains("其他程序"), "{err}");
        assert_eq!(std::fs::read_to_string(&p2).unwrap(), "外部修改\n");

        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(&p2);
    }
}
