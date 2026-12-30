//! 长稿源码面板的有界读取与版本化替换。前端坐标始终以原文件 UTF-16 码元为单位。
use super::edit::{EditOut, Editor, MergeMode};
use serde::{Deserialize, Serialize};

const LIMIT: usize = 96 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourcePage {
    pub(crate) version: u64,
    pub(crate) first: usize,
    pub(crate) total: usize,
    pub(crate) origin: usize,
    pub(crate) extent: usize,
    pub(crate) raw: String,
    pub(crate) crlf: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceEdit {
    version: u64,
    start: u32,
    end: u32,
    text: String,
    merge: bool,
    merge_seed: bool,
}

#[derive(Serialize)]
pub(crate) struct SourceResult {
    pub(crate) out: EditOut,
    version: u64,
    total: usize,
    extent: usize,
}

impl Editor {
    pub(crate) fn source_page(
        &mut self,
        line: Option<usize>,
        at: Option<usize>,
        rows: usize,
    ) -> SourcePage {
        let doc = &mut self.doc;
        let total = doc.line_count();
        let extent = doc.byte_to_utf16(doc.len());
        let visible = rows.clamp(16, 160);
        let margin = visible.div_ceil(2).max(12);
        let row = match at {
            Some(pos) => doc.line_of_utf16(pos.min(extent)) - 1,
            None => line.unwrap_or(0).min(total - 1),
        };
        let pivot = at
            .unwrap_or_else(|| doc.line_start_utf16(row + 1))
            .min(extent);
        let mut first = row.saturating_sub(margin);
        let mut after = (row + visible + margin).min(total);
        while first < row && pivot - doc.line_start_utf16(first + 1) > LIMIT / 3 {
            first += 1;
        }
        let mut origin = doc.line_start_utf16(first + 1);
        if pivot - origin > LIMIT / 3 {
            origin = pivot - LIMIT / 3;
        }
        let begin = doc.utf16_to_byte(origin);
        origin = doc.byte_to_utf16(begin);
        let bound = origin.saturating_add(LIMIT);
        while after > row + 1 && doc.line_start_utf16(after) > bound {
            after -= 1;
        }
        let next = if after == total {
            extent
        } else {
            doc.line_start_utf16(after + 1)
        };
        let stop = if next > bound && after > row + 1 {
            doc.line_start_byte(after)
        } else {
            doc.utf16_to_byte(next.min(bound))
        };
        let mut raw = doc.copy_range(begin..stop);
        if stop < doc.len() && raw.ends_with('\n') {
            raw.pop();
            if raw.ends_with('\r') {
                raw.pop();
            }
        } else if stop < doc.len() && raw.ends_with('\r') {
            raw.pop();
        }
        doc.trim_pages(begin..stop);
        SourcePage {
            first,
            total,
            origin,
            extent,
            raw,
            version: doc.serial,
            crlf: self.crlf,
        }
    }

    fn checked_offsets(
        &self,
        version: u64,
        start: usize,
        end: usize,
    ) -> Result<std::ops::Range<usize>, String> {
        let doc = &self.doc;
        if version != doc.serial {
            return Err("文稿已变化，请重新定位源码后再编辑".into());
        }
        if start > end || end > doc.byte_to_utf16(doc.len()) {
            return Err("源码范围已失效".into());
        }
        let byte = |at: usize| {
            let offset = doc.utf16_to_byte(at);
            if doc.byte_to_utf16(offset) != at
                || (offset > 0
                    && offset < doc.len()
                    && doc.slice(offset - 1, offset) == "\r"
                    && doc.slice(offset, offset + 1) == "\n")
            {
                Err("源码位置位于字符或换行内部".to_owned())
            } else {
                Ok(offset)
            }
        };
        Ok(byte(start)?..byte(end)?)
    }

    pub(crate) fn source_slice(
        &self,
        version: u64,
        start: usize,
        end: usize,
    ) -> Result<String, String> {
        if start > end || end - start > LIMIT {
            return Err("源码读取范围过大".into());
        }
        // 分片复制等命令的中间片段可能正好以半个代理对或 CR 结束。
        let mut boundary = end;
        if end - start == LIMIT && end <= self.doc.byte_to_utf16(self.doc.len()) {
            let byte = self.doc.utf16_to_byte(end);
            boundary = self.doc.byte_to_utf16(byte);
            if byte > 0 && byte < self.doc.len() && self.doc.slice(byte - 1, byte) == "\r" {
                boundary -= 1;
            }
        }
        let r = self.checked_offsets(version, start, boundary)?;
        Ok(self.doc.copy_range(r))
    }

    pub(crate) fn source_edit(&mut self, change: SourceEdit) -> Result<SourceResult, String> {
        self.checked_offsets(change.version, change.start as usize, change.end as usize)?;
        let mode = if change.merge_seed {
            MergeMode::Seed
        } else if change.merge {
            MergeMode::Merge
        } else {
            MergeMode::Off
        };
        let out = self.edit_with_mode(change.start, change.end, &change.text, mode);
        Ok(SourceResult {
            out,
            version: self.doc.serial,
            total: self.doc.line_count(),
            extent: self.doc.byte_to_utf16(self.doc.len()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_windows_roundtrip_and_version() {
        let text = "头😀\r\n\r\n中文尾行\n".repeat(25000);
        let mut editor = Editor::new(&text);
        for at in [0, 23, 90000, text.encode_utf16().count()] {
            let page = editor.source_page(None, Some(at), 32);
            assert!(at >= page.origin && at <= page.origin + page.raw.encode_utf16().count());
            let bytes = editor.doc.utf16_to_byte(page.origin);
            assert!(text[bytes..].starts_with(&page.raw));
            assert!(page.raw.len() < 5000);
        }
        let page = editor.source_page(Some(6000), None, 30);
        assert!(page.crlf);
        assert!(editor.source_slice(page.version, 2, 3).is_err());
        assert!(editor.source_slice(page.version, 5, 1).is_err());
        assert!(editor.source_slice(page.version, 0, 4).is_err());
        assert!(editor.source_slice(page.version, 0, LIMIT + 1).is_err());
        let make = || SourceEdit {
            version: page.version,
            start: 1,
            end: 3,
            text: "改".to_owned(),
            merge: false,
            merge_seed: false,
        };
        let after = editor.source_edit(make()).unwrap();
        assert!(editor.source_edit(make()).is_err());
        assert!(editor.source_slice(page.version, 0, 1).is_err());
        assert_eq!(editor.source_slice(after.version, 0, 2).unwrap(), "头改");
        editor.undo().unwrap();
        assert!(editor.source_slice(after.version, 0, 2).is_err());
        assert_eq!(editor.doc.text(), text);
    }

    #[test]
    fn page_bounds_empty_terminal_and_single_long_line() {
        let mut blank = Editor::new("");
        assert_eq!(blank.source_page(Some(999), None, 1).raw, "");
        let input = "甲😀".repeat(180000) + "\r\n";
        let mut editor = Editor::new(&input);
        for at in [0, 110000, 539997, 540002] {
            let page = editor.source_page(None, Some(at), 100);
            let end = page.origin + page.raw.encode_utf16().count();
            assert!(page.origin <= at && end >= at);
            assert!(end - page.origin <= LIMIT);
            assert_eq!(
                editor.source_slice(page.version, page.origin, end).unwrap(),
                page.raw
            );
        }
    }
}
