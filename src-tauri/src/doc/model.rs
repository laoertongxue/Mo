//! 文档模型：UTF-8 字节偏移 ⇄ UTF-16 code unit 偏移的双向换算。
//!
//! 为什么需要两套坐标：comrak 的 `sourcepos` 给的是 **UTF-8 字节**列号，
//! 而浏览器的 `Selection.start` / `Range` 偏移是 **UTF-16 code unit**。
//! 一个中文字是 1 个 UTF-16 unit 但 2–4 个 UTF-8 字节，两套坐标不能直接互换。
//! 实测：输入 "中文测试abc"，JS 侧长度 7，字节侧 15，**差 8**。
//!
//! 口径（comrak 实测）：
//! - `start.column` 是首字节的 1-based 位置 → `byte = line_start + (column - 1)`
//! - `end.column` 是**末字节**的 1-based 位置 → `byte = line_start + column`（exclusive）
//!
//! 性能约定：换算是块内操作（虚拟化后每次只处理一个小块），
//! 所以用「二分定位行 + 行内扫描」，不做全文扫描。
//! 同一行内的连续输入只累计后文偏移，换行或跨行编辑时才合并行首表。

use super::pages::Pages;
use std::ops::Range;

/// 一段文本的 UTF-16 code unit 长度。
fn utf16_len(s: &str) -> usize {
    // 有效 UTF-8 中仅 4 字节码点占两个 UTF-16 单元。长行用字节查找，
    // 短行直接解码，避免为每次光标局部换算建立扫描器。
    if s.len() < 96 {
        return s.chars().map(char::len_utf16).sum();
    }
    let bytes = s.as_bytes();
    s.chars().count()
        + memchr::memchr3_iter(0xf0, 0xf1, 0xf2, bytes).count()
        + memchr::memchr2_iter(0xf3, 0xf4, bytes).count()
}

/// 把 `i` 向下取到最近的字符边界，避免把多字节字符或代理对切开。
pub(crate) fn floor_char_boundary(s: &str, i: usize) -> usize {
    if i >= s.len() {
        return s.len();
    }
    let mut i = i;
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

/// 后缀的第一个数组下标。行内编辑不改变换行符归属，两张表共享分界点。
#[derive(Clone, Copy, Debug, Default)]
struct LineShift {
    from: usize,
    bytes: isize,
    utf16: isize,
}

impl LineShift {
    fn at(self, starts: &[usize], index: usize, delta: isize) -> usize {
        if index < self.from {
            starts[index]
        } else {
            starts[index].wrapping_add_signed(delta)
        }
    }

    fn line(self, starts: &[usize], offset: usize, delta: isize) -> usize {
        // 删除可使后缀原始值和修改后的逻辑位置不同，不能直接搜索旧表。
        if delta == 0 || self.from == starts.len() {
            return starts.partition_point(|&x| x <= offset).max(1);
        }
        let (head, tail) = starts.split_at(self.from);
        if offset < tail[0].wrapping_add_signed(delta) {
            return head.partition_point(|&x| x <= offset).max(1);
        }
        self.from + tail.partition_point(|&x| x.wrapping_add_signed(delta) <= offset)
    }
}

// 跨标签重开和撤销也不能使旧窗口的编辑再次生效。
fn source_serial() -> u64 {
    static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// 文档：持有 UTF-8 文本与两张行首表（字节 / UTF-16）。
#[derive(Clone, Debug)]
pub struct Document {
    pub(crate) serial: u64,
    text: String,
    pages: Option<Box<Pages>>,
    /// 第 i 行（1-based）的起始字节偏移。`line_starts[0] == 0`。
    line_starts: Vec<usize>,
    /// 第 i 行（1-based）的起始 UTF-16 偏移。
    line_utf16_starts: Vec<usize>,
    shift: LineShift,
    /// 测试用：上一次 `replace` 有没有触发"整表重建"自愈。
    /// 触发 = 增量维护算错了（release 里没有兜底，会带着错的表继续跑）。
    #[cfg(test)]
    pub(crate) table_rebuilt: bool,
}

impl Document {
    pub fn new(text: &str) -> Self {
        // comrak 把裸 `\r`（旧 Mac CR-only）也当换行，但行模型只认 `\n`
        // → 不归一就会让 sourcepos 行号错位、块区间越界/重叠甚至 panic。
        // 只改孤立 `\r`；`\r\n` 原样保留（Model B 的 CRLF 字节保持）。
        Self::from_string(text.to_owned())
    }

    pub(crate) fn from_string(mut text: String) -> Self {
        if let std::borrow::Cow::Owned(normalized) = normalize_bare_cr(&text) {
            text = normalized;
        }
        let (line_starts, line_utf16_starts) = split_lines(&text, 0, 0);
        Self {
            serial: source_serial(),
            text,
            pages: None,
            line_starts,
            line_utf16_starts,
            shift: LineShift::default(),
            #[cfg(test)]
            table_rebuilt: false,
        }
    }

    pub(crate) fn extend_page(&mut self, part: &Self, base: usize, u16_base: usize) {
        self.line_starts
            .extend(part.line_starts.iter().skip(1).map(|n| base + n));
        self.line_utf16_starts
            .extend(part.line_utf16_starts.iter().skip(1).map(|n| u16_base + n));
    }

    pub(crate) fn attach(&mut self, pages: Pages) {
        debug_assert!(self.text.is_empty());
        self.pages = Some(Box::new(pages));
    }

    pub(crate) fn into_text(self) -> String {
        self.pages.map_or(self.text, |p| p.into_full())
    }

    /// 需要拥有字符串的 IPC 直接生成结果，不在文档内多保留一次展开副本。
    pub(crate) fn copy_text(&self) -> String {
        self.pages
            .as_ref()
            .map_or_else(|| self.text.clone(), |p| p.copy_text())
    }

    pub fn text(&self) -> &str {
        self.pages.as_ref().map_or(&self.text, |pages| pages.full())
    }

    /// 只复制相交的页，避免一个跨页窗口将整篇长稿展开并留在缓存。
    pub(crate) fn copy_range(&self, range: std::ops::Range<usize>) -> String {
        match &self.pages {
            Some(pages) => pages.copy_range(range),
            None => self.text[range].to_owned(),
        }
    }

    pub(super) fn slice(&self, start: usize, end: usize) -> &str {
        let start = start.min(self.len());
        let end = end.min(self.len()).max(start);
        let (text, base) = self
            .pages
            .as_ref()
            .map_or((self.text.as_str(), 0), |p| p.range(start..end));
        &text[floor_char_boundary(text, start - base)..floor_char_boundary(text, end - base)]
    }

    pub(crate) fn trim_pages(&mut self, keep: Range<usize>) {
        if let Some(pages) = &mut self.pages {
            pages.trim(keep);
        }
    }

    pub(crate) fn release_page_cache(&mut self) {
        if let Some(pages) = &mut self.pages {
            pages.release_cache();
        }
    }

    pub(super) fn paged(&self) -> bool {
        self.pages.is_some()
    }

    pub(crate) fn snapshot_pages(&self) -> Option<Box<Pages>> {
        self.pages.as_ref()?.snapshot()
    }

    pub(super) fn contains_zwsp(&self) -> bool {
        self.pages
            .as_ref()
            .map_or_else(|| self.text.contains('\u{200b}'), |p| p.contains_zwsp())
    }

    pub(super) fn might_contain_zwsp(&self, start: usize, end: usize) -> bool {
        self.pages
            .as_ref()
            .is_none_or(|p| p.might_contain_zwsp(start, end))
    }

    pub(crate) fn matches_snapshot(&self, saved: &Pages) -> bool {
        self.pages
            .as_ref()
            .is_some_and(|p| p.matches_snapshot(saved))
    }

    /// 编辑器已确认这是独立正文段界的插入或反向删除。换行在一页内时只改该页，
    /// 新增行首落在插入串内部，其余行首沿用延迟平移。跨页或拆开 CRLF 则走完整路径。
    pub(super) fn replace_paragraph_break(&mut self, start: usize, old: &str, new: &str) {
        self.serial = source_serial();
        let end = start + old.len();
        if !self
            .pages
            .as_ref()
            .is_some_and(|p| p.can_edit_page(start, end))
            || (start > 0 && self.slice(start - 1, start) == "\r")
        {
            self.replace(start..end, new);
            return;
        }
        let first = self.line_of_byte(start);
        let removed = old.bytes().filter(|&c| c == b'\n').count();
        let (starts, units) = split_lines(new, start, self.byte_to_utf16(start));
        let inserted = starts.len() - 1;
        self.commit_shift();
        self.pages
            .as_mut()
            .unwrap()
            .replace_inline(start, old.len(), new);
        self.line_starts
            .splice(first..first + removed, starts.into_iter().skip(1));
        self.line_utf16_starts
            .splice(first..first + removed, units.into_iter().skip(1));
        self.shift_lines(
            first + inserted,
            new.len() as isize - old.len() as isize,
            utf16_len(new) as isize - utf16_len(old) as isize,
        );
    }

    pub(super) fn replace_inline(&mut self, at: usize, old: &str, s: &str) {
        self.serial = source_serial();
        let line = self.line_of_byte(at);
        self.pages
            .as_mut()
            .unwrap()
            .replace_inline(at, old.len(), s);
        self.shift_lines(
            line,
            s.len() as isize - old.len() as isize,
            utf16_len(s) as isize - utf16_len(old) as isize,
        );
    }

    fn shift_lines(&mut self, first_line: usize, bytes: isize, utf16: isize) {
        if self.shift.from != first_line {
            self.commit_shift();
            self.shift.from = first_line;
        }
        self.shift.bytes += bytes;
        self.shift.utf16 += utf16;
    }

    /// 字节长度。
    pub fn len(&self) -> usize {
        self.pages.as_ref().map_or(self.text.len(), |p| p.len())
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// 行数（与 `text.split('\n').count()` 一致）。
    pub fn line_count(&self) -> usize {
        self.line_starts.len()
    }

    /// 第 `line` 行（1-based）的起始字节偏移。
    pub fn line_start_byte(&self, line: usize) -> usize {
        self.shift.at(&self.line_starts, line - 1, self.shift.bytes)
    }

    /// 第 `line` 行（1-based）的起始 UTF-16 偏移。
    pub fn line_start_utf16(&self, line: usize) -> usize {
        self.shift
            .at(&self.line_utf16_starts, line - 1, self.shift.utf16)
    }

    // ---------- comrak sourcepos 口径：行/列 ⇄ 字节偏移 ----------

    /// comrak `sourcepos.start` → 字节偏移（含）。
    ///
    /// `start.column` 是首字节的 1-based 位置。
    pub fn sourcepos_start_to_byte(&self, line: usize, column: usize) -> usize {
        let ls = self.line_start_byte(line);
        (ls + column.saturating_sub(1)).min(self.len())
    }

    /// comrak `sourcepos.end` → 字节偏移（**exclusive**）。
    ///
    /// `end.column` 指向**最后一个字节**的 1-based 位置，
    /// 所以 exclusive 终点是 `line_start + column`（不是 `column - 1`）。
    pub fn sourcepos_end_to_byte(&self, line: usize, column: usize) -> usize {
        let ls = self.line_start_byte(line);
        (ls + column).min(self.len())
    }

    // ---------- 字节 ⇄ UTF-16 ----------

    /// 全局 UTF-8 字节偏移 → 全局 UTF-16 偏移。
    ///
    /// 落在多字节字符内部的偏移会被下调到该字符的起点（不能切开字符）。
    pub fn byte_to_utf16(&self, byte: usize) -> usize {
        let byte = byte.min(self.len());
        let line = self.line_of_byte(byte);
        let ls = self.line_start_byte(line);
        let lu = self.line_start_utf16(line);
        lu + utf16_len(self.slice(ls, byte))
    }

    /// 全局 UTF-16 偏移 → 全局 UTF-8 字节偏移。
    ///
    /// 落在代理对中间的偏移会下调到该代理对的起点（不能切开代理对）。
    pub fn utf16_to_byte(&self, utf16: usize) -> usize {
        let line = self.line_of_utf16(utf16);
        let ls = self.line_start_byte(line);
        let lu = self.line_start_utf16(line);
        let end = if line < self.line_count() {
            self.line_start_byte(line + 1)
        } else {
            self.len()
        };
        let line_text = self.slice(ls, end);
        let target = utf16.saturating_sub(lu);

        let mut acc = 0usize;
        for (off, ch) in line_text.char_indices() {
            let w = ch.len_utf16();
            if acc + w > target {
                return ls + off; // 落在代理对中间 → 取其起点
            }
            acc += w;
            if acc == target {
                return ls + off + ch.len_utf8();
            }
        }
        self.len()
    }

    // ---------- 行定位 ----------

    /// 包含该字节偏移的行号（1-based）。
    pub fn line_of_byte(&self, byte: usize) -> usize {
        self.shift.line(&self.line_starts, byte, self.shift.bytes)
    }

    /// 包含该 UTF-16 偏移的行号（1-based）。
    pub fn line_of_utf16(&self, utf16: usize) -> usize {
        self.shift
            .line(&self.line_utf16_starts, utf16, self.shift.utf16)
    }

    // ---------- 编辑 ----------

    fn commit_shift(&mut self) {
        let shift = std::mem::take(&mut self.shift);
        if shift.bytes != 0 {
            for offset in &mut self.line_starts[shift.from..] {
                *offset = offset.wrapping_add_signed(shift.bytes);
            }
        }
        if shift.utf16 != 0 {
            for offset in &mut self.line_utf16_starts[shift.from..] {
                *offset = offset.wrapping_add_signed(shift.utf16);
            }
        }
    }

    /// 替换 `range`（字节区间）的内容为 `with`，并增量更新两张行首表。
    pub fn replace(&mut self, range: Range<usize>, with: &str) {
        self.serial = source_serial();
        #[cfg(test)]
        {
            self.table_rebuilt = false;
        }
        if let Some(pages) = self.pages.take() {
            self.text = pages.into_full();
        }
        let len = self.text.len();
        let start = range.start.min(len);
        let end = range.end.min(len).max(start);

        // 受影响的旧行区间（1-based，含）
        let first_line = self.line_of_byte(start);
        let mut last_line = if end > start {
            self.line_of_byte(end - 1)
        } else {
            first_line
        };

        let removed_slice = &self.text[start..end];
        let removed_len = end - start;
        let delta_byte = with.len() as isize - removed_len as isize;
        let delta_u16 = utf16_len(with) as isize - utf16_len(removed_slice) as isize;
        // 不能拆开 CRLF。行首表只有在换行不变时才可以整体平移。
        if !removed_slice.contains(['\r', '\n'])
            && !with.contains(['\r', '\n'])
            && !self.text[..start].ends_with('\r')
        {
            self.text.replace_range(start..end, with);
            self.shift_lines(first_line, delta_byte, delta_u16);
            // 后缀内部相对位置未变，只需要检查平移边界。
            if first_line < self.line_count() {
                let next = self.line_start_byte(first_line + 1);
                debug_assert!(next > self.line_start_byte(first_line));
                debug_assert_eq!(self.text.as_bytes()[next - 1], b'\n');
                debug_assert!(
                    self.line_start_utf16(first_line + 1) > self.line_start_utf16(first_line)
                );
            }
            return;
        }
        // 删掉的换行会把后面的行并进这一行。那些行的起点不能只做平移，
        // 否则 `A\nB` 删掉换行后会留下一个不属于任何换行的行首。
        let merged = removed_slice.bytes().filter(|&b| b == b'\n').count();
        self.commit_shift();
        if merged > 0 {
            last_line = (last_line + merged).min(self.line_starts.len());
        }

        // **原地替换**，不为整篇文档再分配一份字符串。
        // 2.4 MB / 44k 行的文档每键一次全量拷贝 = 每键白扔 2.4 MB 的分配与内存带宽
        // （实测这一项就占掉按键→上屏的一半时间）。
        self.text.replace_range(start..end, with);
        // 切开 `\r\n` 会留下裸 `\r`（comrak 当换行、行模型只认 `\n`）→ 就地归一成 `\n`，
        // 字节长度不变，行首表增量更新无需额外长度换算。
        normalize_bare_cr_after_replace(&mut self.text, start, with.len());

        // 受影响区间的起点：first_line 行的起点（其之前的内容未变）
        let p = self.line_start_byte(first_line);

        // 未受影响的尾部：旧文本中 last_line 之后的内容整体平移 delta
        let old_tail_start = self.line_starts.get(last_line).copied().unwrap_or(len);
        let tail_len = len - old_tail_start;
        let q = self.text.len() - tail_len; // 新文本里尾部的起点

        let (mut mid_starts, mut mid_u16) =
            split_lines(&self.text[p..q], p, self.line_start_utf16(first_line));
        // 受影响区间若以换行结尾，split_lines 会多出一个等于 q 的起点。
        // 后面还有没改到的尾部时，那个起点和尾部的第一行重复，要去掉。
        // 没有尾部时它是文末的空行（"\n" 的行首是 [0, 1]），必须留下。
        // 唯一的首行起点也不能被这次弹出清掉。
        //
        // 「还有没有尾部」看的是**行**，不是字节：尾部可能只剩一行空行
        // （字节数为 0，但行首表里实实在在有一项）→ 用 `tail_len > 0` 判会漏掉，
        // 结果多出一项重复的行首（release 里没人兜底）。
        if last_line < self.line_starts.len()
            && mid_starts.last() == Some(&q)
            && mid_starts.len() > 1
        {
            mid_starts.pop();
            mid_u16.pop();
        }
        if mid_starts.is_empty() {
            mid_starts.push(p);
            mid_u16.push(self.line_start_utf16(first_line));
        }

        // 行首表：替换受影响的那一段，尾部整体加上 delta。
        let tail_at = (first_line - 1) + mid_starts.len();
        self.line_starts
            .splice(first_line - 1..last_line, mid_starts);
        for s in self.line_starts[tail_at..].iter_mut() {
            *s = (*s as isize + delta_byte) as usize;
        }
        let tail_at = (first_line - 1) + mid_u16.len();
        self.line_utf16_starts
            .splice(first_line - 1..last_line, mid_u16);
        for u in self.line_utf16_starts[tail_at..].iter_mut() {
            *u = (*u as isize + delta_u16) as usize;
        }
        if !self.line_table_ok() {
            let (bytes, u16s) = split_lines(&self.text, 0, 0);
            self.line_starts = bytes;
            self.line_utf16_starts = u16s;
            #[cfg(test)]
            {
                self.table_rebuilt = true;
            }
        }
    }

    /// 行首表必须留着首行 0，并且除了首行，每个起点前面都是换行。
    fn line_table_ok(&self) -> bool {
        if self.line_starts.is_empty()
            || self.line_utf16_starts.is_empty()
            || self.line_starts[0] != 0
            || self.line_utf16_starts[0] != 0
            || self.line_starts.len() != self.line_utf16_starts.len()
        {
            return false;
        }
        let last = *self.line_starts.last().unwrap();
        let tail_ok = if self.text.is_empty() {
            self.line_starts.len() == 1
        } else if self.text.ends_with('\n') {
            last == self.text.len()
        } else {
            last < self.text.len()
        };
        if !tail_ok {
            return false;
        }
        // 逐行核对是 O(行数)。发行构建里打字路径不再做；调试构建和测试仍全表核对。
        #[cfg(debug_assertions)]
        {
            let bytes = self.text.as_bytes();
            self.line_starts.windows(2).all(|w| w[0] < w[1])
                && self.line_starts.iter().all(|s| *s <= self.text.len())
                && self
                    .line_starts
                    .iter()
                    .skip(1)
                    .all(|&s| s > 0 && bytes.get(s - 1) == Some(&b'\n'))
        }
        #[cfg(not(debug_assertions))]
        {
            true
        }
    }

    /// 在字节偏移 `at` 处插入 `s`。
    pub fn insert(&mut self, at: usize, s: &str) {
        self.replace(at..at, s);
    }

    /// 删除字节区间 `range`。
    pub fn delete(&mut self, range: Range<usize>) {
        self.replace(range, "");
    }
}

/// 替换后只检查受影响的局部区间：插入内容或删除边界处可能产生裸 `\r`。
fn normalize_bare_cr_after_replace(text: &mut String, start: usize, ins_len: usize) {
    let new_end = start + ins_len;
    let from = if start > 0 && text.as_bytes()[start - 1] == b'\r' {
        start - 1
    } else {
        start
    };
    let to = (new_end + 1).min(text.len());
    let mut i = floor_char_boundary(text, from);
    while i < to && i < text.len() {
        let bare = text.as_bytes()[i] == b'\r' && text.as_bytes().get(i + 1) != Some(&b'\n');
        if bare {
            text.replace_range(i..i + 1, "\n");
        }
        i += 1;
    }
}

/// 把孤立的 `\r`（不后随 `\n`）规范成 `\n`；`\r\n` 原样保留。
///
/// 旧 Mac CR-only 文件因此会在内存里以 LF 表示，保存时写回 LF（接受）；
/// CRLF 文档仍逐字节保留（Model B）。
fn normalize_bare_cr(s: &str) -> std::borrow::Cow<'_, str> {
    let bytes = s.as_bytes();
    let isolated = |i: usize| bytes[i] == b'\r' && bytes.get(i + 1) != Some(&b'\n');
    if !s.match_indices('\r').any(|(i, _)| isolated(i)) {
        return std::borrow::Cow::Borrowed(s);
    }
    let mut out = String::with_capacity(s.len());
    for (i, ch) in s.char_indices() {
        out.push(if isolated(i) { '\n' } else { ch });
    }
    std::borrow::Cow::Owned(out)
}

/// 把 `s` 按行切开，返回每行的起始字节偏移与起始 UTF-16 偏移。
///
/// 行的划分与 `str::split('\n')` 一致：`"a\nb"` 是 2 行，行首为 `[0, 2]`。
fn split_lines(s: &str, base_byte: usize, base_u16: usize) -> (Vec<usize>, Vec<usize>) {
    let mut bytes = vec![base_byte];
    let mut u16s = vec![base_u16];
    let mut b = base_byte;
    let mut u = base_u16;
    for part in s.split_inclusive('\n') {
        b += part.len();
        u += utf16_len(part);
        if part.ends_with('\n') {
            bytes.push(b);
            u16s.push(u);
        }
    }
    (bytes, u16s)
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- 黄金数据来自 comrak 1.2.0 的实测输出（架构文档 4.1 节）----
    // 原文：
    //   L1: "中文标题 **粗体** 测试"
    //   L2: "第二行 `代码` 尾部"
    //   L3: ""
    //   L4: "- 列表项 **加粗**"
    const GOLD: &str = "中文标题 **粗体** 测试\n第二行 `代码` 尾部\n\n- 列表项 **加粗**\n";

    #[test]
    fn 行列换算_对齐实测黄金数据() {
        let d = Document::new(GOLD);
        // 实测输出：Text L1:1–L1:13 → 字节 0..13 → "中文标题 "
        assert_eq!(d.sourcepos_start_to_byte(1, 1), 0);
        assert_eq!(d.sourcepos_end_to_byte(1, 13), 13);
        assert_eq!(&GOLD[0..13], "中文标题 ");

        // 实测输出：Strong L1:14–L1:23 → 字节 13..23 → "**粗体**"
        assert_eq!(d.sourcepos_start_to_byte(1, 14), 13);
        assert_eq!(d.sourcepos_end_to_byte(1, 23), 23);
        assert_eq!(&GOLD[13..23], "**粗体**");

        // 实测输出：Text L1:16–L1:21 → 字节 15..21 → "粗体"（不含 markdown 标记）
        assert_eq!(d.sourcepos_start_to_byte(1, 16), 15);
        assert_eq!(d.sourcepos_end_to_byte(1, 21), 21);
        assert_eq!(&GOLD[15..21], "粗体");

        // 实测输出：Code L2:11–L2:18 → 字节 41..49 → "`代码`"
        assert_eq!(d.sourcepos_start_to_byte(2, 11), 41);
        assert_eq!(d.sourcepos_end_to_byte(2, 18), 49);
        assert_eq!(&GOLD[41..49], "`代码`");
    }

    #[test]
    fn utf16与字节长度差_等于实测的8() {
        // 实测：输入 "中文测试abc" → JS(UTF-16) 长度 7，字节 15，差 8
        let d = Document::new("中文测试abc");
        assert_eq!(d.len(), 15);
        assert_eq!(d.byte_to_utf16(15), 7);
        assert_eq!(d.utf16_to_byte(7), 15);
    }

    #[test]
    fn 行首表与split_n一致() {
        for s in ["", "a", "a\n", "a\nb", "a\n\nb", "\n", "\n\n", "abc\ndef\n"] {
            let d = Document::new(s);
            assert_eq!(d.line_count(), s.split('\n').count(), "行数不一致: {:?}", s);
        }
    }

    #[test]
    fn 字节与utf16往返一致() {
        let d = Document::new(GOLD);
        for b in 0..=d.len() {
            if !d.text().is_char_boundary(b) {
                continue;
            }
            let u = d.byte_to_utf16(b);
            assert_eq!(d.utf16_to_byte(u), b, "byte {} → utf16 {} 往返失败", b, u);
        }
    }

    #[test]
    fn 多字节字符不得被切开() {
        let d = Document::new("中");
        // 字节 1、2 都在"中"内部 → 必须下调到 0
        assert_eq!(d.byte_to_utf16(1), 0);
        assert_eq!(d.byte_to_utf16(2), 0);
        assert_eq!(d.byte_to_utf16(3), 1);
    }

    #[test]
    fn emoji代理对不得被切开() {
        // "a😀b" = 6 字节 / 4 UTF-16 unit（😀 是 4 字节 / 2 unit 的代理对）
        let d = Document::new("a😀b");
        assert_eq!(d.len(), 6);
        assert_eq!(d.byte_to_utf16(6), 4);
        assert_eq!(d.utf16_to_byte(3), 5); // "a😀" = 1 + 2 unit → 结束于字节 5
                                           // 落在代理对中间（utf16 offset 2）→ 取代理对起点（字节 1）
        assert_eq!(d.utf16_to_byte(2), 1);
    }

    #[test]
    fn 编辑后两张行首表同步() {
        let mut d = Document::new(GOLD);
        let before_lines = d.line_count();
        let before_u16 = d.byte_to_utf16(d.len());

        // 插入两个中文字（6 字节 / 2 unit）→ 行数不变，总 unit +2
        d.insert(0, "中文");
        assert_eq!(d.line_count(), before_lines);
        assert_eq!(d.byte_to_utf16(d.len()), before_u16 + 2);

        // 删掉刚插入的（"中文" = 6 字节）
        d.delete(0..6);
        assert_eq!(d.text(), GOLD);
        assert_eq!(d.byte_to_utf16(d.len()), before_u16);

        // 插入带换行的内容 → 行数 +1
        d.insert(0, "x\n");
        assert_eq!(d.line_count(), before_lines + 1);

        // 删掉刚插入的（"x\n" = 2 字节）→ 完全回到原状
        d.delete(0..2);
        assert_eq!(d.text(), GOLD);
        assert_eq!(d.line_count(), before_lines);
        assert_eq!(d.byte_to_utf16(d.len()), before_u16);
    }

    #[test]
    fn 编辑后往返换算仍然成立() {
        let mut d = Document::new(GOLD);
        d.insert(12, "插入中文"); // 字节 12 是"中文标题"之后、" **" 之前的合法边界
        d.delete(0..3); // 删掉首个中文字（3 字节）
        d.insert(d.len(), "\n尾部");
        for b in 0..=d.len() {
            if !d.text().is_char_boundary(b) {
                continue;
            }
            let u = d.byte_to_utf16(b);
            assert_eq!(d.utf16_to_byte(u), b);
        }
    }

    /// P0 回归：切开 `\r\n` 时留下的裸 `\r` 必须就地归一，行首表仍与重建一致。
    #[test]
    fn 替换切开CRLF不留下裸CR() {
        let mut d = Document::new("a\r\nb\r\nc");
        let nl = d.text().find("\r\n").unwrap() + 1;
        d.replace(nl..nl + 1, "");
        assert!(
            !d.text()
                .as_bytes()
                .iter()
                .enumerate()
                .any(|(i, &b)| { b == b'\r' && d.text().as_bytes().get(i + 1) != Some(&b'\n') }),
            "留下裸 CR：{:?}",
            d.text()
        );
        let fresh = Document::new(d.text());
        assert_eq!(d.line_count(), fresh.line_count());
        for i in 1..=d.line_count() {
            assert_eq!(d.line_start_byte(i), fresh.line_start_byte(i));
            assert_eq!(d.line_start_utf16(i), fresh.line_start_utf16(i));
        }
    }

    #[test]
    fn 编辑后行列换算仍然正确() {
        let mut d = Document::new(GOLD);
        d.insert(0, "前缀"); // 6 字节
                             // 插入发生在第 1 行行首 → 第 1 行被改写，行起点仍是 0；
                             // 但该行之后的字节列整体右移 6 字节，comrak 重新解析后列号也会 +6。
        assert_eq!(d.sourcepos_start_to_byte(1, 1), 0);
        assert_eq!(d.sourcepos_start_to_byte(1, 7), 6); // "前缀" 占字节 0..6
        assert_eq!(&d.text()[6..19], "中文标题 ");
        assert_eq!(d.sourcepos_end_to_byte(1, 19), 19); // 原 end.column 13 → +6
                                                        // L2 起点同样右移 6 字节
        assert_eq!(d.line_start_byte(2), 37);
        // UTF-16 侧同步
        assert_eq!(d.line_start_utf16(2), 15 + 2); // "前缀" = 2 unit
    }

    #[test]
    fn 行号定位正确() {
        let d = Document::new(GOLD);
        assert_eq!(d.line_of_byte(0), 1);
        assert_eq!(d.line_of_byte(30), 1); // L1 末尾的 '\n'
        assert_eq!(d.line_of_byte(31), 2);
        assert_eq!(d.line_start_byte(2), 31);
        // L1 = "中文标题 **粗体** 测试" = 14 个字符（全 BMP）→ 14 unit + '\n' = 15
        assert_eq!(d.line_start_utf16(2), 15);
        // L2 = "第二行 `代码` 尾部" = 11 字符 → 15 + 11 + 1('\n') = 27
        assert_eq!(d.line_start_utf16(3), 27);
    }

    #[test]
    fn 删掉整行后行首表仍然自洽() {
        // 原地改行首表（splice）最容易错的就是"行数变少"这条路径：
        // 尾部要整体前移，受影响的行要整行拿掉。
        let mut d = Document::new("第一行\n第二行\n第三行\n");
        // "第二行\n" = 3 个中文字（9 字节）+ 换行 = 10 字节，起于字节 10
        d.delete(10..20);
        assert_eq!(d.text(), "第一行\n第三行\n");
        assert_eq!(d.line_count(), 3);
        assert_eq!(d.line_start_byte(2), 10);
        assert_eq!(d.line_start_utf16(2), 4);
        // 尾部起点正确、往返换算仍然成立
        assert_eq!(d.line_of_byte(10), 2);
        assert_eq!(d.line_of_byte(7), 1);
        for b in 0..=d.len() {
            if d.text().is_char_boundary(b) {
                let u = d.byte_to_utf16(b);
                assert_eq!(d.utf16_to_byte(u), b, "字节 {b} 往返失败");
            }
        }
    }

    #[test]
    fn 空文档不崩() {
        let d = Document::new("");
        assert_eq!(d.len(), 0);
        assert_eq!(d.line_count(), 1);
        assert_eq!(d.byte_to_utf16(0), 0);
        assert_eq!(d.utf16_to_byte(0), 0);
    }

    /// 旧 Mac 裸 `\r` 归一成 `\n` 存进内存；`\r\n` 仍逐字节保留。
    #[test]
    fn 裸CR规范成LF而CRLF保持() {
        assert_eq!(Document::new("a\rb\r\nc\r\r\n").text(), "a\nb\r\nc\n\r\n");
        assert_eq!(Document::new("a\r\rb\r").text(), "a\n\nb\n");
        assert_eq!(Document::new("a\r\nb\r\n").text(), "a\r\nb\r\n");
        // 归一后行首表与 `split('\n')` 口径一致
        let d = Document::new("a\nb\rc\r\n");
        assert_eq!(d.line_count(), d.text().split('\n').count());
        assert_eq!(d.text(), "a\nb\nc\r\n");
    }

    #[test]
    fn 连续组字后跨行和结构修改坐标始终正确() {
        let mut d = Document::new("甲😀乙\r\n中间行\n尾巴\n");
        for (line, text) in [
            (1, "中文"),
            (1, "😀"),
            (1, "abc"),
            (2, "雨"),
            (3, "☀️"),
            (1, "\r\n新段"),
            (1, "长文"),
        ] {
            let at = d.line_start_byte(line);
            d.insert(at, text);
            let fresh = Document::new(d.text());
            for i in 1..=fresh.line_count() {
                assert_eq!(d.line_start_byte(i), fresh.line_start_byte(i));
                assert_eq!(d.line_start_utf16(i), fresh.line_start_utf16(i));
            }
            for i in 0..=d.len() + 1 {
                assert_eq!(d.byte_to_utf16(i), fresh.byte_to_utf16(i));
                assert_eq!(d.utf16_to_byte(i), fresh.utf16_to_byte(i));
            }
            d.delete(at..at + text.len());
            same_lines(&d, "甲😀乙\r\n中间行\n尾巴\n");
        }
        d.delete(0.."甲😀".len());
        assert_eq!(d.line_of_byte("乙\r\n".len()), 2);
        assert_eq!(d.line_of_utf16(3), 2);
        d.insert(0, "好");
        assert_eq!(d.line_start_utf16(2), 4);
        d.insert("好乙\r".len(), "拆");
        same_lines(&d, "好乙\n拆\n中间行\n尾巴\n");
    }

    #[test]
    fn 长行包含全部四字节范围() {
        let text = "中文\u{10000}\u{40000}\u{80000}\u{c0000}\u{10ffff}😀\n".repeat(20);
        assert_eq!(utf16_len(&text), text.encode_utf16().count());
        let line = "编辑😀abc".repeat(100);
        let d = Document::new(&(line.clone() + "\r\n末段"));
        assert_eq!(d.line_start_utf16(2), line.encode_utf16().count() + 2);
    }

    fn same_lines(got: &Document, text: &str) {
        let fresh = Document::new(text);
        assert_eq!(got.text(), text);
        let mut got = got.clone();
        got.commit_shift();
        assert_eq!(got.line_starts, fresh.line_starts, "{text:?}");
        assert_eq!(got.line_utf16_starts, fresh.line_utf16_starts, "{text:?}");
    }

    #[test]
    fn 删换行与清空后行首表跟全量重建一致() {
        let mut d = Document::new("A\nB");
        d.delete(1..2);
        same_lines(&d, "AB");

        let mut d = Document::new("A");
        d.delete(0..1);
        same_lines(&d, "");
        assert_eq!(d.line_starts, vec![0]);
        d.insert(0, "B");
        same_lines(&d, "B");

        let mut d = Document::new("A");
        d.delete(0..1);
        // 撤销在编辑器里是把删掉的字节插回去；这里直接插回，行首表不能是空的。
        d.insert(0, "A");
        same_lines(&d, "A");

        // 文末换行要留下下一行的起点。没有尾部时不能把它当成重复边界丢掉。
        let mut d = Document::new("");
        d.insert(0, "\n");
        same_lines(&d, "\n");
        let mut d = Document::new("ab");
        d.insert(2, "\n");
        same_lines(&d, "ab\n");
        let mut d = Document::new("ab\nc");
        d.insert(2, "\n");
        same_lines(&d, "ab\n\nc");
    }
}
