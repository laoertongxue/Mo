//! 大文稿的内存快照。只在空行切页，各页独立压缩，不依赖原文件继续存在。
//! 首次读取某页时解压；需要全文的操作仍可取得连续的 UTF-8 字符串。
use std::ops::Range;
use std::sync::{Arc, OnceLock};
use zstd::bulk::{Compressor, Decompressor};

#[derive(Clone, Debug)]
struct Page {
    start: usize,
    size: usize,
    has_zwsp: bool,
    bytes: Arc<[u8]>,
    dictionary: Option<Arc<[u8]>>,
    text: OnceLock<String>,
}

impl Page {
    fn decode(&self, decoder: &mut Option<Decompressor<'static>>) -> String {
        // 压缩数据只来自本进程刚验证过的 UTF-8；从不接受外部压缩流。
        let bytes = if let Some(dict) = &self.dictionary {
            decoder
                .get_or_insert_with(|| {
                    Decompressor::with_dictionary(dict).expect("invalid internal dictionary")
                })
                .decompress(&self.bytes, self.size)
        } else {
            zstd::bulk::decompress(&self.bytes, self.size)
        }
        .expect("invalid internal page");
        String::from_utf8(bytes).expect("invalid internal UTF-8")
    }

    fn text(&self) -> &str {
        self.text.get_or_init(|| self.decode(&mut None))
    }
}

#[derive(Clone, Default, Debug)]
pub(crate) struct Pages {
    pages: Vec<Page>,
    len: usize,
    flat: OnceLock<String>,
    // flat 在首次展开后可能已经被编辑，不能一概作为可丢弃缓存。
    flat_edited: bool,
}

/// 每份文档仅共享一份不可变字典，编码器只在读入期间存活。最初几页独立
/// 压缩，后续页面可引用前文常见词句。原文修改、冷页淘汰不会改变字典。
#[derive(Default)]
pub(crate) struct PageEncoder {
    sample: Vec<u8>,
    dictionary: Option<Arc<[u8]>>,
    codec: Option<Compressor<'static>>,
}

impl PageEncoder {
    fn compress(&mut self, text: &str) -> (Vec<u8>, Option<Arc<[u8]>>) {
        const LIMIT: usize = 256 * 1024;
        if self.sample.len() < LIMIT && self.dictionary.is_none() {
            let take = (LIMIT - self.sample.len()).min(text.len());
            self.sample.extend_from_slice(&text.as_bytes()[..take]);
        } else if self.dictionary.is_none() {
            let sample: Arc<[u8]> = std::mem::take(&mut self.sample).into();
            self.codec = Compressor::with_dictionary(3, &sample).ok();
            self.dictionary = Some(sample);
        }
        if let Some(codec) = &mut self.codec {
            return (
                codec.compress(text.as_bytes()).unwrap_or_default(),
                self.dictionary.clone(),
            );
        }
        (
            zstd::bulk::compress(text.as_bytes(), 1).unwrap_or_default(),
            None,
        )
    }
}

impl Pages {
    pub(crate) fn push(&mut self, text: String, encoder: &mut PageEncoder) {
        let size = text.len();
        let has_zwsp = text.contains('\u{200b}');
        let (bytes, dictionary) = encoder.compress(&text);
        let (bytes, text, dictionary) = if !bytes.is_empty() && bytes.len() < size * 3 / 4 {
            (bytes.into(), OnceLock::new(), dictionary)
        } else {
            (Arc::default(), OnceLock::from(text), None)
        };
        self.pages.push(Page {
            start: self.len,
            size,
            has_zwsp,
            bytes,
            dictionary,
            text,
        });
        self.len += size;
    }

    pub(crate) fn len(&self) -> usize {
        self.len
    }

    fn join(&self) -> String {
        let mut s = String::with_capacity(self.len);
        let mut decoder = None;
        for page in &self.pages {
            if let Some(text) = page.text.get() {
                s.push_str(text);
            } else {
                s.push_str(&page.decode(&mut decoder));
            }
        }
        s
    }

    pub(super) fn copy_text(&self) -> String {
        self.flat.get().cloned().unwrap_or_else(|| self.join())
    }

    /// 后台快照逐页输出，解压缓冲在进入下一页前释放，不生成或缓存整篇字符串。
    pub(crate) fn write_chunks(
        &self,
        mut write: impl FnMut(&[u8]) -> std::io::Result<()>,
    ) -> std::io::Result<()> {
        if let Some(text) = self.flat.get() {
            return write(text.as_bytes());
        }
        let mut decoder = None;
        for page in &self.pages {
            if let Some(text) = page.text.get() {
                write(text.as_bytes())?;
            } else {
                write(page.decode(&mut decoder).as_bytes())?;
            }
        }
        Ok(())
    }

    /// 保存快照共享不可变压缩页。只复制编辑过或未压缩的页，不复制已解压的缓存。
    pub(super) fn snapshot(&self) -> Option<Box<Self>> {
        if self.flat.get().is_some() {
            // 展开后编辑直接修改 flat，此时压缩页已不再是最新正文。
            return None;
        }
        let pages = self
            .pages
            .iter()
            .map(|page| Page {
                start: page.start,
                size: page.size,
                has_zwsp: page.has_zwsp,
                bytes: page.bytes.clone(),
                dictionary: page.dictionary.clone(),
                text: if page.bytes.is_empty() {
                    page.text.clone()
                } else {
                    OnceLock::new()
                },
            })
            .collect();
        Some(Box::new(Self {
            pages,
            len: self.len,
            flat: OnceLock::new(),
            flat_edited: false,
        }))
    }

    pub(crate) fn full(&self) -> &str {
        self.flat.get_or_init(|| self.join())
    }
    pub(super) fn into_full(mut self) -> String {
        self.flat.take().unwrap_or_else(|| self.join())
    }

    fn index(&self, byte: usize) -> usize {
        self.pages
            .partition_point(|p| p.start <= byte)
            .saturating_sub(1)
    }

    pub(super) fn copy_range(&self, r: Range<usize>) -> String {
        if r.is_empty() { return String::new(); }
        if let Some(flat) = self.flat.get() { return flat[r].to_owned(); }
        let mut text = String::with_capacity(r.len());
        let mut decoder = None;
        for p in self.pages[self.index(r.start)..].iter().take_while(|p| p.start < r.end) {
            let begin = r.start.saturating_sub(p.start);
            let end = (r.end - p.start).min(p.size);
            if let Some(s) = p.text.get() {
                text.push_str(&s[begin..end]);
            } else {
                text.push_str(&p.decode(&mut decoder)[begin..end]);
            }
        }
        text
    }

    pub(super) fn range(&self, r: Range<usize>) -> (&str, usize) {
        if let Some(text) = self.flat.get() {
            return (text, 0);
        }
        let p = &self.pages[self.index(r.start)];
        if r.end <= p.start + p.size {
            (p.text(), p.start)
        } else {
            (self.full(), 0)
        }
    }

    /// 可丢弃的只有仍带压缩快照的未修改页，编辑过的页始终保留。
    pub(super) fn trim(&mut self, keep: Range<usize>) {
        if self.pages.len() <= 12 {
            return;
        }
        let start = self.index(keep.start).saturating_sub(2);
        let last = self.index(keep.end).saturating_add(2);
        for (i, page) in self.pages.iter_mut().enumerate() {
            if (i < start || i > last) && !page.bytes.is_empty() && page.text.get().is_some() {
                page.text.take();
            }
        }
    }

    pub(super) fn contains_zwsp(&self) -> bool {
        self.flat.get().map_or_else(
            || self.pages.iter().any(|p| p.has_zwsp),
            |s| s.contains('\u{200b}'),
        )
    }

    pub(super) fn might_contain_zwsp(&self, start: usize, end: usize) -> bool {
        self.flat.get().is_some()
            || self.pages[self.index(start)..=self.index(end.saturating_sub(1).max(start))]
                .iter()
                .any(|p| p.has_zwsp)
    }

    /// 未改动的压缩页共享同一份不可变字节；其余页必须逐字比对。
    pub(super) fn matches_snapshot(&self, saved: &Pages) -> bool {
        !self.flat_edited
            && !saved.flat_edited
            && self.len == saved.len
            && self.pages.len() == saved.pages.len()
            && self.pages.iter().zip(&saved.pages).all(|(a, b)| {
                a.start == b.start
                    && a.size == b.size
                    && if a.bytes.is_empty() {
                        b.bytes.is_empty() && a.text.get() == b.text.get()
                    } else {
                        Arc::ptr_eq(&a.bytes, &b.bytes)
                    }
            })
    }

    pub(super) fn can_edit_page(&self, start: usize, end: usize) -> bool {
        if self.flat.get().is_some() || self.pages.is_empty() {
            return false;
        }
        let page = &self.pages[self.index(start)];
        end <= page.start + page.size && end - start < page.size
    }

    pub(super) fn release_cache(&mut self) {
        if !self.flat_edited {
            self.flat.take();
        }
        for page in &mut self.pages {
            if !page.bytes.is_empty() {
                page.text.take();
            }
        }
    }

    pub(super) fn replace_inline(&mut self, byte: usize, old: usize, s: &str) {
        let delta = s.len() as isize - old as isize;
        if let Some(full) = self.flat.get_mut() {
            full.replace_range(byte..byte + old, s);
            self.flat_edited = true;
        } else {
            let i = self.index(byte);
            let page = &mut self.pages[i];
            page.text();
            let text = page.text.get_mut().unwrap();
            text.replace_range(byte - page.start..byte - page.start + old, s);
            if s.contains('\u{200b}') {
                page.has_zwsp = true;
            } else if page.has_zwsp && old != 0 {
                page.has_zwsp = text.contains('\u{200b}');
            }
            page.bytes = Arc::default();
            page.dictionary = None;
            page.size = page.size.wrapping_add_signed(delta);
            for p in &mut self.pages[i + 1..] {
                p.start = p.start.wrapping_add_signed(delta);
            }
        }
        self.len = self.len.wrapping_add_signed(delta);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 只回收可重建页面_已编辑的展开稿不能丢失() {
        let mut pages = Pages::default();
        let mut encoder = PageEncoder::default();
        let raw = "测试段落😀".repeat(3072);
        pages.push(raw.clone(), &mut encoder);
        let _ = pages.range(0..3);
        assert_eq!(pages.full(), raw);
        pages.release_cache();
        assert!(pages.flat.get().is_none());
        assert!(pages.pages[0].text.get().is_none());
        assert_eq!(pages.full(), raw);
        pages.replace_inline(0, 3, "改");
        pages.release_cache();
        assert_eq!(pages.copy_text(), raw.replacen('测', "改", 1));
    }

    #[test]
    fn 快照共享冷页并把后续编辑留给原稿() {
        let mut pages = Pages::default();
        let mut encoder = PageEncoder::default();
        let first = "测试页面".repeat(2000);
        pages.push(first.clone(), &mut encoder);
        pages.push("第二页".repeat(1000), &mut encoder);
        pages.replace_inline(0, 3, "新");
        let saved = pages.copy_text();
        let snapshot = pages.snapshot().unwrap();
        let mut bytes = Vec::new();
        snapshot
            .write_chunks(|chunk| {
                bytes.extend_from_slice(chunk);
                Ok(())
            })
            .unwrap();
        assert_eq!(bytes, saved.as_bytes());
        assert!(snapshot.flat.get().is_none());
        assert!(Arc::ptr_eq(&snapshot.pages[1].bytes, &pages.pages[1].bytes));
        assert!(snapshot.pages[1].text.get().is_none());
        pages.replace_inline(first.len(), 3, "末");
        pages.replace_inline(0, 3, "又");
        assert_eq!(snapshot.full(), saved);
        assert_ne!(pages.full(), snapshot.full());
        pages.replace_inline(0, 3, "后");
        assert!(pages.snapshot().is_none());
        assert!(pages.full().starts_with('后'));
    }

    #[test]
    fn 共享字典不受早期页面编辑和页面回收影响() {
        let mut pages = Pages::default();
        let mut encoder = PageEncoder::default();
        let mut expected = String::new();
        for n in 0..24 {
            let text = format!("第{n}页 {}", "春江潮水😀".repeat(4400));
            expected.push_str(&text);
            pages.push(text, &mut encoder);
        }
        drop(encoder);
        assert!(pages.pages[20].dictionary.is_some());
        pages.replace_inline(0, 3, "开头");
        expected.replace_range(0..3, "开头");
        let at = pages.pages[20].start;
        assert!(pages.range(at..at + 3).0.starts_with("第20页"));
        pages.trim(0..10);
        assert!(pages.pages[20].text.get().is_none());
        pages.replace_inline(at, 3, "新的");
        expected.replace_range(at..at + 3, "新的");
        assert_eq!(pages.copy_text(), expected);
        assert_eq!(pages.into_full(), expected);
    }

    #[test]
    fn 淘汰远处页面后编辑仍然存在且可重新读取() {
        let mut pages = Pages::default();
        let mut encoder = PageEncoder::default();
        let mut expected = String::new();
        for i in 0..30 {
            let part = format!("第{i}页{}", "中文正文😀".repeat(500));
            expected.push_str(&part);
            pages.push(part, &mut encoder);
        }
        let at = pages.pages[2].start;
        let earlier = pages.pages[1].start;
        assert!(!pages.pages[1].bytes.is_empty());
        pages.range(earlier..earlier + 3);
        assert!(pages.pages[1].text.get().is_some());
        pages.replace_inline(at, 3, "修改后");
        expected.replace_range(at..at + 3, "修改后");
        pages.trim(pages.len() - 8..pages.len());
        assert!(pages.pages[1].text.get().is_none());
        assert!(pages.pages[2].text.get().is_some());
        assert!(pages.range(earlier..earlier + 3).0.starts_with("第1页"));
        assert_eq!(pages.copy_text(), expected);
        assert!(pages.flat.get().is_none());
        assert_eq!(pages.full(), expected);
        pages.replace_inline(at, 9, "第");
        expected.replace_range(at..at + 9, "第");
        assert_eq!(pages.into_full(), expected);
    }
}
