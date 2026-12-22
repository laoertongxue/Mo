//! 大文稿的内存快照。只在空行切页，各页独立压缩，不依赖原文件继续存在。
//! 首次读取某页时解压；需要全文的操作仍可取得连续的 UTF-8 字符串。
use std::ops::Range;
use std::sync::{Arc, OnceLock};
use zstd::bulk::{Compressor, Decompressor};

#[derive(Clone, Debug)]
struct Page {
    start: usize,
    size: usize,
    bytes: Box<[u8]>,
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
        let (bytes, dictionary) = encoder.compress(&text);
        let (bytes, text, dictionary) = if !bytes.is_empty() && bytes.len() < size * 3 / 4 {
            (bytes.into_boxed_slice(), OnceLock::new(), dictionary)
        } else {
            (Box::default(), OnceLock::from(text), None)
        };
        self.pages.push(Page {
            start: self.len,
            size,
            bytes,
            dictionary,
            text,
        });
        self.len += size;
    }

    pub(super) fn len(&self) -> usize {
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

    pub(super) fn full(&self) -> &str {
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

    pub(super) fn replace_inline(&mut self, byte: usize, old: usize, s: &str) {
        let delta = s.len() as isize - old as isize;
        if let Some(full) = self.flat.get_mut() {
            full.replace_range(byte..byte + old, s);
        } else {
            let i = self.index(byte);
            let page = &mut self.pages[i];
            page.text();
            page.text
                .get_mut()
                .unwrap()
                .replace_range(byte - page.start..byte - page.start + old, s);
            page.bytes = Box::default();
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
