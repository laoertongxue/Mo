//! 块索引：comrak 整篇解析一次 → 顶层块的类型、行区间、字节区间。
//!
//! 这是块级虚拟化的地基。虚拟化要能"跳到任意位置"，必须先知道整篇的块划分；
//! 但渲染时只重解析视口内的块（实测：整篇 665 KB 解析 6 ms，单块 1.3 µs）。
//!
//! 字节区间用**字节**而不是行来切（`Model B`：源码原样写回，不做行尾转换），
//! 所以 CRLF 文件切出来的片段仍是原始字节，不会把 \r\n 变成 \n。
//!
//! 实测依据（`md-bench`，665 KB / 3344 块）：93.1% 的块单独解析与整篇解析
//! 结构完全一致，唯一例外是脚注（文档级结构）→ 这里直接关掉 footnotes。

use comrak::nodes::{AstNode, NodeValue};
use comrak::{parse_document, Arena};
use serde::Serialize;

use super::model::Document;
use super::TextIndex;

/// 块类型编码。**必须与前端 `web/src/virtual.ts` 的 `KIND` 表逐项一致。**
pub mod kind {
    pub const PARAGRAPH: u8 = 0;
    pub const H1: u8 = 1;
    pub const H2: u8 = 2;
    pub const H3: u8 = 3;
    pub const H4: u8 = 4;
    pub const CODE: u8 = 5;
    pub const HTML: u8 = 6;
    pub const LIST: u8 = 7;
    pub const QUOTE: u8 = 8;
    pub const RULE: u8 = 9;
    pub const TABLE: u8 = 10;
    pub const OTHER: u8 = 11;
    /// 引用式链接定义行（`[label]: url`）。
    pub const REFDEF: u8 = 12;
    /// 警告框 / callout（`> [!NOTE]`）。
    pub const ALERT: u8 = 13;
}

/// 顶层块类型。M1.1 的高度估算器按类型给初始高度。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockKind {
    Paragraph,
    /// H1–H6，括号里是级别。
    Heading(u8),
    CodeBlock,
    HtmlBlock,
    List,
    Quote,
    ThematicBreak,
    Table,
    FrontMatter,
    /// 引用式链接定义行：comrak 会把它消费掉 → 手动补成独立的块，
    /// 这样它在渲染视图里看得见、也改得了（见 `doc/defs.rs` 的 `scan_def_lines`）。
    RefDef,
    /// 警告框（callout）：comrak 的 `alerts` 扩展把 `> [!NOTE]` 解析成
    /// **顶层**节点（不是 BlockQuote）→ 必须单独认，否则会落到 `Other`。
    Alert,
    Other,
}

/// 一个顶层块在源文档中的位置。
#[derive(Debug, Clone, Copy)]
pub struct Block {
    pub kind: BlockKind,
    /// 1-based 行号，含。
    pub start_line: usize,
    /// 1-based 行号，含。
    pub end_line: usize,
    /// 块内容在文档中的字节区间 `[start_byte, end_byte)`，end 为 exclusive。
    pub start_byte: usize,
    pub end_byte: usize,
}

impl Block {
    /// 普通段界消耗两个换行。每多一对换行保留一行可输入空段。
    /// 从后往前记到本块的 UTF-16 距离，避免混合 CRLF 时按行数猜偏移。
    pub(crate) fn blank_offsets(&self, doc: &Document) -> Vec<u32> {
        let mut offsets = Vec::new();
        let mut end = doc.line_start_byte(self.start_line);
        for n in 1..self.start_line {
            let start = doc.line_start_byte(self.start_line - n);
            if !matches!(doc.slice(start, end), "\n" | "\r\n") {
                break;
            }
            // 两侧都要有完整段界。普通三换行不能给出会吞并前段的落点。
            if n >= 3 && n % 2 == 1 {
                offsets.push((self.start_byte - end) as u32);
                if offsets.len() == 1024 {
                    break;
                }
            }
            if start == 0 && n % 2 == 0 {
                offsets.push(self.start_byte as u32);
            }
            end = start;
        }
        offsets
    }

    /// CommonMark 的段落范围停在行尾。编辑已有硬换行时，最后一个换行符
    /// 也是段内输入位置，不能被当作下一段的分隔符丢弃。保留实际 LF / CRLF。
    pub(crate) fn editing_source<'a>(&self, doc: &'a Document) -> &'a str {
        let src = self.source(doc);
        if self.kind != BlockKind::Paragraph
            || !src.ends_with('\\')
            || src.bytes().rev().take_while(|b| *b == b'\\').count() % 2 == 0
            || self.end_line >= doc.line_count()
        {
            return src;
        }
        let next = doc.line_start_byte(self.end_line + 1);
        if matches!(doc.slice(self.end_byte, next), "\n" | "\r\n") {
            doc.slice(self.start_byte, next)
        } else {
            src
        }
    }

    /// 块在原文中的字节切片（保持原始换行符）。
    pub fn source<'a>(&self, doc: &'a Document) -> &'a str {
        // 防御性 clamp：sourcepos 来自 comrak，行/列口径与行模型一旦有偏差就不再崩溃。
        doc.slice(self.start_byte, self.end_byte)
    }
}

/// List / Quote / Alert 的结构化内容块（按渲染顺序）：
/// - `kind == 0`：段落，`chars` 为可见字符数；
/// - `kind == 1`：代码块，`lines` 为内容行数（不含围栏）；
/// - `kind == 2`：列表，`items` 为顶层项、`loose` 为该层列表是否松散。
#[derive(Serialize, Clone, Debug, Default)]
pub struct FlowBlockMeta {
    pub kind: u8,
    #[serde(default)]
    pub chars: u32,
    #[serde(default)]
    pub lines: u32,
    #[serde(default)]
    pub loose: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<ListItemMeta>,
}

/// 列表的一个渲染项（含嵌套项）；`task` 为 true 时 CSS 给勾选框留 23px 左内边距。
#[derive(Serialize, Clone, Debug, Default)]
pub struct ListItemMeta {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocks: Vec<FlowBlockMeta>,
    #[serde(default)]
    pub task: bool,
}

/// 一个块的元数据：前端估算高度所需的一切（不含 HTML）。
#[derive(Serialize, Clone, Debug)]
pub struct BlockMeta {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub blank_offsets: Vec<u32>,
    /// 见 `kind` 模块。
    pub kind: u8,
    /// 源码行数。
    pub lines: u32,
    /// 源文字符数（原始语义：字数统计 / 兼容旧前端）。
    pub chars: u32,
    /// 估算专用：可见文本字符数（去掉 Markdown 标记 / 链接 URL / 图片 /
    /// HTML 标签 / 引用与列表前缀 / checkbox；实体与转义按 1 字符）。
    /// Table 取各单元格可见字符最大值；Code 取内容字符数；Alert 不含 `[!TYPE]`。
    pub est_chars: u32,
    /// 顶层 List 块里的列表项数量（含任务项；非 List 为 0）。
    pub list_items: u32,
    /// 顶层 List 块里的最大嵌套深度（非 List 为 0）。
    pub list_depth: u32,
    /// Table 块列数（按分隔行数；非 Table 为 0）。
    pub table_cols: u32,
    /// Table 块里最大单元格的可见字符数（非 Table 为 0）。
    pub max_cell_chars: u32,
    /// 块起点的**全局** UTF-16 偏移。前端把块内偏移换算成全局偏移靠它。
    pub u16_start: u32,
    /// 块起始行号（1-based）。上下文栏显示“第 N 行”用。
    pub start_line: u32,
    /// front matter 块（kind 仍为 CODE）。
    #[serde(default)]
    pub front_matter: bool,
    /// 顶层 List 是否松散（项间空行 / 多段项）。
    #[serde(default)]
    pub list_loose: bool,
    /// 每个顶层列表项的可见字符数（含嵌套项文字；围栏/缩进代码文字另见 `list_code_lines`）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub list_item_chars: Vec<u32>,
    /// 列表内围栏 / 缩进代码的内容行数（不含围栏行）。
    #[serde(default)]
    pub list_code_lines: u32,
    /// 渲染行数（含表头行；Markdown 表不含分隔行与 mo-cols 注释；HTML 表为顶层 `<tr>` 数）。
    #[serde(default)]
    pub table_rows: u32,
    /// 表格字数按所有可见单元格累计，不能用布局估算里的最长单元格。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table_chars: Option<u32>,
    /// 每渲染行「单格最大可见字符数」（长度 == table_rows）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub table_row_chars: Vec<u32>,
    /// 每渲染行「单格最大 `<br>` 换行数」（长度 == table_rows）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub table_row_breaks: Vec<u32>,
    /// 每个视觉列在所有行中的最大可见字符数（长度 == table_cols）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub table_col_chars: Vec<u32>,
    /// HtmlBlock 的源码是否为 `<table>…</table>`。
    #[serde(default)]
    pub html_table: bool,
    /// Quote / Alert 每个直接段落的可见字符数（Alert 不含标题；无正文段为空）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub para_chars: Vec<u32>,
    /// 块源码在代码之外是否含图片（Markdown `![…](…)` 或 `<img>`）。
    #[serde(default)]
    pub has_media: bool,
    /// 估算专用：HTML 根元素显式 `height` / `min-height`（px；无则 0）。
    #[serde(default)]
    pub fixed_height: f32,
    /// 估算专用：块内图片展示宽度之和（px；已按 max-width 夹到默认版心；无图 0）。
    #[serde(default)]
    pub media_width: f32,
    /// 估算专用：块内最高图片的展示高度（px；无图 0）。
    #[serde(default)]
    pub media_height: f32,
    /// 块内图片数量（Markdown 图片 / raw `<img>`，跳过代码/注释/script/style）。
    #[serde(default)]
    pub media_count: u32,
    /// 重元素类型：0=无，1=KaTeX 行间公式（块级），2=mermaid 图表，3=段落内的行间公式。
    #[serde(default)]
    pub heavy_kind: u8,
    /// 重元素渲染后的估算内容高度（px；不含块 margin；无重元素为 0）。
    #[serde(default)]
    pub heavy_content_h: f32,
    /// 表格实际列宽（px；长度 == table_cols，0 = auto/未拖过；来自 mo-cols 或 colgroup）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub table_col_widths: Vec<f32>,
    /// List 块的结构化项目树（逐项/逐段/逐代码块/嵌套列表；空 = 旧后端回退公式）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub list_tree: Vec<ListItemMeta>,
    /// Quote / Alert 直接子块序列（段落/代码块/嵌套列表；空 = 回退 para_chars/旧公式）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub quote_blocks: Vec<FlowBlockMeta>,
    /// 块内行内代码跨度数量（`code`；用于估算行内代码上下 padding/border 撑高的行盒，段落 +2.3px）。
    #[serde(default)]
    pub code_span_count: u32,
}

/// 整篇文档的块索引。
#[derive(Debug, Clone, Default)]
pub struct BlockIndex {
    pub blocks: Vec<Block>,
}

impl BlockIndex {
    /// 整篇解析一次，取顶层节点的 sourcepos 与类型。
    pub fn build(doc: &Document) -> Self {
        Self {
            blocks: parse_slice(doc.text()),
        }
    }

    /// 定义与块索引共用一份解析结果。必须先取定义，再补引用块、合并 HTML 容器。
    pub(super) fn with_defs(doc: &Document) -> (Self, super::defs::DocDefs) {
        let text = doc.text();
        if let Some(blocks) = prose_blocks(text).or_else(|| independent_blocks(text)) {
            return (Self { blocks }, super::defs::DocDefs::default());
        }
        let info = ast_info(text);
        let defs = super::defs::DocDefs::from_ast(text, &info);
        (
            Self {
                blocks: finish_blocks(text, info).0,
            },
            defs,
        )
    }

    /// 块数量。
    pub fn len(&self) -> usize {
        self.blocks.len()
    }

    pub fn is_empty(&self) -> bool {
        self.blocks.is_empty()
    }
}

/// 解析一段文本，返回**相对该切片**的顶层块。
///
/// 编辑后只重解析受影响的几个块（窗口重索引）用这个；
/// `BlockIndex::build` 是它的特例（切片 = 整篇，相对偏移 = 全局偏移）。
///
/// 坐标口径：字节相对切片起点，行号相对切片第一行（1-based）。
pub fn parse_slice(text: &str) -> Vec<Block> {
    parse_slice_with_state(text).0
}

/// comrak AST 里的一处脚注定义（位置 + 规范化后的标签原文大小写）。
#[derive(Clone, Debug)]
pub(crate) struct AstFootnote {
    pub label: String,
    pub start: usize,
    pub end: usize,
}

/// 一次整篇解析的产物：顶层块 + 脚注定义位置 + 脚注引用顺序。
pub(crate) struct AstInfo {
    /// **只有 comrak 自己的顶层节点**（还没补 RefDef 块）。
    pub blocks: Vec<Block>,
    /// 切片里有没有没闭合的围栏代码块。
    pub unclosed_fence: bool,
    /// 文档里的脚注定义（按源码顺序；含容器里的定义；FM/HTML/代码里的不算）。
    pub footnotes: Vec<AstFootnote>,
    /// 脚注引用顺序：comrak 分配的全局编号 → 标签（按 ix 升序，去重）。
    pub footnote_order: Vec<String>,
}

/// 用 comrak 读一遍 AST：顶层块、脚注定义、脚注引用编号顺序。
///
/// 这是 `DocDefs`（脚注定义 / 引用顺序）与块索引的**共同真相**：
/// 行内代码 / 围栏 / 转义 / front matter 里的 `[^x]` 不会被 comrak 当成引用，
/// FM 里的 `[^f]:` 也不会变成定义（CORE-09）。
pub(crate) fn ast_info(text: &str) -> AstInfo {
    let arena = Arena::new();
    // 脚注定义：**留在原地**（comrak 默认会把它挪到文末、并丢掉没人引用的）。
    //
    // 我们要的是它的 sourcepos —— 脚注块的范围（首行 + 续行 + 缩进块）
    // **只有 comrak 知道**。自己按"到下一个空行为止"去猜 → 会把后面的
    // 标题 / 列表也吞进脚注块 → **块区间重叠** → `blocks_around` 挑错块
    // → 窗口重索引把索引写坏 → 编辑崩（CI 上真炸过）。
    //
    // 只影响**块索引**：脚注节点的 sourcepos 跟它在不在文末无关 ✓，
    // 渲染仍然用 `options()` → 两边的 sourcepos 语义一致 ✓。
    let mut opts = super::options();
    opts.parse.leave_footnote_definitions = true;
    let root = parse_document(&arena, text, &opts);
    let idx = TextIndex::new(text);
    let mut blocks: Vec<Block> = Vec::new();
    // 有没有**没闭合的围栏**代码块（它一定延伸到切片末尾之外）。
    let mut unclosed_fence = false;
    for c in root.children() {
        let ast = c.data.borrow();
        if let NodeValue::CodeBlock(ncb) = &ast.value {
            if ncb.fenced && !ncb.closed {
                unclosed_fence = true;
            }
        }
        let sp = ast.sourcepos;
        // 换不出来（理论上不会发生）就退化成"整段都是这一块"。
        let (mut s, e) = sp_bytes(
            &idx,
            sp.start.line,
            sp.start.column,
            sp.end.line,
            sp.end.column,
        )
        .unwrap_or((0, text.len()));
        let kind = kind_of(&ast.value);
        // 缩进代码块的 sourcepos 起点在**缩进之后** → 块源码丢了那几格缩进 →
        // 单独解析这一块就不是代码块了（渲染成段落），窗口重解析时也会跟整篇
        // 对不上（块结构必须是文本的函数）→ 起点拉回行首。
        if matches!(kind, BlockKind::CodeBlock) {
            s = idx.line_byte(sp.start.line).unwrap_or(s);
        }
        blocks.push(Block {
            kind,
            start_line: sp.start.line,
            end_line: sp.end.line,
            start_byte: s,
            end_byte: e,
        });
    }
    blocks.sort_by_key(|b| b.start_byte);

    // 脚注定义 + 脚注引用（引用带 comrak 分配的文档级 ix）。
    let mut footnotes: Vec<AstFootnote> = Vec::new();
    let mut refs: Vec<(u32, String)> = Vec::new();
    if text.contains("[^") {
        collect_ast_footnotes(root, &idx, &mut footnotes, &mut refs);
    }
    refs.sort_by_key(|(ix, _)| *ix);
    let mut footnote_order: Vec<String> = Vec::new();
    for (_, name) in refs {
        if !footnote_order
            .iter()
            .any(|n| n.to_lowercase() == name.to_lowercase())
        {
            footnote_order.push(name);
        }
    }

    AstInfo {
        blocks,
        unclosed_fence,
        footnotes,
        footnote_order,
    }
}

fn collect_ast_footnotes<'a>(
    node: &'a comrak::nodes::AstNode<'a>,
    idx: &TextIndex,
    footnotes: &mut Vec<AstFootnote>,
    refs: &mut Vec<(u32, String)>,
) {
    for c in node.children() {
        {
            let ast = c.data.borrow();
            match &ast.value {
                NodeValue::FootnoteDefinition(nfd) => {
                    let sp = ast.sourcepos;
                    if let Some((s, e)) = sp_bytes(
                        idx,
                        sp.start.line,
                        sp.start.column,
                        sp.end.line,
                        sp.end.column,
                    ) {
                        footnotes.push(AstFootnote {
                            label: nfd.name.clone(),
                            start: s,
                            end: e,
                        });
                    }
                }
                NodeValue::FootnoteReference(nfr) if nfr.ix > 0 => {
                    refs.push((nfr.ix, nfr.name.clone()));
                }
                _ => {}
            }
        }
        collect_ast_footnotes(c, idx, footnotes, refs);
    }
}

/// 同 `parse_slice`，但多给一个信息：**切片里有没有没闭合的围栏代码块**。
///
/// 为什么非要问 comrak：围栏**没闭合**的代码块会一直吃到切片末尾，而 comrak
/// 给它的 sourcepos 终点停在**最后一个非空内容行**上 —— 跟"围栏正好闭合在
/// 那一行"在行号上完全一样 → 光看行号分不出"这个块是不是被切片切断了"。
/// comrak 自己知道（`NodeCodeBlock.closed`），别猜。
pub fn parse_slice_with_state(text: &str) -> (Vec<Block>, bool) {
    if let Some(blocks) = prose_blocks(text) {
        return (blocks, false);
    }
    finish_blocks(text, ast_info(text))
}

/// 大型技术稿常由空行分开的段落、管道表、公式和封闭围栏组成。
/// 仅接受独立解析后精确覆盖整个区间的单块。不能证明独立时退回全文解析。
fn independent_blocks(text: &str) -> Option<Vec<Block>> {
    if text.len() < 64 * 1024
        || text.contains(['\r', '\0'])
        || text.contains("]:")
        || text.contains("[^")
        || text.starts_with('\u{feff}')
    {
        return None;
    }
    let mut layouts = std::collections::HashMap::<&str, Block>::new();
    let mut blocks = Vec::new();
    let mut line = 1;
    let mut byte = 0;
    for part in text.split_inclusive("\n\n") {
        let src = part.trim_end_matches('\n');
        if src.is_empty() {
            byte += part.len();
            line += part.len();
            continue;
        }
        let mut b = if let Some(b) = layouts.get(src) {
            *b
        } else if !src.contains('\n')
            && (src.as_bytes()[0].is_ascii_alphabetic()
                || !src.as_bytes()[0].is_ascii()
                || src.starts_with('!')
                || src.starts_with('#'))
        {
            // 独立的单行正文和 ATX 标题没有跨块依赖，沿用正文解析规则。
            prose_blocks(src)?.pop()?
        } else {
            // 不按空行拆列表、HTML、缩进代码、引用和未闭合的原样块。
            let first = src.as_bytes()[0];
            let fence = src.starts_with("```") || src.starts_with("~~~");
            let formula = src.starts_with("$$\n") && src.ends_with("\n$$");
            if src.contains('\n') && !matches!(first, b'|') && !fence && !formula {
                return None;
            }
            if !(first.is_ascii_alphabetic()
                || !first.is_ascii()
                || matches!(first, b'#' | b'!' | b'|')
                || fence
                || formula)
            {
                return None;
            }
            let info = ast_info(src);
            let [b] = info.blocks.as_slice() else {
                return None;
            };
            if info.unclosed_fence
                || b.start_byte != 0
                || b.end_byte != src.len()
                || !matches!(
                    b.kind,
                    BlockKind::Paragraph
                        | BlockKind::Heading(_)
                        | BlockKind::Table
                        | BlockKind::CodeBlock
                ) && !(formula && b.kind == BlockKind::Other)
            {
                return None;
            }
            if src.len() <= 8192 {
                if layouts.len() >= 256 {
                    layouts.clear();
                }
                layouts.insert(src, *b);
            }
            *b
        };
        b.start_line += line - 1;
        b.end_line += line - 1;
        b.start_byte += byte;
        b.end_byte += byte;
        blocks.push(b);
        line += memchr::memchr_iter(b'\n', part.as_bytes()).count();
        byte += part.len();
    }
    Some(blocks)
}

// 仅处理无块级歧义的正文。行内语法仍按原文交给渲染器；任何可能引入
// 容器、定义、表格分隔行、Setext、缩进、围栏等的行首均退回完整解析。
pub(crate) fn prose_blocks(text: &str) -> Option<Vec<Block>> {
    if text.starts_with('\u{feff}') || text.contains('\0') {
        return None;
    }
    let mut blocks: Vec<Block> = Vec::new();
    let mut offset = 0;
    for (i, raw) in text.split_inclusive('\n').enumerate() {
        let start = offset;
        offset += raw.len();
        let line = raw
            .strip_suffix("\r\n")
            .or_else(|| raw.strip_suffix('\n'))
            .unwrap_or(raw);
        if line.contains('\r') {
            return None;
        }
        if line.is_empty() {
            continue;
        }
        let first = line.as_bytes()[0];
        if first == b'#' {
            let level = line.bytes().take_while(|&ch| ch == b'#').count();
            if level > 6 || line.as_bytes().get(level) != Some(&b' ') {
                return None;
            }
            blocks.push(Block {
                kind: BlockKind::Heading(level as u8),
                start_byte: start,
                end_byte: start + line.len(),
                start_line: i + 1,
                end_line: i + 1,
            });
            continue;
        }
        if !(first.is_ascii_alphabetic() || !first.is_ascii() || first == b'!') {
            return None;
        }
        let end = start + line.len();
        if let Some(prev) = blocks
            .last_mut()
            .filter(|b| b.kind == BlockKind::Paragraph && b.end_line == i)
        {
            prev.end_byte = end;
            prev.end_line = i + 1;
        } else {
            blocks.push(Block {
                kind: BlockKind::Paragraph,
                start_byte: start,
                end_byte: end,
                start_line: i + 1,
                end_line: i + 1,
            });
        }
    }
    Some(blocks)
}

fn finish_blocks(text: &str, info: AstInfo) -> (Vec<Block>, bool) {
    let mut blocks = info.blocks;
    // **引用式链接定义自己补成块**：comrak 把它**消费掉**（不产生节点）→
    // 光靠 AST 它不属于任何块 → 渲染视图里看不见、也改不了。
    //
    // 但**只认顶层块之外**的定义行：缩进在列表项 / 引用块里的定义行是**容器内容**，
    // 不是块起始（CommonMark）→ 单独成块会跟容器块**重叠**
    // → `blocks_around` 挑错块 → 窗口重索引把索引写坏（CI 上真炸过）。
    //
    // 脚注定义上面已经有块了（comrak 给的，范围更准）→ 这里不再补。
    //
    // ⚠️ 二分只能在**有序**的数组上做；`blocks` 来自 comrak、已按起点排序。
    // 候选定义的整个区间 `[start, end)` 都不能跟任何块重叠（多行定义的续行
    // 可能被别的块盖住，只查起点会造出重叠块）。
    let mut defs: Vec<Block> = Vec::new();
    let mut line = 1;
    let mut cursor = 0;
    let mut line_at = |at: usize| {
        if at < cursor {
            return idx_line_of_byte(text, at);
        }
        line += text[cursor..at].matches('\n').count();
        cursor = at;
        line
    };
    for d in super::defs::scan_def_lines(text) {
        if d.is_footnote || d.start >= d.end {
            continue;
        }
        if overlaps_sorted(&blocks, d.start, d.end) {
            continue;
        }
        defs.push(Block {
            kind: BlockKind::RefDef,
            start_line: line_at(d.start),
            end_line: line_at(d.end),
            start_byte: d.start,
            end_byte: d.end,
        });
    }
    blocks.extend(defs);
    // **按源码位置排序**：块序号必须跟源码一致——`u16_start` 单调递增是
    // 编辑偏移正确的前提（M2 实测踩过：偏移过期 → 编辑落到别的块里）。
    blocks.sort_by_key(|b| b.start_byte);
    merge_table_width_comments(&mut blocks, text);
    merge_html_containers(&mut blocks, text);
    (blocks, info.unclosed_fence)
}

/// 纯表格列宽注释：`<!-- mo-cols: 180,0 -->`（只允许空白/数字/逗号）。
fn is_mo_cols_comment(src: &str) -> bool {
    let s = src.trim();
    let Some(rest) = s.strip_prefix("<!--") else {
        return false;
    };
    let Some(inner) = rest.strip_suffix("-->") else {
        return false;
    };
    let Some(vals) = inner.trim().strip_prefix("mo-cols:") else {
        return false;
    };
    vals.chars()
        .all(|c| c.is_ascii_digit() || c == ',' || c.is_whitespace())
}

/// 把**紧跟表格的纯 `mo-cols` 列宽注释**并进前一个 Table 块（UX-02）。
///
/// 前端 `tableSetColWidth` 把 `<!-- mo-cols: 180,0 -->` 追加在表格源码末尾；
/// comrak 把它解析成独立 HtmlBlock → 幽灵块 + 高度，表格块源码又不含注释 →
/// `tableColWidths` 读不到。这里把紧邻的纯列宽注释并回 Table 块：
/// 块数不增、源码含注释、渲染仍是 table + 注释；其它 HTML 注释块不受影响。
fn merge_table_width_comments(blocks: &mut Vec<Block>, text: &str) {
    let mut i = 0usize;
    while i + 1 < blocks.len() {
        let table = blocks[i];
        let next = blocks[i + 1];
        if table.kind == BlockKind::Table
            && next.kind == BlockKind::HtmlBlock
            && is_mo_cols_comment(&text[next.start_byte..next.end_byte])
        {
            let gap = &text[table.end_byte..next.start_byte];
            // 中间只允许换行 / 空白（表格行与注释之间最多隔一个空行）
            if gap.trim().is_empty() && gap.matches('\n').count() <= 2 {
                blocks[i].end_byte = next.end_byte;
                blocks[i].end_line = next.end_line;
                blocks.remove(i + 1);
                continue;
            }
        }
        i += 1;
    }
}

/// `blocks` 已按起点排序；`[start, end)` 有没有跟其中任何块重叠。
pub(crate) fn overlaps_sorted(blocks: &[Block], start: usize, end: usize) -> bool {
    let i = blocks.partition_point(|b| b.start_byte <= start);
    if i > 0 && blocks[i - 1].end_byte > start {
        return true;
    }
    blocks.get(i).is_some_and(|b| b.start_byte < end)
}

/// 字节偏移 → 1-based 行号（小块/定义用，轻量）。
/// 偏移偶尔来自规范化扫描的估算（CRLF/转义）；落到字符中间时向下取整到字符边界，
/// 不能让切片 panic（R-01 真机：`[a]:\r\n中`）。
fn idx_line_of_byte(text: &str, byte: usize) -> usize {
    let mut at = byte.min(text.len());
    while at > 0 && !text.is_char_boundary(at) {
        at -= 1;
    }
    1 + text[..at].matches('\n').count()
}

/// comrak 的 sourcepos → 切片内的字节区间（start 含，end 不含）。
///
/// 口径来自实测（架构文档 4.1 节）：
/// - `start.column` 是首字节的 1-based 位置 → `byte = 行首 + (column - 1)`
/// - `end.column` 指向**末字节**的 1-based 位置 → `byte = 行首 + column`（exclusive）
fn sp_bytes(idx: &TextIndex, sl: usize, sc: usize, el: usize, ec: usize) -> Option<(usize, usize)> {
    if sl == 0 || el == 0 || sc == 0 || ec == 0 {
        return None;
    }
    let max = idx.len();
    let start = (idx.line_byte(sl)? + (sc - 1)).min(max);
    let end = (idx.line_byte(el)? + ec).min(max).max(start);
    Some((start, end))
}

/// comrak 的 NodeValue → BlockKind。
fn kind_of(v: &NodeValue) -> BlockKind {
    match v {
        NodeValue::Paragraph => BlockKind::Paragraph,
        NodeValue::Heading(h) => BlockKind::Heading(h.level),
        NodeValue::CodeBlock(_) => BlockKind::CodeBlock,
        NodeValue::HtmlBlock(_) => BlockKind::HtmlBlock,
        NodeValue::List(_) => BlockKind::List,
        NodeValue::BlockQuote => BlockKind::Quote,
        NodeValue::ThematicBreak(_) => BlockKind::ThematicBreak,
        NodeValue::Table(_) => BlockKind::Table,
        NodeValue::FrontMatter(_) => BlockKind::FrontMatter,
        NodeValue::Alert(_) => BlockKind::Alert,
        _ => BlockKind::Other,
    }
}

/// BlockKind → 前端的数字编码。
pub fn kind_code(k: BlockKind) -> u8 {
    match k {
        BlockKind::Paragraph => kind::PARAGRAPH,
        BlockKind::Heading(1) => kind::H1,
        BlockKind::Heading(2) => kind::H2,
        BlockKind::Heading(3) => kind::H3,
        // H4/H5/H6 视觉上一样，按 H4 估高
        BlockKind::Heading(_) => kind::H4,
        // front matter 视觉上就是一段等宽代码，按代码块估高
        BlockKind::FrontMatter => kind::CODE,
        BlockKind::CodeBlock => kind::CODE,
        BlockKind::HtmlBlock => kind::HTML,
        BlockKind::List => kind::LIST,
        BlockKind::Quote => kind::QUOTE,
        BlockKind::ThematicBreak => kind::RULE,
        BlockKind::Table => kind::TABLE,
        BlockKind::RefDef => kind::REFDEF,
        BlockKind::Alert => kind::ALERT,
        BlockKind::Other => kind::OTHER,
    }
}

/// 块的元数据（前端算高度用）。
pub fn meta_of(doc: &Document, b: &Block) -> BlockMeta {
    let src = b.source(doc);
    let table = match b.kind {
        BlockKind::Table => Some(markdown_table_info(src)),
        BlockKind::HtmlBlock => html_table_info(src),
        _ => None,
    };
    let list = if b.kind == BlockKind::List {
        Some(list_info(src))
    } else {
        None
    };
    // 代码块的两个围栏行（``` / ~~~）**不渲染成代码行**，
    // 算高度时必须扣掉，否则每个代码块都高估 2 行（实测约 44 px）。
    let lines = match b.kind {
        BlockKind::CodeBlock => {
            let n = (b.end_line - b.start_line + 1) as u32;
            match fence_state(src) {
                // 闭合围栏：扣开/闭两行；未闭合围栏只有开围栏一行要扣。
                Some(true) => n.saturating_sub(2),
                Some(false) => n.saturating_sub(1),
                None => n,
            }
        }
        // 列宽注释并进 Table 后扩了 end_line，但注释不是表格行；估算器按 lines-2 算数据行，
        // 不扣掉会让每张拖过列宽的表 +1 行（EST-01：实际 141px / 估 180.7px）。
        // 多行注释 / 表与注释间空行同样不算表格行（R-14.3）。
        BlockKind::Table => table.as_ref().map_or(0, |t| t.lines),
        _ => (b.end_line - b.start_line + 1) as u32,
    };
    // callout 的第一行是 `[!type]` 标记行（渲染成标题，不算正文行）→ 减掉。
    let lines = match b.kind {
        BlockKind::Alert => (b.end_line.saturating_sub(b.start_line)) as u32,
        _ => lines,
    };
    let chars = src.chars().count() as u32;
    let est_chars = match (&table, b.kind) {
        (Some(t), BlockKind::Table | BlockKind::HtmlBlock) => t.max_cell,
        (None, BlockKind::Paragraph) if src == "\u{200b}" => 0,
        (None, BlockKind::Paragraph) => paragraph_visible(src, chars),
        _ => estimate_visible_chars(src, b.kind),
    };
    let no_media_scan = matches!(
        b.kind,
        BlockKind::CodeBlock | BlockKind::FrontMatter | BlockKind::RefDef
    );
    let no_media_scan = no_media_scan || (!src.contains('!') && !src.contains('<'));
    let media = if no_media_scan {
        MediaInfo::default()
    } else {
        media_info(src)
    };
    let heavy = heavy_info(src, b.kind);
    let quote_blocks = if matches!(b.kind, BlockKind::Quote | BlockKind::Alert) {
        quote_flow_blocks(src)
    } else {
        Vec::new()
    };
    let fixed_height = if b.kind == BlockKind::HtmlBlock {
        html_fixed_height(src)
    } else {
        0.0
    };
    let mut meta = BlockMeta {
        blank_offsets: b.blank_offsets(doc),
        kind: kind_code(b.kind),
        lines,
        chars,
        est_chars,
        list_items: 0,
        list_depth: 0,
        table_cols: 0,
        max_cell_chars: 0,
        u16_start: doc.byte_to_utf16(b.start_byte) as u32,
        start_line: b.start_line as u32,
        front_matter: b.kind == BlockKind::FrontMatter,
        list_loose: false,
        list_item_chars: Vec::new(),
        list_code_lines: 0,
        table_rows: 0,
        table_chars: None,
        table_row_chars: Vec::new(),
        table_row_breaks: Vec::new(),
        table_col_chars: Vec::new(),
        html_table: false,
        para_chars: Vec::new(),
        has_media: false,
        fixed_height,
        media_width: media.width,
        media_height: media.height,
        media_count: media.count,
        heavy_kind: heavy.kind,
        heavy_content_h: heavy.content_h,
        table_col_widths: Vec::new(),
        list_tree: Vec::new(),
        quote_blocks,
        code_span_count: 0,
    };
    if let Some(l) = list {
        meta.list_items = l.items;
        meta.list_depth = l.depth;
        meta.list_loose = l.loose;
        meta.list_item_chars = l.item_chars;
        meta.list_code_lines = l.code_lines;
        meta.list_tree = l.tree;
    }
    if let Some(t) = table {
        meta.table_cols = t.cols;
        meta.max_cell_chars = t.max_cell;
        meta.table_rows = t.rows;
        meta.table_chars = Some(t.total_chars);
        meta.table_row_chars = t.row_chars;
        meta.table_row_breaks = t.row_breaks;
        meta.table_col_chars = t.col_chars;
        meta.table_col_widths = t.col_widths;
        if b.kind == BlockKind::HtmlBlock {
            meta.html_table = true;
        }
    }
    if matches!(b.kind, BlockKind::Quote | BlockKind::Alert) {
        meta.para_chars = quote_para_chars(src);
    }
    if !no_media_scan {
        meta.has_media = has_media(src) || media.count > 0;
    }
    if matches!(b.kind, BlockKind::Paragraph | BlockKind::Other) && src.contains('`') {
        meta.code_span_count = count_inline_code_spans(src);
    }
    meta
}

/// 估算专用：一块源码的**可见文本字符数**（用于折行估算，不是字数统计真值）。
///
/// 口径：
/// - 段落 / 标题 / 引用 / 列表：去掉 Markdown 标记（强调、反引号、链接语法、
///   引用 `>`、列表 marker、checkbox），链接只留文字，图片 alt+URL 都不算；
///   实体 `&copy;` 与转义 `\*` 各算 1 个字符；HTML 标签去掉、标签间文字保留；
/// - Alert：去掉 `[!TYPE]` 标记行；
/// - Code / FrontMatter：按内容字符数（去掉围栏行 / 缩进；不计行尾换行）；
/// - Table：取各单元格可见字符的最大值（分隔行与 `mo-cols` 注释不算）；
/// - HTML：去注释 / 标签 / 属性，只数文本（实体算 1）。
pub(crate) fn estimate_visible_chars(src: &str, kind: BlockKind) -> u32 {
    match kind {
        BlockKind::CodeBlock => code_visible_chars(src),
        BlockKind::FrontMatter => src.chars().filter(|c| *c != '\n' && *c != '\r').count() as u32,
        BlockKind::Heading(_) => heading_visible_chars(src),
        BlockKind::Table => markdown_table_info(src).max_cell,
        BlockKind::HtmlBlock => {
            html_table_info(src).map_or_else(|| count_visible_plain(src), |t| t.max_cell)
        }
        BlockKind::List => block_visible_chars(src, false),
        BlockKind::Quote => block_visible_chars(src, false),
        BlockKind::Alert => block_visible_chars(src, true),
        _ => estimate_inline_visible(src),
    }
}

/// HTML 文本的可见字符：去注释 / 标签，实体算 1（不解析 Markdown 标记）。
fn count_visible_plain(src: &str) -> u32 {
    let b = src.as_bytes();
    let mut i = 0usize;
    let mut n = 0usize;
    while i < b.len() {
        if b[i] == b'<' {
            if src[i..].starts_with("<!--") {
                match src[i + 4..].find("-->") {
                    Some(e) => {
                        i = i + 4 + e + 3;
                        continue;
                    }
                    None => break,
                }
            }
            if let Some(e) = src[i..].find('>') {
                let inner = &src[i + 1..i + e];
                if inner
                    .starts_with(|c: char| c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?'))
                {
                    // `<script>` / `<style>` 的内容不渲染成可见文本（纯这类块 est_chars=0）。
                    let name: String = inner
                        .trim_start_matches('/')
                        .chars()
                        .take_while(|c| c.is_ascii_alphanumeric())
                        .collect::<String>()
                        .to_ascii_lowercase();
                    if !inner.starts_with('/') && (name == "script" || name == "style") {
                        let needle = format!("</{name}");
                        match find_ci(&src[i + e + 1..], &needle) {
                            Some(pos) => {
                                let at = i + e + 1 + pos;
                                match src[at..].find('>') {
                                    Some(gt) => {
                                        i = at + gt + 1;
                                        continue;
                                    }
                                    None => break,
                                }
                            }
                            None => break,
                        }
                    }
                    i += e + 1;
                    continue;
                }
            }
            n += 1;
            i += 1;
            continue;
        }
        if b[i] == b'&' {
            if let Some(len) = entity_len(&src[i..]) {
                n += 1;
                i += len;
                continue;
            }
        }
        let ch = src[i..].chars().next().unwrap();
        if ch != '\r' {
            n += 1;
        }
        i += ch.len_utf8();
    }
    n as u32
}

/// 一段 HTML 实体（`&copy;` / `&#169;` / `&#x1F600;`）的长度；不是实体返回 None。
fn entity_len(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    if b.first() != Some(&b'&') {
        return None;
    }
    let mut i = 1usize;
    if i < b.len() && b[i] == b'#' {
        i += 1;
        if i < b.len() && matches!(b[i], b'x' | b'X') {
            i += 1;
        }
    }
    let start = i;
    while i < b.len() && i - start < 32 && b[i].is_ascii_alphanumeric() {
        i += 1;
    }
    if i == start || i >= b.len() || b[i] != b';' {
        return None;
    }
    Some(i + 1)
}

/// 行内 Markdown 的可见字符数：去标记 / URL / 图片，保留可见文字。
// 对无需解析转义、链接、实体等语法的正文，沿用原估算规则，省去逐字符解码。
fn paragraph_visible(src: &str, chars: u32) -> u32 {
    let bytes = src.as_bytes();
    if bytes.len() < 96
        || memchr::memchr3(b'[', b'<', b'`', bytes).is_some()
        || memchr::memchr3(b'\\', b'&', b'_', bytes).is_some()
        || memchr::memchr2(b'~', b'\r', bytes).is_some()
    {
        return estimate_inline_visible(src);
    }
    chars - memchr::memchr_iter(b'*', bytes).count() as u32
}

fn estimate_inline_visible(src: &str) -> u32 {
    let s = src;
    let b = s.as_bytes();
    let mut i = 0usize;
    let mut n = 0usize;
    while i < b.len() {
        match b[i] {
            b'\\' => {
                if i + 1 < b.len() && b[i + 1].is_ascii_punctuation() {
                    n += 1;
                    i += 2;
                } else {
                    n += 1;
                    i += 1;
                }
            }
            b'`' => {
                let run = b[i..].iter().take_while(|&&c| c == b'`').count();
                let mut j = i + run;
                let mut closed = None;
                while j < b.len() {
                    if b[j] == b'`' {
                        let r = b[j..].iter().take_while(|&&c| c == b'`').count();
                        if r == run {
                            closed = Some(j);
                            break;
                        }
                        j += r;
                    } else {
                        j += 1;
                    }
                }
                if let Some(close) = closed {
                    let mut content = &s[i + run..close];
                    if content.len() >= 2
                        && content.starts_with(' ')
                        && content.ends_with(' ')
                        && !content.trim().is_empty()
                    {
                        content = &content[1..content.len() - 1];
                    }
                    n += content.chars().filter(|c| *c != '\r').count();
                    i = close + run;
                } else {
                    n += run;
                    i += run;
                }
            }
            b'!' if i + 1 < b.len() && b[i + 1] == b'[' => {
                if let Some((_, mut end)) = parse_link_like(s, i + 1) {
                    // 图片：alt 与 URL 都不算可见文字（图本身不折行）
                    // 紧跟图片的 `{width=N}` 是宽度标记（渲染时被吃掉）→ 也不可见。
                    let rest = &s[end..];
                    let trimmed = rest.trim_start_matches([' ', '\t']);
                    let skipped = rest.len() - trimmed.len();
                    if let Some(after) = trimmed.strip_prefix("{width=") {
                        if let Some(cl) = after.find('}') {
                            let num = &after[..cl];
                            if !num.is_empty() && num.bytes().all(|c| c.is_ascii_digit()) {
                                end += skipped + "{width=".len() + cl + 1;
                            }
                        }
                    }
                    i = end;
                } else {
                    n += 1;
                    i += 1;
                }
            }
            b'[' => {
                if i + 1 < b.len() && b[i + 1] == b'^' {
                    // 脚注引用：可见的是上标编号 ≈ 1 个字符
                    if let Some(close) = find_unescaped(&s[i + 2..], b']') {
                        n += 1;
                        i = i + 2 + close + 1;
                        continue;
                    }
                    n += 1;
                    i += 1;
                } else if let Some((inner, end)) = parse_link_like(s, i) {
                    n += estimate_inline_visible(inner) as usize;
                    i = end;
                } else {
                    n += 1;
                    i += 1;
                }
            }
            b'<' => {
                if let Some(close) = s[i..].find('>') {
                    let inner = &s[i + 1..i + close];
                    if inner.contains("://") || (inner.contains('@') && !inner.contains(' ')) {
                        // 自动链接：URL 本身就是可见文字
                        n += inner.chars().count();
                        i += close + 1;
                        continue;
                    }
                    if inner.starts_with(|c: char| {
                        c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?')
                    }) {
                        // HTML 标签（连同属性）不算可见文字
                        i += close + 1;
                        continue;
                    }
                }
                n += 1;
                i += 1;
            }
            b'&' => {
                if let Some(len) = entity_len(&s[i..]) {
                    n += 1;
                    i += len;
                } else {
                    n += 1;
                    i += 1;
                }
            }
            // 强调 / 删除线标记：成对标记本身不可见
            b'*' => i += 1,
            b'~' if i + 1 < b.len() && b[i + 1] == b'~' => i += 2,
            // 下划线：词内下划线（snake_case）是可见字符，其余当强调标记
            b'_' => {
                let prev_alnum = i > 0 && (b[i - 1] as char).is_ascii_alphanumeric();
                let next_alnum = b
                    .get(i + 1)
                    .is_some_and(|c| (*c as char).is_ascii_alphanumeric());
                if prev_alnum && next_alnum {
                    n += 1;
                }
                i += 1;
            }
            b'\r' => i += 1,
            _ => {
                let ch = s[i..].chars().next().unwrap();
                n += 1;
                i += ch.len_utf8();
            }
        }
    }
    n as u32
}

/// 找 `c` 的位置（跳过反斜杠转义）。
fn find_unescaped(s: &str, c: u8) -> Option<usize> {
    let b = s.as_bytes();
    let mut i = 0usize;
    while i < b.len() {
        if b[i] == b'\\' && i + 1 < b.len() {
            i += 2;
            continue;
        }
        if b[i] == c {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// 从 `start` 处的 `[` 解析 `[文字](url)` / `[文字][ref]` / `[文字]`。
/// 返回 `(文字部分, 整个语法结束位置)`。
fn parse_link_like(s: &str, start: usize) -> Option<(&str, usize)> {
    let b = s.as_bytes();
    if b.get(start) != Some(&b'[') {
        return None;
    }
    let mut depth = 1usize;
    let mut j = start + 1;
    let mut close = None;
    while j < b.len() {
        match b[j] {
            b'\\' if j + 1 < b.len() && b[j + 1].is_ascii_punctuation() => j += 2,
            b'[' => {
                depth += 1;
                j += 1;
            }
            b']' => {
                depth -= 1;
                if depth == 0 {
                    close = Some(j);
                    break;
                }
                j += 1;
            }
            _ => j += 1,
        }
    }
    let close = close?;
    let inner = &s[start + 1..close];
    let after = close + 1;
    if b.get(after) == Some(&b'(') {
        let mut pdepth = 1i32;
        let mut k = after + 1;
        let mut quote: Option<u8> = None;
        while k < b.len() {
            let c = b[k];
            if let Some(q) = quote {
                if c == b'\\' {
                    k += 2;
                    continue;
                }
                if c == q {
                    quote = None;
                }
                k += 1;
                continue;
            }
            match c {
                b'\\' => k += 2,
                b'"' | b'\'' => {
                    quote = Some(c);
                    k += 1;
                }
                b'(' => {
                    pdepth += 1;
                    k += 1;
                }
                b')' => {
                    pdepth -= 1;
                    if pdepth == 0 {
                        return Some((inner, k + 1));
                    }
                    k += 1;
                }
                _ => k += 1,
            }
        }
        None
    } else if b.get(after) == Some(&b'[') {
        let label_end = find_unescaped(&s[after + 1..], b']')?;
        Some((inner, after + 1 + label_end + 1))
    } else {
        // 快捷引用 / 字面方括号：只算里面文字
        Some((inner, close + 1))
    }
}

/// `^\s*(?:[-*+]|\d+[.)])\s` 的列表项标记；返回 marker 及后面空白之后的内容。
fn strip_list_marker(s: &str) -> Option<&str> {
    let b = s.as_bytes();
    if b.is_empty() {
        return None;
    }
    if matches!(b[0], b'-' | b'+' | b'*') {
        if b.len() == 1 {
            // 裸 `-` / `*` / `+` 也是列表项（空项，comrak 同样认）。
            return Some("");
        }
        if matches!(b[1], b' ' | b'\t') {
            return Some(s[1..].trim_start_matches([' ', '\t']));
        }
        return None;
    }
    let mut i = 0usize;
    while i < b.len() && i < 9 && b[i].is_ascii_digit() {
        i += 1;
    }
    if i > 0 && i < b.len() && matches!(b[i], b'.' | b')') {
        if i + 1 == b.len() {
            return Some("");
        }
        if matches!(b[i + 1], b' ' | b'\t') {
            return Some(s[i + 1..].trim_start_matches([' ', '\t']));
        }
    }
    None
}

/// 去掉行首的引用 / 列表 / checkbox 前缀与缩进。
fn strip_block_prefixes(mut s: &str) -> &str {
    loop {
        let t = s.trim_start();
        let rest = if let Some(r) = t.strip_prefix('>') {
            Some(r.strip_prefix([' ', '\t']).unwrap_or(r))
        } else if let Some(r) = strip_list_marker(t) {
            Some(r)
        } else if t.starts_with("[ ] ") || t.starts_with("[x] ") || t.starts_with("[X] ") {
            Some(&t[4..])
        } else {
            None
        };
        match rest {
            Some(r) => s = r,
            None => return t,
        }
    }
}

/// List / Quote / Alert 的可见字符数：逐行去掉容器前缀再按行内规则数。
fn block_visible_chars(src: &str, alert: bool) -> u32 {
    let mut visible = String::new();
    for line in src.lines() {
        let mut s = line.trim_start();
        while let Some(r) = s.strip_prefix('>') {
            s = r.strip_prefix([' ', '\t']).unwrap_or(r);
        }
        if alert && s.starts_with("[!") {
            if let Some(end) = s.find(']') {
                let after = s[end + 1..].trim_start();
                if !after.is_empty() {
                    if !visible.is_empty() {
                        visible.push('\n');
                    }
                    visible.push_str(after);
                }
                continue;
            }
        }
        let rest = strip_block_prefixes(s);
        if !visible.is_empty() {
            visible.push('\n');
        }
        visible.push_str(rest);
    }
    estimate_inline_visible(&visible)
}

/// 代码块内容字符数（去掉围栏行 / 缩进代码的 4 列缩进；不计行尾换行）。
fn code_visible_chars(src: &str) -> u32 {
    let fenced = fence_state(src);
    let lines: Vec<&str> = src.lines().collect();
    let start = if fenced.is_some() { 1 } else { 0 };
    let end = if fenced == Some(true) && lines.len() > 1 {
        lines.len() - 1
    } else {
        lines.len()
    };
    let indent = src.bytes().take(3).take_while(|&b| b == b' ').count();
    let mut n = 0usize;
    for line in &lines[start.min(lines.len())..end] {
        let l = if fenced.is_none() {
            strip_indent_cols(line, 4)
        } else {
            strip_fence_indent(line, indent)
        };
        n += l.chars().filter(|c| *c != '\r').count();
    }
    n as u32
}

/// 去掉行首最多 `cols` 列缩进（空格 1 列、tab 到下一个 4 的倍数）。
fn strip_indent_cols(line: &str, cols: usize) -> &str {
    let mut used = 0usize;
    for (i, ch) in line.char_indices() {
        match ch {
            ' ' if used < cols => used += 1,
            '\t' if used < cols => used = (used / 4 + 1) * 4,
            _ => return &line[i..],
        }
    }
    ""
}

/// 表格估算统计：渲染行数、每行/每列可见字符、`<br>` 换行数。
#[derive(Default, Clone, Debug)]
struct TableInfo {
    total_chars: u32,
    /// 列数（Markdown 按分隔行；HTML 表为最大视觉列数，含 colspan）。
    cols: u32,
    /// 最大单元格可见字符数。
    max_cell: u32,
    /// 渲染行数（含表头；Markdown 不含分隔行与注释行；HTML 为顶层 `<tr>` 数）。
    rows: u32,
    /// 每行「单格最大可见字符数」（长度 == rows）。
    row_chars: Vec<u32>,
    /// 每行「单格最大 `<br>` 数」（长度 == rows）。
    row_breaks: Vec<u32>,
    /// 每视觉列最大可见字符数（长度 == cols）。
    col_chars: Vec<u32>,
    /// Markdown 表的非注释源码行数（表头 + 分隔行 + 数据行）——`BlockMeta::lines` 用。
    lines: u32,
    /// 实际列宽（px；0 = auto）。来自表尾 `mo-cols` 注释或 HTML `<colgroup>`。
    col_widths: Vec<f32>,
}

/// List 块估算统计。
#[derive(Default, Clone, Debug)]
struct ListInfo {
    items: u32,
    depth: u32,
    loose: bool,
    /// 每个顶层项的可见字符数（嵌套项文字算进父项；代码块文字不算，见 `code_lines`）。
    item_chars: Vec<u32>,
    /// 列表内围栏 / 缩进代码块的内容行数（不含围栏行）。
    code_lines: u32,
    /// 顶层项的结构化树（逐项按顺序含段落 / 代码块 / 嵌套列表）。
    tree: Vec<ListItemMeta>,
}

/// List 块的估算统计。用 comrak 只重解析**这一块**的源码（不扫全文）：
/// 项数 / 深度 / 松紧 / 围栏与缩进代码行只有 AST 与整篇口径完全一致
/// （源扫描会把围栏里的 `- x` 当项、漏裸 `-`——R-14.2）。
fn list_info(src: &str) -> ListInfo {
    let mut opts = super::options();
    opts.parse.leave_footnote_definitions = true;
    let arena = Arena::new();
    let root = parse_document(&arena, src, &opts);
    let mut info = ListInfo::default();
    for top in root.children() {
        let is_list = matches!(top.data.borrow().value, NodeValue::List(_));
        if !is_list {
            continue;
        }
        if let NodeValue::List(l) = &top.data.borrow().value {
            info.loose = !l.tight;
        }
        let mut top_items = Vec::new();
        for item in top.children() {
            info.item_chars.push(node_visible_chars(item));
            top_items.push(list_item_meta(item));
        }
        info.tree = top_items;
        walk_list(top, 1, &mut info);
    }
    info
}

/// 一个列表项 → 结构化块序列（段落 / 代码块 / 嵌套列表，按渲染顺序）。
fn list_item_meta<'a>(item: &'a AstNode<'a>) -> ListItemMeta {
    let task = matches!(item.data.borrow().value, NodeValue::TaskItem(_));
    let mut out = ListItemMeta {
        blocks: Vec::new(),
        task,
    };
    for c in item.children() {
        let d = c.data.borrow();
        match &d.value {
            NodeValue::Paragraph => out.blocks.push(FlowBlockMeta {
                kind: 0,
                chars: node_visible_chars(c),
                ..Default::default()
            }),
            NodeValue::CodeBlock(cb) => out.blocks.push(FlowBlockMeta {
                kind: 1,
                lines: cb.literal.lines().count() as u32,
                ..Default::default()
            }),
            NodeValue::List(l) => {
                let mut items = Vec::new();
                for li in c.children() {
                    items.push(list_item_meta(li));
                }
                out.blocks.push(FlowBlockMeta {
                    kind: 2,
                    loose: !l.tight,
                    items,
                    ..Default::default()
                });
            }
            _ => {
                // 其它直接子块（引用/表/HTML 等）：按一个段落近似，至少不丢内容。
                let n = node_visible_chars(c);
                if n > 0 {
                    out.blocks.push(FlowBlockMeta {
                        kind: 0,
                        chars: n,
                        ..Default::default()
                    });
                }
            }
        }
    }
    out
}

fn walk_list<'a>(node: &'a AstNode<'a>, depth: u32, info: &mut ListInfo) {
    if depth > info.depth {
        info.depth = depth;
    }
    for c in node.children() {
        let is_item = matches!(
            c.data.borrow().value,
            NodeValue::Item(_) | NodeValue::TaskItem(_)
        );
        if is_item {
            info.items += 1;
            walk_item(c, depth, info);
        }
    }
}

fn walk_item<'a>(node: &'a AstNode<'a>, depth: u32, info: &mut ListInfo) {
    for c in node.children() {
        let d = c.data.borrow();
        match &d.value {
            NodeValue::List(_) => walk_list(c, depth + 1, info),
            NodeValue::CodeBlock(cb) => {
                info.code_lines += cb.literal.lines().count() as u32;
            }
            _ => walk_item(c, depth, info),
        }
    }
}

/// AST 节点（段落 / 列表项）的可见字符数：去强调等标记、链接只留文字、
/// 图片 alt/URL 不算、HTML 标签不算；软/硬换行按 1 字符（与
/// `estimate_inline_visible` 计新行的口径一致）。
/// 代码块文字返回 0：列表代码另由 `list_code_lines` / 代码块高度负责，避免重复计。
fn node_visible_chars<'a>(node: &'a AstNode<'a>) -> u32 {
    let mut n = 0u32;
    for c in node.children() {
        let d = c.data.borrow();
        n += match &d.value {
            NodeValue::Text(t) => t.chars().filter(|ch| *ch != '\r').count() as u32,
            NodeValue::Code(code) => code.literal.chars().filter(|ch| *ch != '\r').count() as u32,
            NodeValue::CodeBlock(_) => 0,
            NodeValue::HtmlBlock(h) => count_visible_plain(&h.literal),
            NodeValue::HtmlInline(_) => 0,
            NodeValue::Image(_) => 0,
            NodeValue::SoftBreak | NodeValue::LineBreak => 1,
            NodeValue::Math(m) => m.literal.chars().filter(|ch| *ch != '\r').count() as u32,
            NodeValue::FootnoteReference(_) => 1,
            NodeValue::ThematicBreak(_) => 0,
            _ => node_visible_chars(c),
        };
    }
    n
}

/// Quote / Alert 每个直接段落的可见字符数：Alert 的 `[!TYPE]` 标题不算
/// （comrak 的 Alert 子节点只有正文）；非段落直接子块按一个段落近似，
/// 用该块源码的可见字符数（`estimate_visible_chars`）。
fn quote_para_chars(src: &str) -> Vec<u32> {
    let mut opts = super::options();
    opts.parse.leave_footnote_definitions = true;
    let arena = Arena::new();
    let root = parse_document(&arena, src, &opts);
    let idx = TextIndex::new(src);
    let mut out = Vec::new();
    for top in root.children() {
        for child in top.children() {
            let d = child.data.borrow();
            let n = match &d.value {
                NodeValue::Paragraph => node_visible_chars(child),
                _ => {
                    let sp = d.sourcepos;
                    let slice = sp_bytes(
                        &idx,
                        sp.start.line,
                        sp.start.column,
                        sp.end.line,
                        sp.end.column,
                    )
                    .filter(|&(s, e)| {
                        e <= src.len()
                            && s <= e
                            && src.is_char_boundary(s)
                            && src.is_char_boundary(e)
                    })
                    .map(|(s, e)| &src[s..e]);
                    match slice {
                        Some(text) => estimate_visible_chars(text, kind_of(&d.value)),
                        None => node_visible_chars(child),
                    }
                }
            };
            out.push(n);
        }
    }
    out
}

/// 标题的可见字符数：不计 ATX `#` 前缀、尾部收尾 `#` 与 Setext 下划线（R-14.1）。
fn heading_visible_chars(src: &str) -> u32 {
    let s = src.trim_end_matches(['\r', '\n']);
    let mut lines: Vec<&str> = s.split('\n').collect();
    if lines.len() >= 2 {
        let last = lines.last().copied().unwrap_or("").trim();
        let underline =
            !last.is_empty() && (last.chars().all(|c| c == '=') || last.chars().all(|c| c == '-'));
        if underline {
            lines.pop();
            let content = lines.join("\n");
            return estimate_inline_visible(content.trim_end_matches([' ', '\t', '\r']));
        }
    }
    let t = s.trim_start_matches(' ');
    let lead = s.len() - t.len();
    if lead <= 3 {
        let hashes = t.bytes().take_while(|&c| c == b'#').count();
        if (1..=6).contains(&hashes) {
            let after = &t[hashes..];
            if after.is_empty() || after.starts_with([' ', '\t']) {
                let mut body = after.trim_start_matches([' ', '\t']);
                let trimmed = body.trim_end_matches([' ', '\t']);
                let close = trimmed.bytes().rev().take_while(|&c| c == b'#').count();
                if close > 0 {
                    let before = &trimmed[..trimmed.len() - close];
                    if before.is_empty() || before.ends_with([' ', '\t']) {
                        body = before;
                    }
                }
                return estimate_inline_visible(body.trim_end_matches([' ', '\t']));
            }
        }
    }
    estimate_inline_visible(s)
}

/// 按未转义的 `|` 切表格单元格（去掉首尾 `|` 与每个 cell 两端空白）。
fn split_table_cells(line: &str) -> Vec<&str> {
    let s = line.trim();
    let s = s.strip_prefix('|').unwrap_or(s);
    let b = s.as_bytes();
    let mut end = s.len();
    if end > 0 && b[end - 1] == b'|' {
        let mut bs = 0usize;
        let mut k = end - 1;
        while k > 0 && b[k - 1] == b'\\' {
            bs += 1;
            k -= 1;
        }
        if bs.is_multiple_of(2) {
            end -= 1;
        }
    }
    let s = &s[..end];
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    while i < s.len() {
        if s.as_bytes()[i] == b'\\' && i + 1 < s.len() {
            i += 2;
            continue;
        }
        if s.as_bytes()[i] == b'|' {
            out.push(s[start..i].trim());
            start = i + 1;
        }
        i += 1;
    }
    out.push(s[start..].trim());
    out
}

/// 去掉表格源码里 HTML 注释（可跨行）后的非空行。
/// 整行注释 / 多行注释 / 表与注释间的空行都不算表格行（R-14.3）；
/// 单元格内联注释只删注释文字，不删整行。
fn table_clean_lines(src: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_comment = false;
    for raw in src.lines() {
        let line = raw.trim_end_matches('\r');
        let mut cleaned = String::new();
        let mut i = 0usize;
        while i < line.len() {
            if in_comment {
                match line[i..].find("-->") {
                    Some(pos) => {
                        i += pos + 3;
                        in_comment = false;
                    }
                    None => i = line.len(),
                }
                continue;
            }
            if line[i..].starts_with("<!--") {
                in_comment = true;
                i += 4;
                continue;
            }
            let ch = line[i..].chars().next().unwrap();
            cleaned.push(ch);
            i += ch.len_utf8();
        }
        if !cleaned.trim().is_empty() {
            out.push(cleaned);
        }
    }
    out
}

/// Markdown Table 的统计：table_rows = 表头 + 数据行（不含分隔行 / 注释）；
/// 超出表头列数的 ragged 单元格按 comrak 语义忽略。
fn markdown_table_info(src: &str) -> TableInfo {
    let lines = table_clean_lines(src);
    let mut info = TableInfo {
        lines: lines.len() as u32,
        ..TableInfo::default()
    };
    if lines.is_empty() {
        return info;
    }
    let delim_pos = if lines.len() >= 2 && super::defs::is_table_delimiter(lines[1].trim()) {
        Some(1usize)
    } else {
        lines
            .iter()
            .position(|l| super::defs::is_table_delimiter(l.trim()))
    };
    let mut cols = delim_pos.map_or(0, |dp| split_table_cells(&lines[dp]).len());
    if cols == 0 {
        cols = split_table_cells(&lines[0]).len();
    }
    info.cols = cols as u32;
    info.col_chars = vec![0u32; cols];
    for (i, line) in lines.iter().enumerate() {
        if Some(i) == delim_pos {
            continue;
        }
        let cells = split_table_cells(line);
        let mut row_max = 0u32;
        let mut row_br = 0u32;
        for (c, slot) in info.col_chars.iter_mut().enumerate() {
            let cell = cells.get(c).copied().unwrap_or("");
            let n = estimate_inline_visible(cell);
            info.total_chars += n;
            let br = count_br_tags(cell);
            if n > info.max_cell {
                info.max_cell = n;
            }
            if n > row_max {
                row_max = n;
            }
            if br > row_br {
                row_br = br;
            }
            if n > *slot {
                *slot = n;
            }
        }
        info.row_chars.push(row_max);
        info.row_breaks.push(row_br);
    }
    info.rows = info.row_chars.len() as u32;
    if let Some(start) = markdown_tail_start(src) {
        if let Some(mut w) = trailing_col_widths(&src[start..]) {
            w.resize(cols, 0.0);
            w.truncate(cols);
            info.col_widths = w;
        }
    }
    info
}

/// 统计源码里的 `<br>` / `<br/>` / `<br />`（大小写不敏感；只认标签名恰为 `br`）。
fn count_br_tags(s: &str) -> u32 {
    let b = s.as_bytes();
    let mut i = 0usize;
    let mut n = 0u32;
    while i < b.len() {
        if b[i] == b'<'
            && i + 2 < b.len()
            && b[i + 1].eq_ignore_ascii_case(&b'b')
            && b[i + 2].eq_ignore_ascii_case(&b'r')
        {
            let after = b.get(i + 3).copied();
            let boundary = matches!(
                after,
                None | Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>')
            );
            if boundary {
                if let Some(end) = s[i..].find('>') {
                    n += 1;
                    i += end + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    n
}

fn starts_with_ci(s: &str, prefix_lower: &str) -> bool {
    let p = prefix_lower.as_bytes();
    s.len() >= p.len() && s.as_bytes()[..p.len()].eq_ignore_ascii_case(p)
}

fn find_ci(haystack: &str, needle_lower: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle_lower.as_bytes();
    if n.is_empty() || h.len() < n.len() {
        return None;
    }
    (0..=h.len() - n.len()).find(|&i| h[i..i + n.len()].eq_ignore_ascii_case(n))
}

/// 从 `<` 找标签结束（`>` 之后的位置），属性引号里的 `>` 不算。
fn find_tag_end(src: &str, lt: usize) -> Option<usize> {
    let b = src.as_bytes();
    if b.get(lt) != Some(&b'<') {
        return None;
    }
    let mut i = lt + 1;
    let mut quote = 0u8;
    while i < b.len() {
        let c = b[i];
        if quote != 0 {
            if c == quote {
                quote = 0;
            }
        } else if c == b'"' || c == b'\'' {
            quote = c;
        } else if c == b'>' {
            return Some(i + 1);
        }
        i += 1;
    }
    None
}

struct HtmlTag<'a> {
    name: &'a str,
    closing: bool,
    self_closing: bool,
    end: usize,
}

fn parse_html_tag<'a>(src: &'a str, i: usize) -> Option<HtmlTag<'a>> {
    let b = src.as_bytes();
    if b.get(i) != Some(&b'<') {
        return None;
    }
    let mut k = i + 1;
    let closing = b.get(k) == Some(&b'/');
    if closing {
        k += 1;
    }
    let ns = k;
    if !b.get(k).is_some_and(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    while k < b.len() && (b[k].is_ascii_alphanumeric() || b[k] == b'-' || b[k] == b':') {
        k += 1;
    }
    let end = find_tag_end(src, i)?;
    let self_closing = src[i..end].trim_end().ends_with("/>");
    Some(HtmlTag {
        name: &src[ns..k],
        closing,
        self_closing,
        end,
    })
}

fn is_void_html_tag(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

fn is_raw_text_html_tag(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "script" | "style" | "textarea" | "title"
    )
}

/// `src[i..]` 以 `<script` / `<style` / `<textarea` / `<title` 开标签开始时，
/// 返回其闭标签结束位置（这些元素的内容不是标签，不能被 `</div>` 等误闭）。
pub(super) fn skip_raw_text_element(src: &str, i: usize) -> Option<usize> {
    let t = parse_html_tag(src, i)?;
    if t.closing || t.self_closing || !is_raw_text_html_tag(t.name) {
        return None;
    }
    let needle = format!("</{}", t.name.to_ascii_lowercase());
    let mut from = t.end;
    while let Some(pos) = find_ci(&src[from..], &needle) {
        let start = from + pos;
        from = start + needle.len();
        if matches!(
            src.as_bytes().get(from),
            Some(b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n' | 12)
        ) {
            return find_tag_end(src, start);
        }
    }
    None
}

/// 行首围栏开标记：`(围栏字符, 长度)`。前导缩进 ≤ 3 空格；反引号围栏 info 不能含反引号。
fn fence_opens(line: &str) -> Option<(u8, usize)> {
    let b = line.as_bytes();
    let mut i = 0usize;
    while i < b.len() && b[i] == b' ' {
        i += 1;
    }
    if i > 3 || i >= b.len() {
        return None;
    }
    let ch = b[i];
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let mut run = 0usize;
    while i + run < b.len() && b[i + run] == ch {
        run += 1;
    }
    if run < 3 {
        return None;
    }
    if ch == b'`' && line[i + run..].contains('`') {
        return None;
    }
    Some((ch, run))
}

/// 行首是否是闭合围栏（同字符、长度不短于开围栏、后面只有空白）。
pub(super) fn fence_closes(line: &str, ch: u8, min_len: usize) -> bool {
    let b = line.as_bytes();
    let mut i = 0usize;
    while i < b.len() && b[i] == b' ' {
        i += 1;
    }
    if i > 3 {
        return false;
    }
    let mut run = 0usize;
    while i + run < b.len() && b[i + run] == ch {
        run += 1;
    }
    run >= min_len && line[i + run..].trim_matches([' ', '\t', '\r']).is_empty()
}

/// 找 `from` 之后与 `tag` 匹配的闭标签结束位置（深度感知：嵌套同名标签、注释、
/// 引号内属性、`<script>/<style>` 内容、行内代码与围栏代码里的标签都不算）。
/// 比如 `<details>` 里围栏代码中的 `</details>` 不会提前闭合。
fn find_matching_html_close(src: &str, from: usize, tag: &str) -> Option<usize> {
    let b = src.as_bytes();
    let mut i = from;
    let mut depth = 1usize;
    let mut fence: Option<(u8, usize)> = None;
    while i < b.len() {
        if i == 0 || b[i - 1] == b'\n' {
            let line_end = src[i..].find('\n').map_or(b.len(), |p| i + p);
            let line = &src[i..line_end];
            if let Some((fc, fl)) = fence {
                if fence_closes(line, fc, fl) {
                    fence = None;
                }
                i = line_end + 1;
                continue;
            }
            if let Some((fc, fl)) = fence_opens(line) {
                fence = Some((fc, fl));
                i = line_end + 1;
                continue;
            }
        }
        match b[i] {
            b'`' => {
                // 行内代码跨度：只在同一行内配对，防未配对的单个反引号跳过真正的闭标签。
                let mut run = 0usize;
                while i + run < b.len() && b[i + run] == b'`' {
                    run += 1;
                }
                let mut j = i + run;
                let mut found = None;
                while j < b.len() && b[j] != b'\n' {
                    if b[j] == b'`' {
                        let mut r = 0usize;
                        while j + r < b.len() && b[j + r] == b'`' {
                            r += 1;
                        }
                        if r == run {
                            found = Some(j + r);
                            break;
                        }
                        j += r;
                    } else {
                        j += 1;
                    }
                }
                i = found.unwrap_or(i + run);
            }
            b'<' => {
                if src[i..].starts_with("<!--") {
                    let e = src[i + 4..].find("-->")?;
                    i = i + 4 + e + 3;
                    continue;
                }
                if src[i..].starts_with("<![CDATA[") {
                    let e = src[i + 9..].find("]]>")?;
                    i = i + 9 + e + 3;
                    continue;
                }
                if src[i..].starts_with("<!") || src[i..].starts_with("<?") {
                    let e = src[i..].find('>')?;
                    i = i + e + 1;
                    continue;
                }
                if let Some(end) = skip_raw_text_element(src, i) {
                    i = end;
                    continue;
                }
                if let Some(t) = parse_html_tag(src, i) {
                    if t.closing {
                        if t.name.eq_ignore_ascii_case(tag) {
                            depth -= 1;
                            if depth == 0 {
                                return Some(t.end);
                            }
                        }
                    } else if t.name.eq_ignore_ascii_case(tag)
                        && !t.self_closing
                        && !is_void_html_tag(t.name)
                    {
                        depth += 1;
                    }
                    i = t.end;
                    continue;
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    None
}

const CONTAINER_TAGS: &[&str] = &[
    "details",
    "div",
    "section",
    "article",
    "aside",
    "figure",
    "figcaption",
    "table",
    "blockquote",
    "ul",
    "ol",
    "li",
    "dl",
    "dt",
    "dd",
    "header",
    "footer",
    "main",
    "nav",
    "form",
    "fieldset",
    "dialog",
    "center",
    "pre",
];

/// 编辑区是否碰到了会影响容器合并判定的 HTML 记号（注释/容器开闭标签）。
pub(crate) fn html_container_tag_marker(s: &str) -> bool {
    if s.contains("<!--") || s.contains("-->") {
        return true;
    }
    if !s.contains('<') {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    let b = lower.as_bytes();
    let mut i = 0usize;
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        let mut ns = i + 1;
        if b.get(ns) == Some(&b'/') {
            ns += 1;
        }
        let mut j = ns;
        while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'-' || b[j] == b':') {
            j += 1;
        }
        if j > ns && CONTAINER_TAGS.contains(&&lower[ns..j]) {
            return true;
        }
        i += 1;
    }
    false
}

/// 顶层 `HtmlBlock` 源码是否以块级容器开标签开始：`(小写标签名, 开标签结束偏移)`。
pub(crate) fn container_open(src: &str) -> Option<(String, usize)> {
    let b = src.as_bytes();
    let mut i = 0usize;
    while i < b.len() && b[i].is_ascii_whitespace() {
        i += 1;
    }
    let t = parse_html_tag(src, i)?;
    if t.closing || t.self_closing {
        return None;
    }
    let name = t.name.to_ascii_lowercase();
    if !CONTAINER_TAGS.contains(&name.as_str()) {
        return None;
    }
    Some((name, t.end))
}

/// 容器 HTML 并块（UX2-04）：`<details>` / `<div>` 等块级容器里含空行时，
/// comrak 的 HTML block 会在空行处截断 → `<details>`、正文段、`</details>` 被拆成
/// 多个顶层块（折叠失效、`</details>` 变幽灵块）。这里对每个以容器开标签开始的
/// HtmlBlock 做深度感知扫描，找到匹配闭标签；若闭标签跨过后续顶层块，就把
/// `[start_byte, 闭标签所在块末尾)` 合并为一个 HtmlBlock。
///
/// 找不到匹配闭标签时**不合并**：未闭合容器若一路吞到文末，会把整篇文档变成
/// 一个巨型块（虚拟化/编辑都废了）；只处理「确实闭合」的容器。
fn merge_html_containers(blocks: &mut Vec<Block>, text: &str) {
    // 未闭合容器每次都要扫剩余文本 → 先查原文是否真有对应闭标签（小写全文只建一次）。
    let mut lower: Option<String> = None;
    let mut last_close: std::collections::HashMap<String, Option<usize>> =
        std::collections::HashMap::new();
    let mut out: Vec<Block> = Vec::with_capacity(blocks.len());
    let mut i = 0usize;
    while i < blocks.len() {
        let mut b = blocks[i];
        let mut merged_to = i;
        if b.kind == BlockKind::HtmlBlock {
            let src = &text[b.start_byte..b.end_byte];
            if let Some((tag, open_end)) = container_open(src) {
                // 块内已经闭合 → 不需要跨块合并（也避免未闭合容器每次把扫描拖到文末）。
                if find_matching_html_close(src, open_end, &tag).is_none() {
                    let from = b.start_byte + open_end;
                    let close = *last_close.entry(tag.clone()).or_insert_with(|| {
                        let lo = lower.get_or_insert_with(|| text.to_ascii_lowercase());
                        lo.rfind(&format!("</{tag}"))
                    });
                    if close.is_some_and(|pos| pos >= from) {
                        if let Some(close_end) = find_matching_html_close(text, from, &tag) {
                            // 闭标签所在（或跨到的最后一个）顶层块：起点早于闭标签末尾的都并进来。
                            let mut j = i;
                            while j + 1 < blocks.len() && blocks[j + 1].start_byte < close_end {
                                j += 1;
                            }
                            // 闭标签后同一 comrak 块里的尾随内容（如尾随注释）属于这一块，块尾不切进去。
                            let end = close_end.max(blocks[j].end_byte);
                            if j > i || end > b.end_byte {
                                b.start_line = idx_line_of_byte(text, b.start_byte);
                                b.end_byte = end;
                                b.end_line = idx_line_of_byte(text, end);
                            }
                            merged_to = j;
                        }
                    }
                }
            }
        }
        i = merged_to + 1;
        out.push(b);
    }
    // 逐个 drain 是 O(n²)；一次重建整个块表。
    *blocks = out;
}

/// 从开标签源码里解析 `colspan`（大小写不敏感；缺省/非法为 1，上限 1000）。
fn parse_colspan(tag: &str) -> u32 {
    let lower = tag.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut from = 0usize;
    while let Some(pos) = lower[from..].find("colspan") {
        let at = from + pos;
        let before_ok = at == 0 || matches!(bytes[at - 1], b' ' | b'\t' | b'\n' | b'\r');
        let mut j = at + 7;
        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        if before_ok && j < bytes.len() && bytes[j] == b'=' {
            j += 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && (bytes[j] == b'"' || bytes[j] == b'\'') {
                j += 1;
            }
            let ns = j;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j > ns {
                if let Ok(v) = lower[ns..j].parse::<u32>() {
                    return v.clamp(1, 1000);
                }
            }
        }
        from = at + 7;
    }
    1
}

/// 从 cell 开标签之后找同名闭标签：返回 `(内容结束, 后续扫描位置)`。
/// 跳过注释与嵌套 `<table>`；当前 cell 未闭合就碰到 `</tr>`/`</table>` 时提前结束
/// 且不消费该闭标签。
fn find_html_cell_end(src: &str, from: usize, cell: &str) -> (usize, usize) {
    let b = src.as_bytes();
    let mut i = from;
    let mut table_depth = 0usize;
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        if src[i..].starts_with("<!--") {
            match src[i + 4..].find("-->") {
                Some(e) => {
                    i = i + 4 + e + 3;
                    continue;
                }
                None => return (src.len(), src.len()),
            }
        }
        let Some(t) = parse_html_tag(src, i) else {
            i += 1;
            continue;
        };
        if t.name.eq_ignore_ascii_case("table") {
            if t.closing {
                if table_depth == 0 {
                    return (i, i);
                }
                table_depth -= 1;
            } else if !t.self_closing {
                table_depth += 1;
            }
            i = t.end;
            continue;
        }
        if table_depth == 0 {
            if t.closing && t.name.eq_ignore_ascii_case(cell) {
                return (i, t.end);
            }
            if t.closing
                && (t.name.eq_ignore_ascii_case("tr")
                    || t.name.eq_ignore_ascii_case("td")
                    || t.name.eq_ignore_ascii_case("th"))
            {
                return (i, i);
            }
        }
        i = t.end;
    }
    (src.len(), src.len())
}

/// 轻量扫描 HTML `<table>`：只收最外层表的顶层 `<tr>` 行与直接 `<td>/<th>` 单元格
/// （嵌套内层表整段跳过）；`colspan` 近似成视觉列；`<br>` 计换行；单元格文字用
/// `count_visible_plain`（标签/注释不算、实体算 1）。
fn html_table_info(src: &str) -> Option<TableInfo> {
    let b = src.as_bytes();
    let start = src.len() - src.trim_start().len();
    if !starts_with_ci(&src[start..], "<table") {
        return None;
    }
    match b.get(start + 6) {
        Some(&c) if c.is_ascii_alphanumeric() || c == b'-' => return None,
        None => return None,
        _ => {}
    }
    let open_end = find_tag_end(src, start)?;
    if src[start..open_end].trim_end().ends_with("/>") {
        return None;
    }
    let table_end = find_matching_html_close(src, open_end, "table")?;
    // 每行：cells = [(colspan, 可见字符, <br> 数)]
    let mut rows: Vec<Vec<(u32, u32, u32)>> = Vec::new();
    let mut cur: Option<Vec<(u32, u32, u32)>> = None;
    let mut i = open_end;
    while i < table_end {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        if src[i..].starts_with("<!--") {
            match src[i + 4..].find("-->") {
                Some(e) => {
                    i = i + 4 + e + 3;
                    continue;
                }
                None => break,
            }
        }
        let Some(t) = parse_html_tag(src, i) else {
            i += 1;
            continue;
        };
        let eq = |n: &str| t.name.eq_ignore_ascii_case(n);
        if eq("table") {
            i = t.end;
            continue;
        }
        if !t.closing && eq("tr") && !t.self_closing {
            if let Some(r) = cur.take() {
                rows.push(r);
            }
            cur = Some(Vec::new());
            i = t.end;
            continue;
        }
        if t.closing && eq("tr") {
            if let Some(r) = cur.take() {
                rows.push(r);
            }
            i = t.end;
            continue;
        }
        if !t.closing && (eq("td") || eq("th")) && !t.self_closing {
            let cell_name = if eq("td") { "td" } else { "th" };
            let (inner_end, next_i) = find_html_cell_end(src, t.end, cell_name);
            let inner = &src[t.end..inner_end];
            let colspan = parse_colspan(&src[i..t.end]);
            let chars = count_visible_plain(inner);
            let breaks = count_br_tags(inner);
            cur.get_or_insert_with(Vec::new)
                .push((colspan, chars, breaks));
            i = next_i.max(t.end);
            continue;
        }
        i = t.end;
    }
    if let Some(r) = cur.take() {
        rows.push(r);
    }
    let mut info = TableInfo::default();
    for cells in &rows {
        let mut vcols = 0u32;
        let mut row_max = 0u32;
        let mut row_br = 0u32;
        for &(span, chars, br) in cells {
            info.total_chars += chars;
            vcols = vcols.saturating_add(span.max(1));
            row_max = row_max.max(chars);
            row_br = row_br.max(br);
        }
        info.cols = info.cols.max(vcols);
        info.max_cell = info.max_cell.max(row_max);
        info.row_chars.push(row_max);
        info.row_breaks.push(row_br);
    }
    info.rows = info.row_chars.len() as u32;
    let cols = info.cols as usize;
    info.col_chars = vec![0u32; cols];
    for cells in &rows {
        let mut vcol = 0usize;
        for &(span, chars, _) in cells {
            let span_n = span.max(1) as usize;
            // colspan 单元格的字符按覆盖的视觉列均摊（近似：长合并格不把每列都撑满）。
            let share = chars.div_ceil(span_n as u32);
            for k in 0..span_n {
                if vcol + k < cols && share > info.col_chars[vcol + k] {
                    info.col_chars[vcol + k] = share;
                }
            }
            vcol += span_n;
        }
    }
    if let Some(mut w) = trailing_col_widths(&src[table_end..]) {
        w.resize(cols, 0.0);
        w.truncate(cols);
        info.col_widths = w;
    } else if let Some(w) = html_colgroup_widths(src, open_end, table_end, cols) {
        info.col_widths = w;
    }
    Some(info)
}

/// 图片语法结束位置：`![alt](url)` / `![alt][ref]`（快捷引用 `![alt]` 不算真实图片）。
fn image_syntax_end(src: &str, bang: usize) -> Option<usize> {
    let b = src.as_bytes();
    if b.get(bang) != Some(&b'!') || b.get(bang + 1) != Some(&b'[') {
        return None;
    }
    let mut depth = 1usize;
    let mut j = bang + 2;
    let mut close = None;
    while j < b.len() {
        match b[j] {
            b'\\' if j + 1 < b.len() && b[j + 1].is_ascii_punctuation() => j += 2,
            b'[' => {
                depth += 1;
                j += 1;
            }
            b']' => {
                depth -= 1;
                if depth == 0 {
                    close = Some(j);
                    break;
                }
                j += 1;
            }
            _ => j += 1,
        }
    }
    let close = close?;
    matches!(b.get(close + 1), Some(b'(') | Some(b'[')).then_some(close + 1)
}

/// 块源码在代码之外是否含真实图片：Markdown `![…](…)` / `![…][ref]` 或 `<img …>`。
/// 跳过围栏代码、行内代码跨度、反斜杠转义、HTML 注释与 `<script>/<style>` 内容。
fn has_media(src: &str) -> bool {
    let b = src.as_bytes();
    let mut i = 0usize;
    let mut fence: Option<(u8, usize)> = None;
    while i < b.len() {
        if i == 0 || b[i - 1] == b'\n' {
            let line_end = src[i..].find('\n').map_or(b.len(), |p| i + p);
            let line = &src[i..line_end];
            if let Some((fc, fl)) = fence {
                if fence_closes(line, fc, fl) {
                    fence = None;
                }
                i = line_end + 1;
                continue;
            }
            if let Some((fc, fl)) = fence_opens(line) {
                fence = Some((fc, fl));
                i = line_end + 1;
                continue;
            }
        }
        match b[i] {
            b'\\' => i = (i + 2).min(b.len()),
            b'`' => {
                let mut run = 0usize;
                while i + run < b.len() && b[i + run] == b'`' {
                    run += 1;
                }
                let mut j = i + run;
                let mut found = None;
                while j < b.len() && b[j] != b'\n' {
                    if b[j] == b'`' {
                        let mut r = 0usize;
                        while j + r < b.len() && b[j + r] == b'`' {
                            r += 1;
                        }
                        if r == run {
                            found = Some(j + r);
                            break;
                        }
                        j += r;
                    } else {
                        j += 1;
                    }
                }
                i = found.unwrap_or(i + run);
            }
            b'<' => {
                if src[i..].starts_with("<!--") {
                    match src[i + 4..].find("-->") {
                        Some(e) => {
                            i = i + 4 + e + 3;
                            continue;
                        }
                        None => return false,
                    }
                }
                if let Some(end) = skip_raw_text_element(src, i) {
                    i = end;
                    continue;
                }
                if starts_with_ci(&src[i..], "<img")
                    && matches!(
                        b.get(i + 4),
                        None | Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>')
                    )
                {
                    return true;
                }
                i += 1;
            }
            b'!' if b.get(i + 1) == Some(&b'[') => {
                if image_syntax_end(src, i).is_some() {
                    return true;
                }
                i += 2;
            }
            _ => i += 1,
        }
    }
    false
}

// ================= Round-4 估算元数据：媒体 / 固定高度 / 重元素 / 列宽 / 引用子块 =================

/// HTML 标签内属性值（属性名不区分大小写；支持双引号/单引号/无引号）。
fn tag_attr(tag: &str, key: &str) -> Option<String> {
    let b = tag.as_bytes();
    let mut i = 1usize;
    while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'>' && b[i] != b'/' {
        i += 1;
    }
    while i < b.len() {
        while i < b.len() && (b[i].is_ascii_whitespace() || b[i] == b'/') {
            i += 1;
        }
        let ks = i;
        while i < b.len() && (b[i].is_ascii_alphanumeric() || matches!(b[i], b'-' | b'_' | b':')) {
            i += 1;
        }
        if ks == i {
            i += 1;
            continue;
        }
        let name = &tag[ks..i];
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut val = "";
        if i < b.len() && b[i] == b'=' {
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < b.len() && (b[i] == b'"' || b[i] == b'\'') {
                let q = b[i];
                i += 1;
                let vs = i;
                while i < b.len() && b[i] != q {
                    i += 1;
                }
                val = &tag[vs..i];
                if i < b.len() {
                    i += 1;
                }
            } else {
                let vs = i;
                while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'>' {
                    i += 1;
                }
                val = &tag[vs..i];
            }
        }
        if name.eq_ignore_ascii_case(key) {
            return Some(val.trim().to_string());
        }
    }
    None
}

/// CSS 长度值 → px（只认裸数字 / `px`；百分比、其它单位返回 None）。
fn px_value(v: &str) -> Option<f32> {
    let s = v.trim().trim_end_matches("!important").trim();
    let s = s.strip_suffix("px").map(str::trim).unwrap_or(s);
    s.parse::<f32>().ok().filter(|n| *n > 0.0)
}

/// 标签 `style` 属性里的某属性值（如 `height:200px`）。
fn style_px(tag: &str, prop: &str) -> Option<f32> {
    let style = tag_attr(tag, "style")?;
    for decl in style.split(';') {
        let Some((k, v)) = decl.split_once(':') else {
            continue;
        };
        if k.trim().eq_ignore_ascii_case(prop) {
            if let Some(n) = px_value(v) {
                return Some(n);
            }
        }
    }
    None
}

const IMG_DEFAULT_W: f32 = 400.0;
const IMG_DEFAULT_H: f32 = 260.0;
const LAYOUT_COL_W: f32 = 744.0;

/// raw `<img>` 标签是否像一张能加载的图：有尺寸/显式 style，或 src 是常见图片扩展名/远端/data。
/// 没有尺寸且 `src="x"` 这种明显坏图不给默认占位，避免把损坏图块估成 260px（保持既有 rawHtml 行为）。
fn img_tag_has_known_box(tag: &str) -> bool {
    if tag_attr(tag, "width").and_then(|v| px_value(&v)).is_some()
        || tag_attr(tag, "height").and_then(|v| px_value(&v)).is_some()
        || style_px(tag, "width").is_some()
        || style_px(tag, "height").is_some()
    {
        return true;
    }
    let src = tag_attr(tag, "src").unwrap_or_default();
    let src = src
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if src.starts_with("http://")
        || src.starts_with("https://")
        || src.starts_with("data:")
        || src.starts_with("asset:")
        || src.starts_with("//")
    {
        return true;
    }
    [
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif", ".ico",
    ]
    .iter()
    .any(|ext| src.ends_with(ext))
}

/// 一张 `<img>` 的展示尺寸（CSS `#content img{max-width:100%}` 夹到默认版心）。
fn image_box_from_tag(tag: &str) -> (f32, f32) {
    let w_attr = tag_attr(tag, "width").and_then(|v| px_value(&v));
    let h_attr = tag_attr(tag, "height").and_then(|v| px_value(&v));
    let w_style = style_px(tag, "width");
    let h_style = style_px(tag, "height");
    let w_spec = w_style.or(w_attr);
    let h_spec = h_style.or(h_attr);
    match (w_spec, h_spec) {
        (_, Some(h)) => {
            let w = w_spec.unwrap_or(h * IMG_DEFAULT_W / IMG_DEFAULT_H);
            (w.min(LAYOUT_COL_W), h)
        }
        (Some(w), None) => {
            let dw = w.min(LAYOUT_COL_W);
            (dw, dw * IMG_DEFAULT_H / IMG_DEFAULT_W)
        }
        (None, None) => (IMG_DEFAULT_W, IMG_DEFAULT_H),
    }
}

#[derive(Default, Clone, Copy, Debug)]
struct MediaInfo {
    width: f32,
    height: f32,
    count: u32,
}

impl MediaInfo {
    fn add(&mut self, w: f32, h: f32) {
        self.width += w;
        if h > self.height {
            self.height = h;
        }
        self.count += 1;
    }
}

/// 从 `![` 开始解析 Markdown 图片（支持嵌套方括号/括号/转义），返回 (结束偏移, `{width=N}`)。
fn markdown_image_info(src: &str, bang: usize) -> Option<(usize, Option<f32>)> {
    let b = src.as_bytes();
    if b.get(bang) != Some(&b'!') || b.get(bang + 1) != Some(&b'[') {
        return None;
    }
    let mut depth = 1usize;
    let mut j = bang + 2;
    let mut close = None;
    while j < b.len() {
        match b[j] {
            b'\\' if j + 1 < b.len() && b[j + 1].is_ascii_punctuation() => j += 2,
            b'[' => {
                depth += 1;
                j += 1;
            }
            b']' => {
                depth -= 1;
                if depth == 0 {
                    close = Some(j);
                    break;
                }
                j += 1;
            }
            _ => j += 1,
        }
    }
    let close = close?;
    let open = b.get(close + 1).copied();
    if open != Some(b'(') && open != Some(b'[') {
        return None;
    }
    let (open_ch, close_ch) = if open == Some(b'(') {
        (b'(', b')')
    } else {
        (b'[', b']')
    };
    let mut d = 1usize;
    let mut k = close + 2;
    while k < b.len() {
        match b[k] {
            b'\\' if k + 1 < b.len() => k += 2,
            c if c == open_ch => {
                d += 1;
                k += 1;
            }
            c if c == close_ch => {
                d -= 1;
                k += 1;
                if d == 0 {
                    break;
                }
            }
            b'\n' => return None,
            _ => k += 1,
        }
    }
    if d != 0 {
        return None;
    }
    let end = k;
    let mut width = None;
    let rest = src[end..].trim_start_matches([' ', '\t']);
    if let Some(after) = rest.strip_prefix("{width=") {
        if let Some(cl) = after.find('}') {
            let num = &after[..cl];
            if !num.is_empty() && num.bytes().all(|c| c.is_ascii_digit()) {
                if let Ok(n) = num.parse::<f32>() {
                    width = Some(n);
                }
            }
        }
    }
    Some((end, width))
}

/// 块内真实图片的展示尺寸汇总（跳过围栏/行内代码、转义、HTML 注释、script/style）。
fn media_info(src: &str) -> MediaInfo {
    let b = src.as_bytes();
    let mut i = 0usize;
    let mut fence: Option<(u8, usize)> = None;
    let mut info = MediaInfo::default();
    while i < b.len() {
        if i == 0 || b[i - 1] == b'\n' {
            let line_end = src[i..].find('\n').map_or(b.len(), |p| i + p);
            let line = &src[i..line_end];
            if let Some((fc, fl)) = fence {
                if fence_closes(line, fc, fl) {
                    fence = None;
                }
                i = line_end + 1;
                continue;
            }
            if let Some((fc, fl)) = fence_opens(line) {
                fence = Some((fc, fl));
                i = line_end + 1;
                continue;
            }
        }
        match b[i] {
            b'\\' => i = (i + 2).min(b.len()),
            b'`' => {
                let mut run = 0usize;
                while i + run < b.len() && b[i + run] == b'`' {
                    run += 1;
                }
                let mut j = i + run;
                let mut found = None;
                while j < b.len() && b[j] != b'\n' {
                    if b[j] == b'`' {
                        let mut r = 0usize;
                        while j + r < b.len() && b[j + r] == b'`' {
                            r += 1;
                        }
                        if r == run {
                            found = Some(j + r);
                            break;
                        }
                        j += r;
                    } else {
                        j += 1;
                    }
                }
                i = found.unwrap_or(i + run);
            }
            b'<' => {
                if src[i..].starts_with("<!--") {
                    match src[i + 4..].find("-->") {
                        Some(e) => {
                            i = i + 4 + e + 3;
                            continue;
                        }
                        None => break,
                    }
                }
                if let Some(end) = skip_raw_text_element(src, i) {
                    i = end;
                    continue;
                }
                if starts_with_ci(&src[i..], "<img")
                    && matches!(
                        b.get(i + 4),
                        None | Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>')
                    )
                {
                    if let Some(end) = find_tag_end(src, i) {
                        let tag = &src[i..end];
                        if img_tag_has_known_box(tag) {
                            let (w, h) = image_box_from_tag(tag);
                            info.add(w, h);
                        }
                        i = end;
                        continue;
                    }
                }
                i += 1;
            }
            b'!' if b.get(i + 1) == Some(&b'[') => {
                if let Some((end, width)) = markdown_image_info(src, i) {
                    let (w, h) = match width {
                        Some(n) => {
                            let w = n.min(LAYOUT_COL_W);
                            (w, w * IMG_DEFAULT_H / IMG_DEFAULT_W)
                        }
                        None => (IMG_DEFAULT_W, IMG_DEFAULT_H),
                    };
                    info.add(w, h);
                    i = end;
                    continue;
                }
                i += 2;
            }
            _ => i += 1,
        }
    }
    info
}

/// 块内行内代码跨度数量（跳过围栏/转义；未闭合的反引号不计）。
fn count_inline_code_spans(src: &str) -> u32 {
    let b = src.as_bytes();
    let mut i = 0usize;
    let mut n = 0u32;
    let mut fence: Option<(u8, usize)> = None;
    while i < b.len() {
        if i == 0 || b[i - 1] == b'\n' {
            let line_end = src[i..].find('\n').map_or(b.len(), |p| i + p);
            let line = &src[i..line_end];
            if let Some((fc, fl)) = fence {
                if fence_closes(line, fc, fl) {
                    fence = None;
                }
                i = line_end + 1;
                continue;
            }
            if let Some((fc, fl)) = fence_opens(line) {
                fence = Some((fc, fl));
                i = line_end + 1;
                continue;
            }
        }
        match b[i] {
            b'\\' => i = (i + 2).min(b.len()),
            b'`' => {
                let mut run = 0usize;
                while i + run < b.len() && b[i + run] == b'`' {
                    run += 1;
                }
                let mut j = i + run;
                let mut found = None;
                while j < b.len() && b[j] != b'\n' {
                    if b[j] == b'`' {
                        let mut r = 0usize;
                        while j + r < b.len() && b[j + r] == b'`' {
                            r += 1;
                        }
                        if r == run {
                            found = Some(j + r);
                            break;
                        }
                        j += r;
                    } else {
                        j += 1;
                    }
                }
                if let Some(e) = found {
                    n += 1;
                    i = e;
                } else {
                    i += run;
                }
            }
            _ => i += 1,
        }
    }
    n
}

/// HTML 根元素显式 `height` / `min-height`（px；无则 0）。root 也允许 `height` 属性。
fn html_fixed_height(src: &str) -> f32 {
    let start = src.len() - src.trim_start().len();
    let Some(tag_end) = find_tag_end(src, start) else {
        return 0.0;
    };
    let tag = &src[start..tag_end];
    style_px(tag, "height")
        .or_else(|| style_px(tag, "min-height"))
        .or_else(|| tag_attr(tag, "height").and_then(|v| px_value(&v)))
        .unwrap_or(0.0)
}

fn strip_fence_indent(line: &str, indent: usize) -> &str {
    let spaces = line.bytes().take(indent).take_while(|&b| b == b' ').count();
    &line[spaces..]
}

/// 围栏代码块的 `(语言, 内容)`（缩进代码返回 None，未闭合保留末行正文）。
pub(super) fn fenced_lang_body(src: &str) -> Option<(String, String)> {
    let (first, body) = src.split_once('\n').unwrap_or((src, ""));
    let (ch, run) = fence_opens(first)?;
    let head = first.trim_start_matches(' ');
    let indent = first.len() - head.len();
    let lang = head[run..]
        .split_whitespace()
        .next()
        .unwrap_or("")
        .split(',')
        .next()
        .unwrap_or("")
        .trim_matches(['{', '}'])
        .to_string();
    let trimmed = body.trim_end_matches(['\r', '\n']);
    let last = trimmed.rsplit('\n').next()?;
    let content = if fence_closes(last, ch, run) {
        &trimmed[..trimmed.len() - last.len()]
    } else {
        trimmed
    };
    let mut code = String::with_capacity(content.len());
    for line in content.split_inclusive('\n') {
        let line = strip_fence_indent(line, indent);
        if let Some(text) = line.strip_suffix("\r\n") {
            code.push_str(text);
            code.push('\n');
        } else {
            code.push_str(line);
        }
    }
    Some((lang, code))
}

/// 行间数学块源码：`$$ ... $$`（comrak 的 display math 块/单行段落）。
fn display_math_tex(src: &str) -> Option<String> {
    let t = src.trim();
    if t.len() > 4 && t.starts_with("$$") && t.ends_with("$$") {
        let inner = &t[2..t.len() - 2];
        if !inner.trim().is_empty() {
            return Some(inner.to_string());
        }
    }
    if t.len() > 4 && t.starts_with("\\[") && t.ends_with("\\]") {
        let inner = &t[2..t.len() - 2];
        if !inner.trim().is_empty() {
            return Some(inner.to_string());
        }
    }
    None
}

/// KaTeX 行间公式渲染后的内容高度估算（不含 `.md-math-display` 的 margin）。
/// 典型档位来自真实 Chrome 测量：普通 22.8、sqrt 25、frac 32.5、嵌套 frac 38、
/// pmatrix 每行 21.75、cases +10.5、aligned +5.5、\int 44.9、\sum 无上下限 29 / 有上下限 53.2。
fn math_content_height(tex: &str) -> f32 {
    let t = tex.trim();
    if t.is_empty() {
        return 0.0;
    }
    if let Some((env, rows)) = math_env(t) {
        let h = match env.as_str() {
            "pmatrix" | "bmatrix" | "vmatrix" | "Bmatrix" | "matrix" | "smallmatrix" => {
                21.75 * rows as f32
            }
            "cases" => 21.75 * rows as f32 + 10.5,
            "aligned" | "align" | "align*" | "gathered" | "split" => 21.75 * rows as f32 + 5.5,
            _ => 21.75 * rows as f32 + 5.0,
        };
        return h.max(22.8);
    }
    t.lines()
        .map(math_line_height)
        .fold(0.0f32, |a, b| if b > a { b } else { a })
}

fn math_line_height(line: &str) -> f32 {
    let s = line.trim();
    if s.is_empty() {
        return 0.0;
    }
    let mut h = 22.8f32;
    let n_frac =
        s.matches("\\frac").count() + s.matches("\\dfrac").count() + s.matches("\\tfrac").count();
    if n_frac > 0 || s.contains("\\binom") || s.contains("\\dbinom") || s.contains("\\tbinom") {
        h = h.max(if n_frac >= 2 { 38.0 } else { 32.5 });
    }
    if s.contains("\\sqrt") {
        h = h.max(25.0);
    }
    let sum_limits = s.contains("\\sum_")
        || s.contains("\\sum^")
        || s.contains("\\sum\\limits")
        || s.contains("\\prod_")
        || s.contains("\\prod^")
        || s.contains("\\prod\\limits");
    if s.contains("\\sum") || s.contains("\\prod") || s.contains("\\coprod") {
        h = h.max(if sum_limits { 53.2 } else { 29.0 });
    }
    if s.contains("\\lim") {
        h = h.max(if s.contains("\\lim_") || s.contains("\\lim^") {
            53.2
        } else {
            29.0
        });
    }
    if s.contains("\\int") || s.contains("\\oint") || s.contains("\\iint") || s.contains("\\iiint")
    {
        h = h.max(44.9);
    }
    if s.contains("\\overset")
        || s.contains("\\stackrel")
        || s.contains("\\overline")
        || s.contains("\\underline")
        || s.contains("\\widehat")
        || s.contains("\\widetilde")
    {
        h = h.max(30.0);
    }
    h
}

/// 找 `\begin{env}...\end{env}` 并数行数（`\\` 分隔；无环境返回 None）。
fn math_env(s: &str) -> Option<(String, u32)> {
    let begin = s.find("\\begin{")?;
    let name_start = begin + "\\begin{".len();
    let name_end = s[name_start..].find('}')? + name_start;
    let name = s[name_start..name_end].trim().to_string();
    let end_marker = format!("\\end{{{name}}}");
    let end = s.rfind(&end_marker).unwrap_or(s.len());
    let body = if name_end < end {
        &s[name_end + 1..end]
    } else {
        ""
    };
    let rows = body.matches("\\\\").count() as u32 + 1;
    Some((name, rows.max(1)))
}

fn mermaid_node_id(seg: &str) -> String {
    let t = seg.trim();
    let cut = t
        .find(['[', '(', '{', '<', ':', ';', '|'])
        .unwrap_or(t.len());
    let t = t[..cut].trim();
    t.split_whitespace()
        .next()
        .unwrap_or("")
        .trim_matches(|c: char| !c.is_alphanumeric() && c != '_' && c != '-')
        .to_string()
}

/// 解析 mermaid flowchart 的边（`A --> B` 等；只取节点 id，忽略标签/样式行）。
fn mermaid_edges(src: &str) -> Vec<(String, String)> {
    const ARROWS: [&str; 6] = ["-.->", "-->", "==>", "---", "<-->", "--"];
    let mut edges = Vec::new();
    for raw in src.lines() {
        for stmt in raw.split(';') {
            let mut line = stmt.trim();
            if line.is_empty() || line.starts_with("%%") {
                continue;
            }
            let lower = line.to_ascii_lowercase();
            if lower.starts_with("graph ") || lower.starts_with("flowchart ") {
                // 一行式 `graph TD; A-->B; B-->C`：分号已拆句，这里去掉 graph + direction 前缀。
                let mut parts = line.splitn(3, char::is_whitespace);
                let _ = parts.next();
                let _dir = parts.next();
                line = parts.next().unwrap_or("").trim();
                if line.is_empty() {
                    continue;
                }
            } else if lower.starts_with("subgraph")
                || lower == "end"
                || lower.starts_with("classdef")
                || lower.starts_with("class ")
                || lower.starts_with("style ")
                || lower.starts_with("click ")
                || lower.starts_with("linkstyle")
                || lower.starts_with("direction")
            {
                continue;
            }
            let mut segs: Vec<String> = Vec::new();
            let mut cur = String::new();
            let mut i = 0usize;
            while i < line.len() {
                let mut matched = false;
                for a in ARROWS {
                    if line[i..].starts_with(a) {
                        segs.push(cur.trim().to_string());
                        cur.clear();
                        i += a.len();
                        matched = true;
                        break;
                    }
                }
                if matched {
                    continue;
                }
                let ch = line[i..].chars().next().unwrap();
                cur.push(ch);
                i += ch.len_utf8();
            }
            if segs.is_empty() {
                continue;
            }
            segs.push(cur.trim().to_string());
            for w in segs.windows(2) {
                let a = mermaid_node_id(&w[0]);
                let b = mermaid_node_id(&w[1]);
                if !a.is_empty() && !b.is_empty() {
                    edges.push((a, b));
                }
            }
        }
    }
    edges
}

fn mermaid_levels(edges: &[(String, String)]) -> u32 {
    if edges.is_empty() {
        return 1;
    }
    fn depth(
        n: &str,
        edges: &[(String, String)],
        visiting: &mut Vec<String>,
        memo: &mut std::collections::HashMap<String, u32>,
    ) -> u32 {
        if let Some(v) = memo.get(n) {
            return *v;
        }
        if visiting.iter().any(|x| x == n) {
            return 1;
        }
        visiting.push(n.to_string());
        let mut d = 1u32;
        for (a, b) in edges {
            if b == n {
                d = d.max(1 + depth(a, edges, visiting, memo));
            }
        }
        visiting.pop();
        memo.insert(n.to_string(), d);
        d
    }
    let mut nodes: Vec<String> = Vec::new();
    for (a, b) in edges {
        if !nodes.contains(a) {
            nodes.push(a.clone());
        }
        if !nodes.contains(b) {
            nodes.push(b.clone());
        }
    }
    let mut memo = std::collections::HashMap::new();
    let mut best = 1u32;
    for n in &nodes {
        let mut visiting = Vec::new();
        best = best.max(depth(n, edges, &mut visiting, &mut memo));
    }
    best
}

/// mermaid 渲染后的内容高度估算（不含 `.md-mermaid` 的 margin-bottom）。
/// 实测：flowchart TD/TB `content = 88*最长链层数 - 17`（单节点 71、2 层 159、3 层 247、4 层 335）；
/// LR/RL 单行 71；sequence 每消息 54 + 234；classDiagram 143。未知类型给 160 保守占位。
fn mermaid_content_height(src: &str) -> f32 {
    let text = src.trim();
    if text.is_empty() {
        return 0.0;
    }
    let first = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("%%"))
        .unwrap_or("");
    let lower = first.to_ascii_lowercase();
    if lower.starts_with("sequencediagram") {
        let msgs = text
            .lines()
            .filter(|l| {
                let t = l.trim();
                !t.is_empty() && !t.starts_with("%%") && (t.contains("->") || t.contains("-->>"))
            })
            .count() as f32;
        return 234.0 + 54.0 * msgs;
    }
    if lower.starts_with("classdiagram") {
        return 143.0;
    }
    if lower.starts_with("graph") || lower.starts_with("flowchart") {
        let mut parts = lower.split_whitespace();
        let _ = parts.next();
        let dir = parts.next().unwrap_or("td").trim_end_matches(';');
        if dir == "lr" || dir == "rl" {
            return 71.0;
        }
        let edges = mermaid_edges(text);
        let levels = mermaid_levels(&edges);
        return 88.0 * levels as f32 - 17.0;
    }
    160.0
}

#[derive(Default, Clone, Copy, Debug)]
struct HeavyInfo {
    kind: u8,
    content_h: f32,
}

/// 重元素识别：KaTeX 行间公式（块级/单行段落）与 mermaid 围栏。
fn heavy_info(src: &str, kind: BlockKind) -> HeavyInfo {
    match kind {
        BlockKind::CodeBlock => {
            let Some((lang, body)) = fenced_lang_body(src) else {
                return HeavyInfo::default();
            };
            if body.trim().is_empty() {
                return HeavyInfo::default();
            }
            match lang.to_ascii_lowercase().as_str() {
                "math" | "katex" => HeavyInfo {
                    kind: 1,
                    content_h: math_content_height(&body),
                },
                "mermaid" => HeavyInfo {
                    kind: 2,
                    content_h: mermaid_content_height(&body),
                },
                _ => HeavyInfo::default(),
            }
        }
        BlockKind::Other | BlockKind::Paragraph => match display_math_tex(src) {
            Some(tex) => HeavyInfo {
                kind: if kind == BlockKind::Paragraph { 3 } else { 1 },
                content_h: math_content_height(&tex),
            },
            None => HeavyInfo::default(),
        },
        _ => HeavyInfo::default(),
    }
}

/// 表尾（最后一个表格行 / `</table>` 之后）仅由空白分隔的 `mo-cols` 注释 → 列宽（最后一次为准）。
fn trailing_col_widths(tail: &str) -> Option<Vec<f32>> {
    let b = tail.as_bytes();
    let mut i = 0usize;
    let mut values: Option<Vec<f32>> = None;
    loop {
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= b.len() {
            break;
        }
        if !tail[i..].starts_with("<!--") {
            return None;
        }
        let rel = tail[i + 4..].find("-->")?;
        let end = i + 4 + rel + 3;
        let comment = &tail[i..end];
        if !is_mo_cols_comment(comment) {
            return None;
        }
        let inner = comment
            .trim()
            .strip_prefix("<!--")
            .and_then(|s| s.strip_suffix("-->"))
            .unwrap_or("")
            .trim();
        let vals = inner.strip_prefix("mo-cols:")?;
        values = Some(
            vals.split(',')
                .filter_map(|x| x.trim().parse::<f32>().ok())
                .collect(),
        );
        i = end;
    }
    values
}

/// Markdown 表尾起点：最后一个含 `|` 的非注释源码行之后。
fn markdown_tail_start(src: &str) -> Option<usize> {
    let mut off = 0usize;
    let mut last = None;
    for line in src.split_inclusive('\n') {
        let t = line.trim();
        if !t.is_empty() && t.contains('|') && !t.starts_with("<!--") {
            last = Some(off + line.len());
        }
        off += line.len();
    }
    last
}

/// HTML `<colgroup><col width=… / style="width:…"></colgroup>` → 列宽（px；0 = auto）。
fn html_colgroup_widths(src: &str, from: usize, to: usize, cols: usize) -> Option<Vec<f32>> {
    let seg = &src[from..to];
    let cg = find_ci(seg, "<colgroup")?;
    let cg_end = find_tag_end(seg, cg)?;
    let close = find_ci(&seg[cg_end..], "</colgroup")? + cg_end;
    let inner = &seg[cg_end..close];
    let mut out = Vec::new();
    let mut i = 0usize;
    while let Some(pos) = find_ci(&inner[i..], "<col") {
        let at = i + pos;
        let after = inner.as_bytes().get(at + 4).copied();
        if !matches!(
            after,
            None | Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>')
        ) {
            i = at + 4;
            continue;
        }
        let Some(end) = find_tag_end(inner, at) else {
            break;
        };
        let tag = &inner[at..end];
        let w = tag_attr(tag, "width")
            .and_then(|v| px_value(&v))
            .or_else(|| style_px(tag, "width"));
        out.push(w.unwrap_or(0.0));
        i = end;
    }
    if out.is_empty() {
        return None;
    }
    out.resize(cols, 0.0);
    out.truncate(cols);
    Some(out)
}

/// Quote / Alert 的直接子块（按渲染顺序）：段落 chars / 代码块 lines / 列表 items+loose。
fn quote_flow_blocks(src: &str) -> Vec<FlowBlockMeta> {
    let mut opts = super::options();
    opts.parse.leave_footnote_definitions = true;
    let arena = Arena::new();
    let root = parse_document(&arena, src, &opts);
    let mut out = Vec::new();
    for top in root.children() {
        for child in top.children() {
            let d = child.data.borrow();
            match &d.value {
                NodeValue::Paragraph => out.push(FlowBlockMeta {
                    kind: 0,
                    chars: node_visible_chars(child),
                    ..Default::default()
                }),
                NodeValue::CodeBlock(cb) => out.push(FlowBlockMeta {
                    kind: 1,
                    lines: cb.literal.lines().count() as u32,
                    ..Default::default()
                }),
                NodeValue::List(l) => {
                    let mut items = Vec::new();
                    for li in child.children() {
                        items.push(list_item_meta(li));
                    }
                    out.push(FlowBlockMeta {
                        kind: 2,
                        loose: !l.tight,
                        items,
                        ..Default::default()
                    });
                }
                _ => out.push(FlowBlockMeta {
                    kind: 0,
                    chars: node_visible_chars(child),
                    ..Default::default()
                }),
            }
        }
    }
    out
}

/// 代码块源码是不是围栏块；是则返回 `Some(是否闭合)`。
///
/// 前导缩进 ≤ 3 列才算围栏（4 列/制表符是缩进代码块，哪怕内容以 ```` ``` ```` 开头）；
/// 末行是同字符、长度不短于开围栏且后面只有空白的围栏才算闭合。
pub(super) fn fence_state(src: &str) -> Option<bool> {
    let (first, body) = src.split_once('\n').unwrap_or((src, ""));
    let (ch, run) = fence_opens(first)?;
    let last = body.trim_end_matches(['\r', '\n']).rsplit('\n').next()?;
    Some(fence_closes(last, ch, run))
}

/// 节点结构签名：**只含语义，不含位置**。
/// 用于「单块重解析 == 整篇解析」的一致性断言（md-bench 结论的自动化版）。
#[cfg(test)]
fn sig<'a>(node: &'a AstNode<'a>, out: &mut String) {
    for c in node.children() {
        let v = &c.data.borrow().value;
        out.push_str(&tag(v));
        out.push('\u{1}');
        sig(c, out);
    }
}

#[cfg(test)]
fn tag(v: &NodeValue) -> String {
    match v {
        NodeValue::Text(s) => format!("Text({})", s),
        NodeValue::Code(c) => format!("Code({})", c.literal),
        NodeValue::CodeBlock(cb) => format!("CodeBlock({})", cb.literal),
        NodeValue::HtmlBlock(hb) => format!("HtmlBlock({})", hb.literal),
        NodeValue::HtmlInline(h) => format!("HtmlInline({})", h),
        NodeValue::Heading(h) => format!("Heading({})", h.level),
        NodeValue::List(l) => format!("List({:?})", l.list_type),
        NodeValue::Item(l) => format!("Item({:?})", l.list_type),
        NodeValue::Link(l) => format!("Link({},{})", l.url, l.title),
        NodeValue::Image(l) => format!("Image({},{})", l.url, l.title),
        NodeValue::TaskItem(t) => format!("TaskItem({:?})", t.symbol),
        NodeValue::Paragraph => "Paragraph".into(),
        NodeValue::BlockQuote => "BlockQuote".into(),
        NodeValue::ThematicBreak(_) => "ThematicBreak".into(),
        NodeValue::Table(_) => "Table".into(),
        NodeValue::TableRow(_) => "TableRow".into(),
        NodeValue::TableCell => "TableCell".into(),
        NodeValue::SoftBreak => "SoftBreak".into(),
        NodeValue::LineBreak => "LineBreak".into(),
        NodeValue::Emph(_) => "Emph".into(),
        NodeValue::Strong(_) => "Strong".into(),
        NodeValue::Strikethrough(_) => "Strikethrough".into(),
        NodeValue::FootnoteDefinition(nfd) => format!("FootnoteDefinition({})", nfd.name),
        NodeValue::FootnoteReference(nfr) => format!("FootnoteReference({})", nfr.name),
        _ => "Other".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::defs::DocDefs;
    use crate::doc::render::render_block;

    #[test]
    fn 快速正文估算与完整扫描一致() {
        for token in [
            "**粗体**",
            "*",
            "![图](p)",
            "\\*",
            "&amp;",
            "<br>",
            "a_b",
            "~~删除~~",
            "\r\n",
            "`x`",
            "😀",
        ] {
            let s = format!("{}{}{}", "中英 ".repeat(50), token, "文".repeat(100));
            assert_eq!(
                paragraph_visible(&s, s.chars().count() as u32),
                estimate_inline_visible(&s)
            );
        }
    }

    #[test]
    fn 独立技术块与完整解析边界一致() {
        let mixed = "## 山水与城市\n\n| 站点 | 距离 |\n| --- | --- |\n| 渡口 | 3 km |\n\n![地图](map.svg)\n\n$$\nE = mc^2\n$$\n\n```js\nconst 城市 = [1, 2]\n```\n\n```mermaid\nflowchart LR\nA --> B\n```\n\n中文 **正文**\n\n".repeat(400);
        let keys = |blocks: Vec<Block>| {
            blocks
                .into_iter()
                .map(|b| (b.kind, b.start_line, b.end_line, b.start_byte, b.end_byte))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            keys(independent_blocks(&mixed).unwrap()),
            keys(finish_blocks(&mixed, ast_info(&mixed)).0)
        );
        for tail in [
            "- 列表",
            "<div>\n\n正文",
            "[x]: /a",
            "[^b]: footnote",
            "~~~\n代码\n\n未闭合",
            "> 引用",
            "$$\n未闭合",
        ] {
            assert!(
                independent_blocks(&format!("{mixed}{tail}")).is_none(),
                "{tail}"
            );
        }
    }

    #[test]
    fn prose_index_matches_full_parser() {
        let lines = [
            "",
            "中文 **加粗** 和 English。",
            "行尾  ",
            "line\t字",
            "## 标题 ###",
            "# ",
            "### 题目  ",
            "😀[a](b)",
            "é",
            "　",
            "中 | 文",
            "a\\",
            "正文 [^a]",
            "a *b*",
            "![题图](a.png)",
        ];
        for a in lines {
            for b in lines {
                for end in ["", "\n", "\n\n"] {
                    let lf = format!("{a}\n{b}{end}");
                    for text in [lf.replace('\n', "\r\n"), lf] {
                        let simple = prose_blocks(&text).unwrap();
                        let full = finish_blocks(&text, ast_info(&text)).0;
                        let key = |b: &Block| {
                            (b.kind, b.start_byte, b.end_byte, b.start_line, b.end_line)
                        };
                        assert_eq!(
                            simple.iter().map(key).collect::<Vec<_>>(),
                            full.iter().map(key).collect::<Vec<_>>(),
                            "{text:?}"
                        );
                    }
                }
            }
        }
        for s in [
            "---\na: x\n---",
            "正文\n---",
            "a\n| -- |",
            " [x]: https://example.org",
            "~~~",
            "1. item",
            "a\n\n> b",
            "a\n\n    hello",
            "a\0b",
            "<div>",
            "[^a]: test",
        ] {
            assert!(prose_blocks(s).is_none(), "{s:?}");
        }
    }

    const SAMPLE: &str = "\
# 一级标题

正文段落，包含 **粗体**、*斜体*、`行内代码` 与 [链接](https://example.com)。

## 二级标题

> 引用块
> 第二行

- 列表项一
- 列表项二

1. 有序项

```rust
fn main() {
    println!(\"hi\");
}
```

| 列 A | 列 B |
| --- | --- |
| 1 | 2 |

---

![图片](img.png)

<div>原始 HTML</div>
";

    fn index_of(src: &str) -> (Document, BlockIndex) {
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        (doc, idx)
    }

    #[test]
    fn 块区间单调递增且不重叠() {
        let (_doc, idx) = index_of(SAMPLE);
        assert!(idx.len() >= 10, "块数太少：{}", idx.len());
        for w in idx.blocks.windows(2) {
            assert!(
                w[0].end_byte <= w[1].start_byte,
                "块区间重叠：{:?} 与 {:?}",
                w[0],
                w[1]
            );
            assert!(
                w[0].end_line < w[1].start_line,
                "块行区间重叠：{:?} 与 {:?}",
                w[0],
                w[1]
            );
        }
    }

    /// 块区间必须**不重叠**——`blocks_around` 靠这个前提挑块，
    /// 一旦重叠就挑错 → 窗口重索引把索引写坏 → 编辑崩（CI 上真炸过）。
    #[test]
    fn 畸形定义行不会跟段落重叠() {
        // 目标里有空白 → comrak 不认它是定义（是段落）→ 我们也不能认。
        let src = "   [c]: http://example.[g]: http://xom/c\n\n正文\n";
        let (_doc, idx) = index_of(src);
        for w in idx.blocks.windows(2) {
            assert!(
                w[0].end_byte <= w[1].start_byte,
                "块区间重叠：{:?} 与 {:?}",
                w[0],
                w[1]
            );
        }
    }

    /// 脚注定义的范围要**以 comrak 为准**：它后面的标题不能被并进脚注块。
    ///
    /// 自己按"到下一个空行为止"猜范围 → 会把标题/列表吞进脚注块
    /// → 块区间重叠 → `blocks_around` 挑错块 → 窗口重索引把索引写坏 → 编辑崩。
    #[test]
    fn 脚注定义后面的标题不并进脚注块() {
        let src = "[^f]: 脚注内容\n# 标题\n\n正文\n";
        let (_doc, idx) = index_of(src);
        for w in idx.blocks.windows(2) {
            assert!(
                w[0].end_byte <= w[1].start_byte,
                "块区间重叠：{:?} 与 {:?}",
                w[0],
                w[1]
            );
        }
        assert!(
            idx.blocks.iter().any(|b| b.kind == BlockKind::Heading(1)),
            "标题没单独成块：{:?}",
            idx.blocks
        );
    }

    /// 缩进代码块的块源码必须**含缩进**。
    ///
    /// 少了缩进 → 单独解析这一块就不是代码块了（渲染成段落），
    /// 窗口重解析时也会跟整篇对不上（块结构必须是文本的函数）。
    #[test]
    fn 缩进代码块的源码含缩进() {
        let src = "    缩进的代码\n\n正文\n";
        let (doc, idx) = index_of(src);
        let code = idx
            .blocks
            .iter()
            .find(|b| b.kind == BlockKind::CodeBlock)
            .expect("没有代码块");
        assert_eq!(code.start_byte, 0, "起点要拉回行首");
        assert_eq!(code.source(&doc), "    缩进的代码");
    }

    #[test]
    fn 块类型识别正确() {
        let (_doc, idx) = index_of(SAMPLE);
        let kinds: Vec<BlockKind> = idx.blocks.iter().map(|b| b.kind).collect();
        assert_eq!(kinds[0], BlockKind::Heading(1));
        assert_eq!(kinds[1], BlockKind::Paragraph);
        assert_eq!(kinds[2], BlockKind::Heading(2));
        assert_eq!(kinds[3], BlockKind::Quote);
        assert_eq!(kinds[4], BlockKind::List);
        assert_eq!(kinds[5], BlockKind::List); // 有序列表
        assert_eq!(kinds[6], BlockKind::CodeBlock);
        assert_eq!(kinds[7], BlockKind::Table);
        assert_eq!(kinds[8], BlockKind::ThematicBreak);
        assert_eq!(kinds[9], BlockKind::Paragraph); // 图片也是段落
        assert_eq!(kinds[10], BlockKind::HtmlBlock);
    }

    #[test]
    fn 切出的源码就是原文() {
        let (doc, idx) = index_of(SAMPLE);
        for b in &idx.blocks {
            let src = b.source(&doc);
            assert!(!src.is_empty(), "块 {:?} 切出来是空的", b);
            // 字节区间必须落在合法字符边界上
            assert!(doc.text().is_char_boundary(b.start_byte));
            assert!(doc.text().is_char_boundary(b.end_byte));
        }
        // 第一块是 "# 一级标题"
        assert_eq!(idx.blocks[0].source(&doc), "# 一级标题");
        // 代码块含围栏
        let code = idx.blocks[6].source(&doc);
        assert!(code.starts_with("```rust"), "代码块源码: {:?}", code);
        assert!(code.ends_with("```"), "代码块源码: {:?}", code);
    }

    #[test]
    fn 单块重解析与整篇解析结构一致() {
        // 这是 md-bench 结论（93.1% 一致）的自动化版：脚注关掉后应 100% 一致。
        let (doc, idx) = index_of(SAMPLE);
        let arena = Arena::new();
        let root = parse_document(&arena, doc.text(), &super::super::options());
        let full: Vec<String> = root
            .children()
            .map(|c| {
                let mut s = String::new();
                sig(c, &mut s);
                s
            })
            .collect();
        assert_eq!(idx.len(), full.len());

        for (i, b) in idx.blocks.iter().enumerate() {
            let block_src = b.source(&doc);
            let a2 = Arena::new();
            let r2 = parse_document(&a2, block_src, &super::super::options());
            let mut got = String::new();
            for c in r2.children() {
                sig(c, &mut got);
            }
            assert_eq!(
                got, full[i],
                "块 #{}（{:?}）单块解析与整篇解析结构不一致",
                i, block_src
            );
        }
    }

    #[test]
    #[allow(non_snake_case)]
    fn CRLF文件切块保留原始字节() {
        let src = SAMPLE.replace('\n', "\r\n");
        let (doc, idx) = index_of(&src);
        // 多行块里的换行符仍是 \r\n，没被改写成 \n
        let multi: Vec<&Block> = idx
            .blocks
            .iter()
            .filter(|b| b.end_line > b.start_line)
            .collect();
        assert!(!multi.is_empty(), "样本里应该有多行块");
        for b in &multi {
            let s = b.source(&doc);
            assert!(s.contains("\r\n"), "块 {:?} 的源码 {:?}", b, s);
            assert!(
                !s.replace("\r\n", "").contains('\n'),
                "块 {:?} 出现了裸 \\n：{:?}",
                b,
                s
            );
        }
        // 字节偏移按 CRLF 算，与原文切片严格吻合
        assert_eq!(
            &doc.text()[idx.blocks[0].start_byte..idx.blocks[0].end_byte],
            "# 一级标题"
        );
    }

    /// 跨版本 sourcepos 黄金数据：下面这张表是 **comrak 1.2.0** 的实测输出
    /// （md-bench/SRCCOL.txt）。本工程锁的是 1.1.0——如果两个版本的 sourcepos
    /// 语义有任何出入，这条断言会立刻炸掉，而不是等到虚拟化上线才发现偏移错位。
    #[test]
    fn sourcepos与comrak_1_2_0实测完全一致() {
        const GOLD: &str = "中文标题 **粗体** 测试\n第二行 `代码` 尾部\n\n- 列表项 **加粗**\n";
        // (节点类型, 起行列, 止行列)
        const EXPECT: &[(&str, usize, usize, usize, usize)] = &[
            ("Document", 1, 1, 4, 22),
            ("Paragraph", 1, 1, 2, 25),
            ("Text", 1, 1, 1, 13),
            ("Strong", 1, 14, 1, 23),
            ("Text", 1, 16, 1, 21),
            ("Text", 1, 24, 1, 30),
            ("SoftBreak", 1, 31, 1, 31),
            ("Text", 2, 1, 2, 10),
            ("Code", 2, 11, 2, 18),
            ("Text", 2, 19, 2, 25),
            ("List", 4, 1, 4, 22),
            ("Item", 4, 1, 4, 22),
            ("Paragraph", 4, 3, 4, 22),
            ("Text", 4, 3, 4, 12),
            ("Strong", 4, 13, 4, 22),
            ("Text", 4, 15, 4, 20),
        ];

        let arena = Arena::new();
        let root = parse_document(&arena, GOLD, &super::super::options());
        let mut got: Vec<(String, usize, usize, usize, usize)> = Vec::new();
        collect_pos(root, &mut got);

        assert_eq!(got.len(), EXPECT.len(), "节点数不一致：{:?}", got);
        for (g, e) in got.iter().zip(EXPECT.iter()) {
            assert_eq!(
                (g.0.as_str(), g.1, g.2, g.3, g.4),
                *e,
                "sourcepos 与 1.2.0 实测不一致"
            );
        }
    }

    /// 深度优先（前序）收集 (节点类型名, 起行, 起列, 止行, 止列)。
    fn collect_pos<'a>(node: &'a AstNode<'a>, out: &mut Vec<(String, usize, usize, usize, usize)>) {
        let ast = node.data.borrow();
        out.push((
            kind_name(&ast.value),
            ast.sourcepos.start.line,
            ast.sourcepos.start.column,
            ast.sourcepos.end.line,
            ast.sourcepos.end.column,
        ));
        for c in node.children() {
            collect_pos(c, out);
        }
    }

    fn kind_name(v: &NodeValue) -> String {
        match v {
            NodeValue::Document => "Document".into(),
            NodeValue::Paragraph => "Paragraph".into(),
            NodeValue::Text(_) => "Text".into(),
            NodeValue::Strong(_) => "Strong".into(),
            NodeValue::SoftBreak => "SoftBreak".into(),
            NodeValue::Code(_) => "Code".into(),
            NodeValue::List(_) => "List".into(),
            NodeValue::Item(_) => "Item".into(),
            _ => "Other".into(),
        }
    }

    /// 引用式链接定义行必须**单独成块**。
    ///
    /// comrak 会把定义行消费掉（不产生节点）→ 光靠 AST 它不属于任何块
    /// → 渲染视图里看不见、也改不了 → 手动补成独立的块。
    #[test]
    fn 引用定义行单独成块() {
        let src = "正文\n\n[doc]: https://example.com\n\n第二段\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 3, "块数不对：{:?}", idx);
        let def = idx
            .blocks
            .iter()
            .find(|b| b.kind == BlockKind::RefDef)
            .expect("定义行没有单独成块");
        assert_eq!(def.source(&doc), "[doc]: https://example.com");
        // 块区间不能重叠（重叠 → 编辑偏移会落到别的块里）
        for w in idx.blocks.windows(2) {
            assert!(
                w[0].end_byte <= w[1].start_byte,
                "块区间重叠：{:?} / {:?}",
                w[0],
                w[1]
            );
        }
    }

    /// 段落**中间**的 `[x]: url` 是段落的续行（CommonMark：定义不能打断段落）
    /// → 不能单独成块（否则与段落重叠 → 编辑偏移就废了）。
    #[test]
    fn 段落中间的定义行不算定义() {
        let src = "正文\n[doc]: https://example.com\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "不该拆成两个块");
        assert_eq!(
            idx.blocks[0].source(&doc),
            "正文\n[doc]: https://example.com"
        );
    }

    #[test]
    fn 空文档没有块() {
        let (_doc, idx) = index_of("");
        assert!(idx.is_empty());
        let (_doc, idx) = index_of("\n\n   \n");
        assert!(idx.is_empty());
    }

    /// 代码块的两个围栏行不渲染成代码行 → 高度估算必须扣掉。
    #[test]
    fn 代码块的行数扣掉围栏() {
        let src = "```rust\nfn main() {}\nlet x = 1;\n```\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let code = idx
            .blocks
            .iter()
            .find(|b| b.kind == BlockKind::CodeBlock)
            .expect("应该有代码块");
        assert_eq!(meta_of(&doc, code).lines, 2, "围栏不该算成代码行");

        // 缩进代码块没有围栏 → 行数照旧
        let src2 = "正文\n\n    indented code\n    more code\n";
        let doc2 = Document::new(src2);
        let idx2 = BlockIndex::build(&doc2);
        let code2 = idx2
            .blocks
            .iter()
            .find(|b| b.kind == BlockKind::CodeBlock)
            .expect("应该有缩进代码块");
        assert_eq!(meta_of(&doc2, code2).lines, 2, "缩进代码块没有围栏");
    }

    /// comrak 行为实测（M3.2 的设计前提）：
    /// 引用式链接的定义写在**引用的后面**，同一次解析里照样解析成链接。
    /// → 渲染单块时可以把定义拼在块后面一起解析，不用挪偏移。
    #[test]
    fn 引用定义写在引用后面也能解析() {
        let src = "看这个 [文档][doc]。\n\n[doc]: https://example.com\n";
        let arena = Arena::new();
        let root = parse_document(&arena, src, &super::super::options());
        let mut got = String::new();
        for c in root.children() {
            sig(c, &mut got);
        }
        assert!(
            got.contains("Link(https://example.com,)"),
            "没有解析成链接：{}",
            got
        );
    }

    /// comrak 行为实测（M3.1 的设计前提），四条：
    /// 1. 定义写在引用后面也能解析成脚注引用；
    /// 2. 编号按**引用出现顺序**，不是定义顺序；
    /// 3. 定义会被**挪到文档末尾**（渲染时变成文末的脚注区）；
    /// 4. 没有被引用的定义会被丢弃（渲染不出来）。
    ///
    /// 注意：工程默认**关掉**脚注（见 `options()`），这里单独打开来观察行为。
    #[test]
    fn 脚注的四个实测行为() {
        let mut opts = super::super::options();
        opts.extension.footnotes = true;
        let src = "甲[^b] 乙[^a]\n\n[^a]: A 的内容\n\n[^b]: B 的内容\n";
        let arena = Arena::new();
        let root = parse_document(&arena, src, &opts);

        // 1 + 2：引用被识别，编号按引用出现顺序（先出现的引用拿 1）。
        let mut refs: Vec<(String, u32)> = Vec::new();
        collect_footnote_refs(root, &mut refs);
        assert_eq!(
            refs,
            vec![("b".to_string(), 1), ("a".to_string(), 2)],
            "脚注编号应按引用出现顺序"
        );

        // 3：定义被挪到文档末尾，顺序也按编号。
        let tails: Vec<String> = root
            .children()
            .skip(1)
            .map(|c| {
                let ast = c.data.borrow();
                let mut t = String::new();
                sig(c, &mut t);
                let _ = &ast;
                t
            })
            .collect();
        assert_eq!(tails.len(), 2, "两个定义都该被挪到末尾：{:?}", tails);
        assert!(
            tails[0].contains("B 的内容") && tails[1].contains("A 的内容"),
            "末尾顺序应跟编号一致（B 先）：{:?}",
            tails
        );

        // 4：没人引用的定义会被丢掉
        let arena2 = Arena::new();
        let root2 = parse_document(&arena2, "[^x]: 只有定义没人引用\n", &opts);
        assert!(
            root2.children().count() == 0,
            "未引用的脚注定义不该留在文档里：{}",
            root2.children().count()
        );
    }

    /// 收集脚注引用的 (标签, 编号)。
    fn collect_footnote_refs<'a>(node: &'a AstNode<'a>, out: &mut Vec<(String, u32)>) {
        let ast = node.data.borrow();
        if let NodeValue::FootnoteReference(ref nfr) = ast.value {
            out.push((nfr.name.clone(), nfr.ix));
        }
        for c in node.children() {
            collect_footnote_refs(c, out);
        }
    }

    #[test]
    fn 切片解析的偏移相对切片起点() {
        // 窗口重索引依赖这个口径：切片的第一个块必须从 0 开始。
        let src = "第一段\n\n第二段\n\n第三段\n";
        let blocks = parse_slice(src);
        assert_eq!(blocks.len(), 3);
        assert_eq!(blocks[0].start_byte, 0);
        assert_eq!(blocks[0].start_line, 1);
        assert_eq!(blocks[1].start_byte, "第一段\n\n".len());
        assert_eq!(blocks[1].start_line, 3);
        assert_eq!(blocks[2].end_byte, src.len() - 1); // 块内容不含行尾换行
        assert_eq!(blocks[2].end_line, 5);
        // 切出来的源码与原文吻合
        assert_eq!(&src[blocks[1].start_byte..blocks[1].end_byte], "第二段");
    }

    /// callout（`> [!NOTE]`）必须**单独成块**，而且是 Alert 而不是 Other。
    ///
    /// comrak 的 `alerts` 扩展把它解析成**顶层**节点（不是 BlockQuote）
    /// → `kind_of` 少一个分支就会落到 `Other` → 前端按别的块估高 → 滚动条长度错。
    #[test]
    fn callout单独成块且类型正确() {
        let src = "> [!NOTE]\n> 这是提示内容\n\n普通段落\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 2, "块数不对：{:?}", idx);
        let alert = idx
            .blocks
            .iter()
            .find(|b| b.kind == BlockKind::Alert)
            .expect("callout 没有单独成块");
        assert_eq!(alert.source(&doc), "> [!NOTE]\n> 这是提示内容");
        // 标记行不算正文行（高度估算用）
        assert_eq!(meta_of(&doc, alert).lines, 1);
        // 块区间不能与后面的段落重叠
        assert!(idx.blocks[0].end_byte <= idx.blocks[1].start_byte);
    }

    /// 前端的 KIND 表必须与 Rust 侧**逐项一致**。
    ///
    /// 两边不一致 = 高度估算走错分支 = 滚动条长度错（虚拟化最大的坑）。
    /// 这里直接读前端的源码比对，改了一边忘了另一边就会立刻炸。
    #[test]
    fn 前端KIND表与Rust一致() {
        let ts = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/src/virtual.ts"),
        )
        .expect("读不到 web/src/virtual.ts");
        for (name, code) in [
            ("PARAGRAPH", kind::PARAGRAPH),
            ("H1", kind::H1),
            ("H2", kind::H2),
            ("H3", kind::H3),
            ("H4", kind::H4),
            ("CODE", kind::CODE),
            ("HTML", kind::HTML),
            ("LIST", kind::LIST),
            ("QUOTE", kind::QUOTE),
            ("RULE", kind::RULE),
            ("TABLE", kind::TABLE),
            ("OTHER", kind::OTHER),
            ("REFDEF", kind::REFDEF),
            ("ALERT", kind::ALERT),
        ] {
            let needle = format!("{name}: {code},");
            assert!(ts.contains(&needle), "前端 KIND 表里没有 {needle}");
        }
    }

    /// UX-02：紧跟 Table 的纯 `mo-cols` 列宽注释并入 Table 块源码
    /// （块数不增、kind 仍 Table、source 含注释、渲染 table+注释、无幽灵 HtmlBlock）。
    #[test]
    fn mo_cols注释并入表格块() {
        let tables = [
            "| a | b |\n| --- | --- |\n| 1 | 2 |\n<!-- mo-cols: 180,0 -->",
            "| a | b |\n| --- | --- |\n| 1 | 2 |\n<!-- mo-cols: 180,0 -->\n",
            "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n<!-- mo-cols: 180,0 -->\n",
            "| a | b |\r\n| --- | --- |\r\n| 1 | 2 |\r\n<!-- mo-cols: 180,0 -->\r\n",
        ];
        for src in tables {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            assert_eq!(
                idx.len(),
                1,
                "{src:?} 应只有 1 个 Table 块：{:?}",
                idx.blocks
            );
            let b = idx.blocks[0];
            assert_eq!(b.kind, BlockKind::Table, "{src:?}");
            assert_eq!(b.start_byte, 0, "{src:?}");
            assert_eq!(
                b.end_byte,
                src.trim_end_matches(['\r', '\n']).len(),
                "{src:?}"
            );
            let block_src = b.source(&doc);
            assert!(
                block_src.contains("<!-- mo-cols: 180,0 -->"),
                "{src:?} 块源码要含注释：{block_src:?}"
            );
            assert!(block_src.contains("| 1 | 2 |"), "{src:?}: {block_src:?}");
            assert_eq!(meta_of(&doc, &b).kind, kind::TABLE, "{src:?}");
            let html = render_block(&doc, &b, &DocDefs::scan(src));
            assert!(html.contains("<table"), "{src:?} 渲染缺 table：{html}");
            assert!(
                html.contains("<!-- mo-cols: 180,0 -->"),
                "{src:?} 渲染缺注释：{html}"
            );
            assert!(!html.contains("data-sourcepos"), "{src:?}: {html}");
            assert!(
                html.contains("data-src=\"0:"),
                "{src:?} data-src 不对：{html}"
            );
        }
    }

    /// UX-02 边界：其它 HTML 注释块 / 无表格的 mo-cols 注释不并块。
    #[test]
    fn 其他HTML注释不并入表格块() {
        let src = "| a | b |\n| --- | --- |\n<!-- 普通注释 -->\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(
            idx.len(),
            2,
            "普通注释仍应是独立 HtmlBlock：{:?}",
            idx.blocks
        );
        assert_eq!(idx.blocks[1].kind, BlockKind::HtmlBlock);
        assert_eq!(
            idx.blocks[1].source(&doc),
            "<!-- 普通注释 -->",
            "普通注释不能被吞进表格"
        );

        let src = "<!-- mo-cols: 180,0 -->\n\n正文\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.blocks[0].kind, BlockKind::HtmlBlock, "无表格时不并块");
        assert_eq!(idx.blocks[1].kind, BlockKind::Paragraph);

        // 注释和表格之间隔了正文 → 不并
        let src = "| a | b |\n| --- | --- |\n\n段落\n\n<!-- mo-cols: 180,0 -->\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 3, "{:?}", idx.blocks);
        assert_eq!(idx.blocks[2].kind, BlockKind::HtmlBlock);
    }

    /// 缩进 1–3 格的围栏仍是合法围栏：行数只扣开/闭两行（不是 3 行）。
    #[test]
    fn 缩进围栏的行数正确() {
        for src in [
            "  ```rust\nfn main() {}\n  ```\n",
            "   ~~~\ncode\n   ~~~\n",
            "   ```\ncode\n   ```\n",
        ] {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            let code = idx
                .blocks
                .iter()
                .find(|b| b.kind == BlockKind::CodeBlock)
                .expect("应该有代码块");
            assert_eq!(meta_of(&doc, code).lines, 1, "{src:?}");
        }

        // 未闭合围栏只有开围栏一行要扣（内容行保留）
        let doc = Document::new(" ```\nunclosed\n");
        let idx = BlockIndex::build(&doc);
        let code = idx
            .blocks
            .iter()
            .find(|b| b.kind == BlockKind::CodeBlock)
            .unwrap();
        assert_eq!(meta_of(&doc, code).lines, 1);

        // 4 列缩进（空格或 tab）是缩进代码块，哪怕内容以围栏记号开头也不能扣围栏行
        for src in ["    ```rust\n", "\t```rust\n", "    ~~~\n"] {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            let code = idx
                .blocks
                .iter()
                .find(|b| b.kind == BlockKind::CodeBlock)
                .unwrap();
            assert_eq!(meta_of(&doc, code).lines, 1, "{src:?}");
        }

        // 4 反引号 opener 里的一行 ``` 不是闭合围栏 → 内容行不能丢
        let doc = Document::new("````\n```\n");
        let idx = BlockIndex::build(&doc);
        let code = idx
            .blocks
            .iter()
            .find(|b| b.kind == BlockKind::CodeBlock)
            .unwrap();
        assert_eq!(meta_of(&doc, code).lines, 1, "内容行 ``` 不是闭合围栏");
    }

    #[test]
    fn editable_blank_paragraphs_respect_line_boundaries() {
        for (src, offsets) in [
            ("甲\n\n乙", vec![]),
            ("甲\n\n\n乙", vec![]),
            ("甲\n\n\n\n乙", vec![2]),
            ("甲\r\n\r\n\r\n\r\n乙", vec![4]),
            ("甲\n\n\n\n\r\n\r\n乙", vec![4, 6]),
            ("\n\n乙", vec![2]),
        ] {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            let b = idx.blocks.last().unwrap();
            assert_eq!(b.blank_offsets(&doc), offsets, "{src:?}");
        }
    }

    #[test]
    fn visible_table_count_is_independent_of_layout_width() {
        let doc = Document::new("| **环节** | 状态 |\n|---|---|\n| 打样 | 完成 |");
        let idx = BlockIndex::build(&doc);
        let meta = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(meta.table_chars, Some(8));
        assert_eq!(meta.max_cell_chars, 2);
    }

    /// 估算专用字段：est_chars 去 Markdown 标记 / 长 URL / 图片 / HTML 标签，
    /// 实体与转义按 1 字符；chars 保留原始语义。
    #[test]
    fn 估算可见字符去掉标记链接图片() {
        let src = "见 [链接](https://example.com/a/very/long/path/that/wraps/forever) 尾巴";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.est_chars, "见 链接 尾巴".chars().count() as u32);
        assert!(
            m.chars > 50 && m.est_chars < 10,
            "长 URL 段落：chars={} est_chars={}",
            m.chars,
            m.est_chars
        );

        let src = "前文 ![示例图片](https://example.com/a/very/long/image.png) 后文";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(
            m.est_chars,
            "前文  后文".chars().count() as u32,
            "图片 alt+URL 都不算"
        );

        let cases: &[(&str, &str)] = &[
            ("A &copy; B", "A © B"),
            ("a\\*b", "a*b"),
            ("&#169;", "©"),
            ("`code_x_y` 与 a_b_c", "code_x_y 与 a_b_c"),
            ("**粗体** and *em*", "粗体 and em"),
            ("<span>HTML</span> 标题", "HTML 标题"),
            ("[文字][doc]", "文字"),
        ];
        for &(src, visible) in cases {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            let m = meta_of(&doc, &idx.blocks[0]);
            assert_eq!(
                m.est_chars,
                visible.chars().count() as u32,
                "src={src:?} visible={visible:?}"
            );
        }

        // HTML 块：标签/注释不算，标签之间文字算
        let src = "<div class=\"very-long-class-name\">你好 &copy; 世界</div>\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::HTML);
        assert_eq!(m.est_chars, "你好 © 世界".chars().count() as u32);
    }

    /// 估算：List / Quote / Alert / Code 的可见字符、列表项数与深度。
    #[test]
    fn 估算列表引用Alert与代码块() {
        let src = "- [ ] 任务一\n- [x] 任务二\n  - 嵌套";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::LIST);
        assert_eq!(m.list_items, 3, "含任务项：{m:?}");
        assert_eq!(m.list_depth, 2, "{m:?}");
        assert_eq!(
            m.est_chars,
            "任务一\n任务二\n嵌套".chars().count() as u32,
            "列表前缀 / checkbox 去掉：{m:?}"
        );

        let src = "> 引用\n> 第二行";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.est_chars, "引用\n第二行".chars().count() as u32);
        assert_eq!((m.list_items, m.list_depth), (0, 0));

        let src = "> [!NOTE]\n> 提示内容";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::ALERT);
        assert_eq!(
            m.est_chars,
            "提示内容".chars().count() as u32,
            "不含 [!NOTE]"
        );

        let src = "```rust\nlet x = 1;\n```";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::CODE);
        assert_eq!(
            m.est_chars,
            "let x = 1;".chars().count() as u32,
            "围栏行不算"
        );

        let src = "    indented\n    more";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::CODE);
        assert_eq!(
            m.est_chars,
            "indentedmore".chars().count() as u32,
            "缩进去掉"
        );
    }

    /// 列表/表格元数据字段 + serde 字段名（前端按 snake_case 读取）。
    #[test]
    fn 列表与表格元数据字段() {
        let src = "- 一\n  - 二\n    - 三\n- [x] 四";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!((m.list_items, m.list_depth), (4, 3), "{m:?}");

        let src = "| a | b |\n| --- | --- |\n| 长文本 | x |";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!((m.table_cols, m.max_cell_chars), (2, 3), "{m:?}");
        assert_eq!(m.est_chars, 3, "Table 的 est_chars 取最大单元格");

        // 带 mo-cols 注释的合并表格：列数 / 单元格字符不受注释影响
        let src = "| a | b |\n| --- | --- |\n| [链接](https://example.com/very/long) | x |\n<!-- mo-cols: 180,0 -->";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.table_cols, 2);
        assert_eq!(m.max_cell_chars, 2, "链接只算可见文字：{m:?}");
        assert_eq!(m.est_chars, 2);

        // 非 List / Table 字段为 0
        let doc = Document::new("正文\n\n> 引用\n");
        let idx = BlockIndex::build(&doc);
        for b in &idx.blocks {
            let m = meta_of(&doc, b);
            assert_eq!(
                (m.list_items, m.list_depth, m.table_cols, m.max_cell_chars),
                (0, 0, 0, 0),
                "{m:?}"
            );
        }

        // serde 输出字段名（snake_case，原样进前端）
        let json = serde_json::to_string(&m).unwrap();
        for k in [
            "est_chars",
            "list_items",
            "list_depth",
            "table_cols",
            "max_cell_chars",
        ] {
            assert!(
                json.contains(&format!("\"{k}\":")),
                "serde 输出缺 {k}: {json}"
            );
        }
    }

    /// UX2-04：`<details>` / `<div>` 等容器含空行时合并为单个 HtmlBlock；
    /// 渲染仍是一个完整容器（正文在闭标签内），根有 data-src、无 data-sourcepos；
    /// `</details>` 不再成为幽灵块。
    #[test]
    fn details与div含空行合并为单个HTML块() {
        let cases = [
            (
                "<details>\n<summary>标题</summary>\n\n内容一段\n\n</details>",
                "<p",
                "</details>",
            ),
            (
                "<details open>\n<summary>S</summary>\n\n- a\n- b\n\n</details>",
                "<ul",
                "</details>",
            ),
            ("<div>\n\n段落 **粗**\n\n</div>", "<p", "</div>"),
        ];
        for (src, body_tag, close_tag) in cases {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            assert_eq!(idx.len(), 1, "{src:?} 应合并为 1 块：{:?}", idx.blocks);
            let b = idx.blocks[0];
            assert_eq!(b.kind, BlockKind::HtmlBlock, "{src:?}");
            assert_eq!(b.start_byte, 0);
            assert_eq!(b.end_byte, src.len());
            assert_eq!(b.source(&doc), src);
            assert_eq!(b.start_line, 1, "{src:?}");
            assert_eq!(b.end_line, src.lines().count(), "{src:?} 行号按文本算");
            let html = render_block(&doc, &b, &DocDefs::scan(src));
            assert!(!html.contains("data-sourcepos"), "{src:?}: {html}");
            assert!(
                html.contains("data-src=\"0:"),
                "{src:?} 根缺 data-src：{html}"
            );
            assert!(
                !html.contains("md-html-block"),
                "{src:?} 单根容器不该被包 div：{html}"
            );
            let close = html.find(close_tag).expect("缺闭标签");
            let body = html
                .find(body_tag)
                .unwrap_or_else(|| panic!("缺正文 {body_tag}: {html}"));
            assert!(body < close, "{src:?} 正文应在闭标签内：{html}");
            assert_eq!(
                html.matches(close_tag).count(),
                1,
                "{src:?} 只应有一个闭标签：{html}"
            );
            // 块表里没有 `</details>` / `</div>` 幽灵块
            assert!(
                idx.blocks
                    .iter()
                    .all(|b| !matches!(b.source(&doc).trim(), "</details>" | "</div>")),
                "{:?}",
                idx.blocks
            );
        }
        // `<details open>` 属性保留
        let src = "<details open>\n<summary>S</summary>\n\n- a\n\n</details>";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let html = render_block(&doc, &idx.blocks[0], &DocDefs::scan(src));
        assert!(
            html.contains("<details data-src=\"0:") && html.contains("open>"),
            "{html}"
        );
        assert!(
            html.contains("<li") && html.contains("</details>"),
            "{html}"
        );
    }

    /// 嵌套同名容器、注释 / 引号属性里的闭标签、围栏代码里的 `</details>` 都不误闭；
    /// 后面的段落仍独立成块（不会被容器吞掉）。
    #[test]
    fn 嵌套容器与围栏内闭标签不误闭() {
        let nested = "<details>\n<summary>外</summary>\n\n<details>\n<summary>内</summary>\n\n内文\n\n</details>\n\n外文\n\n</details>\n\n后文\n";
        let tail_at = nested.find("\n\n后文\n").unwrap();
        let doc = Document::new(nested);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 2, "{:?}", idx.blocks);
        assert_eq!(idx.blocks[0].kind, BlockKind::HtmlBlock);
        assert_eq!(idx.blocks[0].source(&doc), &nested[..tail_at]);
        assert_eq!(idx.blocks[1].source(&doc), "后文");
        let html = render_block(&doc, &idx.blocks[0], &DocDefs::scan(nested));
        assert_eq!(html.matches("<details").count(), 2, "{html}");
        assert_eq!(html.matches("</details>").count(), 2, "{html}");
        assert!(!html.contains("data-sourcepos"), "{html}");

        // 围栏里的 `</details>` 是代码，不是闭标签
        let fenced =
            "<details>\n<summary>s</summary>\n\n```\n</details>\n```\n\n正文\n\n</details>\n";
        let doc = Document::new(fenced);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "{:?}", idx.blocks);
        let html = render_block(&doc, &idx.blocks[0], &DocDefs::scan(fenced));
        assert!(html.contains("&lt;/details&gt;"), "{html}");
        assert!(
            html.contains("正文") && html.contains("data-src=\"0:"),
            "{html}"
        );

        // 注释里的 `</div>` 不闭
        let commented = "<div>\n\n<!-- </div> -->\n\n段落\n\n</div>\n";
        let doc = Document::new(commented);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "{:?}", idx.blocks);

        // 引号属性里的 `>` 不提前结束开标签
        let quoted = "<div title=\"a > b\">\n\n段落\n\n</div>\n";
        let doc = Document::new(quoted);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "{:?}", idx.blocks);

        // 未闭合容器不合并（不能把整篇文档吞成一个巨型块）
        let unclosed = "<div>\n\n第一段\n\n第二段\n";
        let doc = Document::new(unclosed);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 3, "{:?}", idx.blocks);
    }

    /// 闭标签后同一 comrak 块里的尾随注释留在合并块内，块尾不切进注释中间。
    #[test]
    fn 容器闭标签后的尾随注释留在合并块内() {
        let src =
            "<details>\n<summary>s</summary>\n\n正文\n\n</details>\n<!-- 尾随注释 -->\n\n后文\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 2, "{:?}", idx.blocks);
        let b = idx.blocks[0];
        assert_eq!(b.kind, BlockKind::HtmlBlock);
        assert_eq!(b.end_line, 7, "{:?}", idx.blocks);
        assert!(
            b.source(&doc).ends_with("<!-- 尾随注释 -->"),
            "{:?}",
            b.source(&doc)
        );
        let html = render_block(&doc, &b, &DocDefs::scan(src));
        assert!(
            html.contains("尾随注释") && html.contains("</details>"),
            "{html}"
        );
        assert!(html.contains("data-src=\"0:"), "{html}");
        assert_eq!(idx.blocks[1].source(&doc), "后文");
    }

    /// CRLF 文档的 `<details>` 同样并块、渲染完整、保留原始 `\r\n` 字节。
    #[test]
    fn CRLF的details也合并为单块() {
        let src = "<details>\r\n<summary>标题</summary>\r\n\r\n内容一段\r\n\r\n</details>\r\n";
        let doc = Document::new(src);
        assert!(doc.text().contains("\r\n"));
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "{:?}", idx.blocks);
        let b = idx.blocks[0];
        assert_eq!(b.source(&doc), doc.text().trim_end_matches("\r\n"));
        assert_eq!(b.end_line, 6);
        let html = render_block(&doc, &b, &DocDefs::scan(src));
        assert!(
            html.contains("<details data-src=\"0:") && html.contains("内容一段"),
            "{html}"
        );
        assert!(html.contains("</details>"), "{html}");
        assert!(!html.contains("data-sourcepos"), "{html}");
    }

    /// 编辑 `<details>` 内部（增删字符/空行、插入列表、删闭标签）后：
    /// 增量索引与整篇重建逐块一致、无重叠、单调；撤销/重做逐步一致。
    #[test]
    fn details编辑后增量与重建一致且撤销恢复() {
        use crate::doc::edit::Editor;
        fn key(b: &Block) -> (BlockKind, usize, usize, usize, usize) {
            (b.kind, b.start_byte, b.end_byte, b.start_line, b.end_line)
        }
        fn check(e: &Editor, what: &str) {
            let fresh = BlockIndex::build(&Document::new(e.doc.text()));
            let got: Vec<_> = e.index.blocks.iter().map(key).collect();
            let want: Vec<_> = fresh.blocks.iter().map(key).collect();
            assert_eq!(
                got,
                want,
                "{what}: 增量索引与重建不一致：{:?}",
                e.doc.text()
            );
            for w in e.index.blocks.windows(2) {
                assert!(
                    w[0].end_byte <= w[1].start_byte,
                    "{what}: 块重叠：{:?} / {:?}",
                    w[0],
                    w[1]
                );
                assert!(
                    w[0].end_line < w[1].start_line,
                    "{what}: 行区间重叠：{:?} / {:?}",
                    w[0],
                    w[1]
                );
            }
            assert_eq!(e.meta_all().len(), e.index.len(), "{what}");
        }
        fn u16_at(e: &Editor, byte: usize) -> u32 {
            e.doc.byte_to_utf16(byte) as u32
        }

        let base = "<details>\n<summary>标题</summary>\n\n内容一段\n\n</details>\n\n后文\n";
        let mut e = Editor::new(base);
        check(&e, "初始");
        assert_eq!(e.index.len(), 2);

        // 1) 正文里插入字符
        let at = e.doc.text().find("内容一段").unwrap();
        let out = e.edit(u16_at(&e, at), u16_at(&e, at), "新");
        check(&e, "插入字符");
        assert_eq!(e.index.len(), 2, "{:?}", e.index.blocks);
        assert!(e.doc.text().contains("新内容一段"));
        assert!(
            out.meta.iter().any(|m| m.kind == kind::HTML),
            "窗口 meta 应含 HTML 块：{:?}",
            out.meta
        );
        assert_eq!(out.meta.len(), out.win_new_len as usize);
        assert!(
            out.full,
            "整篇只有两块时编辑 details 应走全量/窗口替换且不 panic"
        );

        // 2) 正文里增空行 + 第二段：仍是一个 details 块
        let at = e.doc.text().find("新内容一段").unwrap() + "新内容一段".len();
        let out = e.edit(u16_at(&e, at), u16_at(&e, at), "\n\n第二段");
        check(&e, "插入空行第二段");
        assert_eq!(e.index.len(), 2, "{:?}", e.index.blocks);
        assert_eq!(
            out.meta.iter().filter(|m| m.kind == kind::HTML).count(),
            1,
            "{:?}",
            out.meta
        );

        // 3) 正文里插入列表
        let at = e.doc.text().find("\n\n</details>").unwrap();
        e.edit(u16_at(&e, at), u16_at(&e, at), "\n\n- a\n- b");
        check(&e, "插入列表");
        assert_eq!(e.index.len(), 2, "{:?}", e.index.blocks);
        let html = render_block(&e.doc, &e.index.blocks[0], &e.defs);
        assert!(
            html.contains("<ul") && html.contains("<li") && html.contains("</details>"),
            "{html}"
        );

        // 4) 删掉 summary 后的空行（summary 与正文合并段）：仍然只有 1 个 details 块
        let at = e.doc.text().find("</summary>\n\n").unwrap() + "</summary>\n".len();
        e.edit(u16_at(&e, at), u16_at(&e, at + 1), "");
        check(&e, "删 summary 后空行");
        assert_eq!(e.index.len(), 2, "{:?}", e.index.blocks);

        // 5) 补回空行
        let at = e.doc.text().find("</summary>\n新内容").unwrap() + "</summary>\n".len();
        e.edit(u16_at(&e, at), u16_at(&e, at), "\n");
        check(&e, "补回空行");
        assert_eq!(e.index.len(), 2, "{:?}", e.index.blocks);
        assert_eq!(e.index.blocks[0].end_line, 11, "{:?}", e.index.blocks);

        // 6) 删掉闭标签 → 容器不再闭合，应拆回多块；增量仍与重建一致、无重叠
        let at = e.doc.text().find("\n\n</details>").unwrap();
        e.edit(u16_at(&e, at), u16_at(&e, at + "\n\n</details>".len()), "");
        check(&e, "删闭标签");
        assert!(
            e.index.len() > 2,
            "闭标签删掉后应拆回多块：{:?}",
            e.index.blocks
        );

        // 7) 连续撤销回初始：每步都与整篇重建一致
        let mut steps = 0;
        while e.undo().is_some() {
            check(&e, "撤销");
            steps += 1;
            assert!(steps < 32, "撤销帧数异常");
        }
        assert_eq!(e.doc.text(), base, "撤销应回到初始文本");
        assert_eq!(e.index.len(), 2, "{:?}", e.index.blocks);
        assert_eq!(
            e.index.blocks[0].source(&e.doc),
            base.trim_end_matches("\n\n后文\n")
        );

        // 8) 重做一遍仍一致
        let mut redos = 0;
        while e.redo().is_some() {
            check(&e, "重做");
            redos += 1;
            assert!(redos < 32);
        }
        assert_eq!(redos, steps, "重做帧数应与撤销帧数一致");
        assert!(e
            .index
            .blocks
            .iter()
            .all(|b| b.source(&e.doc).trim() != "</details>"));
    }

    /// R-14.1：Heading 的 `est_chars` 不计 ATX `#` 前缀 / 尾部 `##` / Setext 下划线；
    /// `chars` 仍保留原始语义。
    #[test]
    fn 标题估算不计ATX与Setext标记() {
        for (src, want) in [
            ("# 标题", 2),
            ("## 标题 ##", 2),
            ("标题\n===", 2),
            ("### **粗** `c` ###", 3),
            ("标题\n第二行\n---", 6),
            ("#", 0),
            ("# 标题#", 3),
        ] {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            assert_eq!(idx.len(), 1, "{src:?}: {:?}", idx.blocks);
            let m = meta_of(&doc, &idx.blocks[0]);
            assert_eq!(m.est_chars, want, "{src:?}: {m:?}");
        }
        let doc = Document::new("## 标题 ##");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.chars, 8, "chars 保持原始语义");
    }

    /// R-14.2：列表项统计不把围栏 / 缩进代码里的 `- x` 当项；裸 `-` 计项；
    /// `* * *` 主题分隔不误计；松散列表 / 每顶层项字符 / 列表内代码行数。
    #[test]
    fn 列表项统计不数围栏内标记且支持裸中横线() {
        let doc = Document::new("- item\n  ```\n  - not item\n  ```\n- b\n");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!((m.list_items, m.list_depth), (2, 1), "{m:?}");
        assert_eq!(m.list_code_lines, 1, "{m:?}");
        assert_eq!(m.list_item_chars, vec![4, 1], "{m:?}");
        assert!(!m.list_loose, "{m:?}");

        // 裸 `-` 也是列表项（comrak 认）
        let doc = Document::new("-\n- b\n");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!((m.list_items, m.list_depth), (2, 1), "{m:?}");
        assert_eq!(m.list_item_chars, vec![0, 1], "{m:?}");

        // 列表项里的主题分隔 `* * *` 不是列表项
        let doc = Document::new("- a\n  * * *\n- b\n");
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "{:?}", idx.blocks);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::LIST);
        assert_eq!((m.list_items, m.list_depth), (2, 1), "{m:?}");

        // 嵌套项计入深度与父项文字
        let doc = Document::new("- a\n  - b\n    - c\n- d");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!((m.list_items, m.list_depth), (4, 3), "{m:?}");
        assert_eq!(m.list_item_chars, vec![3, 1], "{m:?}");
        assert!(!m.list_loose, "{m:?}");

        // 松散列表（项间空行）
        let doc = Document::new("- a\n\n- b\n");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert!(m.list_loose, "{m:?}");
        assert_eq!(m.list_item_chars, vec![1, 1], "{m:?}");
        assert_eq!(m.list_code_lines, 0, "{m:?}");

        // 多段项也是松散
        let doc = Document::new("- a\n\n  a2\n- b\n");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert!(m.list_loose, "{m:?}");

        // 任务项 + 嵌套
        let src = "- [ ] 任务一\n- [x] 任务二\n  - 嵌套";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!((m.list_items, m.list_depth), (3, 2), "{m:?}");
        assert_eq!(m.list_item_chars, vec![3, 5], "{m:?}");

        // 围栏代码行只进 list_code_lines，不进 item_chars
        let src = "- item\n  ```bash\n  echo hi\n  echo ho\n  ```\n- b";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.list_item_chars, vec![4, 1], "{m:?}");
        assert_eq!(m.list_code_lines, 2, "{m:?}");

        // 列表内缩进代码（空行 + 内容缩进 +4）同样只进 list_code_lines；列表变松散
        let src = "- item\n\n      code line\n      code 2\n\n- b";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!((m.list_items, m.list_depth), (2, 1), "{m:?}");
        assert!(m.list_loose, "{m:?}");
        assert_eq!(m.list_code_lines, 2, "{m:?}");
        assert_eq!(m.list_item_chars, vec![4, 1], "{m:?}");
    }

    /// R-14.3：多行 `mo-cols` 注释并回表格块，但不被当成表格单元格正文；
    /// `est_chars` / `max_cell_chars` / 行/列字符统计都不含注释。
    #[test]
    fn 多行mo_cols注释不算表格单元格正文() {
        let src = "| a | b |\n| --- | --- |\n| 1 | 2 |\n<!--\nmo-cols: 180,0\n-->\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "{:?}", idx.blocks);
        let b = idx.blocks[0];
        assert_eq!(b.kind, BlockKind::Table, "多行注释应并回 Table：{:?}", b);
        let m = meta_of(&doc, &b);
        assert_eq!(m.table_cols, 2, "{m:?}");
        assert_eq!(m.max_cell_chars, 1, "{m:?}");
        assert_eq!(m.est_chars, 1, "多行注释正文不算可见字符：{m:?}");
        assert_eq!(m.table_rows, 2, "{m:?}");
        assert_eq!(m.table_row_chars, vec![1, 1], "{m:?}");
        assert_eq!(m.table_row_breaks, vec![0, 0], "{m:?}");
        assert_eq!(m.table_col_chars, vec![1, 1], "{m:?}");
        assert_eq!(m.lines, 3, "lines 不含注释行：{m:?}");
        let html = render_block(&doc, &b, &DocDefs::scan(src));
        assert!(html.contains("<table"), "{html}");
        assert!(html.contains("mo-cols: 180,0"), "{html}");
        assert!(!html.contains("data-sourcepos"), "{html}");
        assert!(html.contains("data-src=\"0:"), "{html}");

        // 单元格内的 mo-cols 注释文字也不算可见字符（不删行）
        let src = "| a | b |\n| --- | --- |\n| <!-- mo-cols: 111,222 --> | 2 |";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.table_rows, 2, "{m:?}");
        assert_eq!(m.max_cell_chars, 1, "{m:?}");
        assert_eq!(m.est_chars, 1, "{m:?}");
    }

    /// 多行注释被编辑（改数字 / 删 `-->`）后增量索引与重建一致、无重叠。
    #[test]
    fn 多行mo_cols注释编辑后增量与重建一致() {
        use crate::doc::edit::Editor;
        fn keys(e: &Editor) -> Vec<(BlockKind, usize, usize, usize, usize)> {
            e.index
                .blocks
                .iter()
                .map(|b| (b.kind, b.start_byte, b.end_byte, b.start_line, b.end_line))
                .collect()
        }
        let base = "| a | b |\n| --- | --- |\n| 1 | 2 |\n<!--\nmo-cols: 180,0\n-->\n";
        let mut e = Editor::new(base);
        let at = e.doc.text().find("180").unwrap();
        e.edit(
            e.doc.byte_to_utf16(at) as u32,
            e.doc.byte_to_utf16(at + 3) as u32,
            "200",
        );
        let fresh = BlockIndex::build(&Document::new(e.doc.text()));
        let want: Vec<_> = fresh
            .blocks
            .iter()
            .map(|b| (b.kind, b.start_byte, b.end_byte, b.start_line, b.end_line))
            .collect();
        assert_eq!(keys(&e), want, "text={:?}", e.doc.text());
        assert_eq!(e.index.len(), 1, "{:?}", e.index.blocks);
        let m = e.meta_all().remove(0);
        assert_eq!(m.max_cell_chars, 1, "{m:?}");

        // 删掉 `-->`：注释不再完整 → 注释变独立块，不能与表重叠
        let at = e.doc.text().find("-->").unwrap();
        e.edit(
            e.doc.byte_to_utf16(at) as u32,
            e.doc.byte_to_utf16(at + 3) as u32,
            "",
        );
        let fresh = BlockIndex::build(&Document::new(e.doc.text()));
        let want: Vec<_> = fresh
            .blocks
            .iter()
            .map(|b| (b.kind, b.start_byte, b.end_byte, b.start_line, b.end_line))
            .collect();
        assert_eq!(keys(&e), want, "text={:?}", e.doc.text());
        for w in e.index.blocks.windows(2) {
            assert!(w[0].end_byte <= w[1].start_byte, "{:?}", e.index.blocks);
        }
    }

    /// 新字段：Markdown 表 / HTML 表（含 colspan、`<br>`、嵌套内层表）；
    /// `table_rows` 含表头、ragged 超列按 comrak 忽略；HTML 表 est_chars 取最大格。
    #[test]
    fn 新元数据字段_表格与HTML表() {
        let src = "| a | b |\n| --- | --- |\n| 长文本 | x<br>y |\n| c | d | 这一格超出列数 |\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "{:?}", idx.blocks);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.table_cols, 2, "{m:?}");
        assert_eq!(m.table_rows, 3, "表头 + 2 数据行（不含分隔行）：{m:?}");
        assert_eq!(m.table_row_chars, vec![1, 3, 1], "ragged 超列忽略：{m:?}");
        assert_eq!(m.table_row_breaks, vec![0, 1, 0], "{m:?}");
        assert_eq!(m.table_col_chars, vec![3, 2], "{m:?}");
        assert_eq!(m.max_cell_chars, 3, "{m:?}");
        assert_eq!(m.est_chars, 3, "{m:?}");
        assert!(!m.html_table, "{m:?}");

        // 数据行全 `---` 也按数据行算（只有第二行是分隔行）
        let src = "| a | b |\n| --- | --- |\n| --- | --- |\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.table_rows, 2, "{m:?}");
        assert_eq!(m.table_row_chars, vec![1, 3], "{m:?}");
        assert_eq!(m.table_col_chars, vec![3, 3], "{m:?}");

        // HTML 合并表：colspan 近似视觉列、<br> 计数、列/行字符
        let src = "<table>\n<thead><tr><th colspan=\"2\">AB</th><th>C</th></tr></thead>\n<tbody>\n<tr><td>1</td><td><br>x<br/>y</td><td>长文本</td></tr>\n<tr><td>a</td><td>b</td><td>c</td></tr>\n</tbody>\n</table>\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "{:?}", idx.blocks);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::HTML);
        assert!(m.html_table, "{m:?}");
        assert_eq!(m.table_cols, 3, "colspan=2 算 2 个视觉列：{m:?}");
        assert_eq!(m.table_rows, 3, "{m:?}");
        assert_eq!(m.table_row_chars, vec![2, 3, 1], "{m:?}");
        assert_eq!(m.table_row_breaks, vec![0, 2, 0], "{m:?}");
        assert_eq!(m.table_col_chars, vec![1, 2, 3], "{m:?}");
        assert_eq!(m.max_cell_chars, 3, "{m:?}");
        assert_eq!(m.est_chars, 3, "HTML 表 est_chars 取最大单元格：{m:?}");
        let html = render_block(&doc, &idx.blocks[0], &DocDefs::scan(src));
        assert!(
            html.contains("data-src=\"0:") && !html.contains("data-sourcepos"),
            "{html}"
        );

        // 嵌套内层表：只数最外层表的行
        let src = "<table>\n<tr><td>out</td><td><table><tr><td>in1</td></tr><tr><td>in2</td></tr></table></td></tr>\n<tr><td>a</td><td>b</td></tr>\n</table>\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert!(m.html_table, "{m:?}");
        assert_eq!(m.table_rows, 2, "内层表的行不算：{m:?}");
        assert_eq!(m.table_cols, 2, "{m:?}");
        assert_eq!(m.table_row_chars, vec![6, 1], "{m:?}");

        // 非表 HTML 块不标 html_table
        let doc = Document::new("<div>你好</div>\n");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert!(!m.html_table, "{m:?}");
        assert_eq!(
            (m.table_cols, m.table_rows, m.max_cell_chars),
            (0, 0, 0),
            "{m:?}"
        );
        assert!(m.table_row_chars.is_empty() && m.table_col_chars.is_empty());

        // 含空行的手写 HTML 表也合并成 1 块并统计
        let src = "<table>\n\n<thead><tr><th>A</th></tr></thead>\n\n<tbody><tr><td>1</td></tr></tbody>\n\n</table>\n";
        let doc = Document::new(src);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 1, "{:?}", idx.blocks);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert!(m.html_table, "{m:?}");
        assert_eq!(m.table_rows, 2, "{m:?}");
        assert_eq!(m.table_cols, 1, "{m:?}");
    }

    /// 新字段：front matter、Quote/Alert 段落可见字符、has_media（代码/注释/转义不算）。
    #[test]
    fn 新元数据字段_引用段落媒体与front_matter() {
        let doc = Document::new("> 引用\n> 第二行\n>\n> 第二段");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.para_chars, vec![6, 3], "`>` 空行分段：{m:?}");

        let doc = Document::new("> [!NOTE]\n> 提示内容\n>\n> 第二段");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::ALERT);
        assert_eq!(m.para_chars, vec![4, 3], "Alert 不含标题：{m:?}");

        let doc = Document::new("> [!NOTE]\n> 提示内容");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.para_chars, vec![4], "{m:?}");

        let doc = Document::new("> [!NOTE]");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::ALERT);
        assert!(m.para_chars.is_empty(), "Alert 无正文应为空：{m:?}");

        let doc = Document::new("> [!TIP]\n> - a\n> - b");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.para_chars, vec![3], "非段落块按一个段落近似：{m:?}");

        // front matter：kind 仍 CODE，front_matter=true；普通代码块 false
        let doc = Document::new("---\ntitle: x\n---\n\n正文\n");
        let idx = BlockIndex::build(&doc);
        let m = meta_of(&doc, &idx.blocks[0]);
        assert_eq!(m.kind, kind::CODE);
        assert!(m.front_matter, "{m:?}");
        let m2 = meta_of(&doc, &idx.blocks[1]);
        assert!(!m2.front_matter, "{m2:?}");
        let doc = Document::new("```yaml\na: 1\n```\n");
        let idx = BlockIndex::build(&doc);
        assert!(!meta_of(&doc, &idx.blocks[0]).front_matter);

        // has_media
        for (src, want) in [
            ("前文 ![图](https://e.com/a.png) 后文", true),
            ("![a](u) 后文", true),
            ("![a][ref] 后文\n\n[ref]: u", true),
            ("前 <img src=\"x.png\"> 后", true),
            ("前 <IMG SRC=x.png> 后", true),
            ("`![不是图](x)` 与 ` <img>`", false),
            ("前 \\![不是图](x) 后", false),
            ("前 ```![x](y)``` 后", false),
            ("```\n![x](y)\n<img src=x>\n```", false),
            ("<!-- ![x](y) -->", false),
            ("<script>var s = '![a](b)';</script>", false),
            ("[![alt](img.png)](https://e.com)", true),
            ("普通段落", false),
        ] {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            let m = meta_of(&doc, &idx.blocks[0]);
            assert_eq!(m.has_media, want, "{src:?}: {m:?}");
        }

        // script/style 内容不算可见字符（纯这类块 est_chars=0）
        for src in [
            "<style>\n.x { color: red; }\n</style>",
            "<script>\nvar x = 1;\n</script>",
        ] {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            assert_eq!(meta_of(&doc, &idx.blocks[0]).est_chars, 0, "{src:?}");
        }
        let doc = Document::new("<style>.x{}</style>外部文字");
        let idx = BlockIndex::build(&doc);
        assert_eq!(meta_of(&doc, &idx.blocks[0]).est_chars, 4);
    }

    /// Round-4：媒体 / 固定高度 / 重元素 / 实际列宽 / 结构化列表 / 引用子块。
    #[test]
    fn round4估算元数据_媒体重元素列宽结构() {
        let para = |src: &str| {
            let doc = Document::new(src);
            let idx = BlockIndex::build(&doc);
            meta_of(&doc, &idx.blocks[0])
        };
        // 媒体：raw `<img>` 属性、style、Markdown 默认 / {width=N}；坏图 `src=x` 不给默认占位
        for (src, w, h) in [
            (
                "开头说明 <img src=\"image.png\" width=\"400\" height=\"260\"> 图",
                400.0,
                260.0,
            ),
            (
                "开头说明 <img src=\"image.png\" style=\"width:300px;height:180px\"> 图",
                300.0,
                180.0,
            ),
            (
                "开头说明 <img src=\"image.png\" style=\"height:180px\"> 图",
                180.0 * 400.0 / 260.0,
                180.0,
            ),
            (
                "前缀 <img src=\"image.png\" width=\"80\" height=\"40\"> 后缀",
                80.0,
                40.0,
            ),
            (
                "前缀 <img src=\"image.png\" width=\"1200\" height=\"600\"> 后缀",
                744.0,
                600.0,
            ),
        ] {
            let m = para(src);
            assert_eq!(m.media_count, 1, "{src}: {m:?}");
            assert!(
                (m.media_width - w).abs() < 0.1,
                "{src}: w={} want {w}",
                m.media_width
            );
            assert!(
                (m.media_height - h).abs() < 0.1,
                "{src}: h={} want {h}",
                m.media_height
            );
            assert!(m.has_media, "{src}: {m:?}");
        }
        let m = para("开头说明 ![示意图](image.png) 图");
        assert_eq!(
            (m.media_count, m.media_width, m.media_height),
            (1, 400.0, 260.0),
            "{m:?}"
        );
        let m = para("开头说明 ![示意图](image.png){width=300} 图");
        assert_eq!((m.media_width, m.media_height), (300.0, 195.0), "{m:?}");
        assert_eq!(
            m.est_chars, 7,
            "{{width=N}} 标记不算可见字符（开头说明 4 + 两空格 + 图 1）：{m:?}"
        );
        let m = para("前缀 <img src=\"image.png\" width=\"100\" height=\"80\"> 与 <img src=\"image.png\" width=\"100\" height=\"120\"> 后缀");
        assert_eq!(
            (m.media_count, m.media_width, m.media_height),
            (2, 200.0, 120.0),
            "{m:?}"
        );
        let m = para("前缀 <img src=x> 后缀");
        assert_eq!(m.media_count, 0, "坏图 src=x 无尺寸信息不给默认占位：{m:?}");
        // 固定高度
        assert_eq!(
            para("<div class=\"box\" style=\"height:200px\">hello</div>").fixed_height,
            200.0
        );
        assert_eq!(
            para("<div style=\"width:300px;height:120px\">hello</div>").fixed_height,
            120.0
        );
        assert_eq!(
            para("<div style=\"min-height:140px\">hello</div>").fixed_height,
            140.0
        );
        assert_eq!(
            para("<div>前 <img src=\"image.png\" width=\"200\" height=\"100\"> 后</div>")
                .media_height,
            100.0
        );

        // 重元素：KaTeX 行间公式 / mermaid；空围栏不算；段落内 `$$…$$` 单独一档
        let m = para("```math\nx^2 + y^2\n```\n");
        assert_eq!(m.kind, kind::CODE);
        assert_eq!(m.heavy_kind, 1, "{m:?}");
        assert!((m.heavy_content_h - 22.8).abs() < 0.2, "{m:?}");
        let m = para("```math\n\\int_0^1 x^2 dx\n```\n");
        assert!((m.heavy_content_h - 44.9).abs() < 0.2, "{m:?}");
        let m = para("```math\n\\frac{a}{b}\n```\n");
        assert!((m.heavy_content_h - 32.5).abs() < 0.2, "{m:?}");
        let m = para("```math\n\\begin{pmatrix} 1 & 2 & 3 \\\\ 4 & 5 & 6 \\\\ 7 & 8 & 9 \\end{pmatrix}\n```\n");
        assert!((m.heavy_content_h - 65.25).abs() < 0.3, "{m:?}");
        let m = para("```math\n\n```\n");
        assert_eq!(m.heavy_kind, 0, "空 math 围栏走普通 CODE：{m:?}");
        let m = para("```mermaid\ngraph TD\n  A --> B\n  B --> C\n```\n");
        assert_eq!(m.heavy_kind, 2, "{m:?}");
        assert!((m.heavy_content_h - 247.0).abs() < 0.1, "{m:?}");
        let m = para("```mermaid\ngraph TD; A-->B; B-->C;\n```\n");
        assert!(
            (m.heavy_content_h - 247.0).abs() < 0.1,
            "一行式分号 mermaid：{m:?}"
        );
        let m = para("```mermaid\ngraph TD\n  A --> B\n  A --> C\n```\n");
        assert!(
            (m.heavy_content_h - 159.0).abs() < 0.1,
            "分支按最长链层数：{m:?}"
        );
        let m = para("```mermaid\ngraph LR\n  A --> B\n  B --> C\n```\n");
        assert!((m.heavy_content_h - 71.0).abs() < 0.1, "LR 单行：{m:?}");
        let m =
            para("```mermaid\nsequenceDiagram\n  Alice->>Bob: Hi\n  Bob-->>Alice: Hello\n```\n");
        assert!(
            (m.heavy_content_h - 342.0).abs() < 0.1,
            "sequence 每消息 54：{m:?}"
        );
        let m = para("```mermaid\nclassDiagram\n  class Animal\n  Animal : +String name\n```\n");
        assert!((m.heavy_content_h - 143.0).abs() < 0.1, "{m:?}");
        let m = para("$$\n\\int_0^1 x^2 dx\n$$\n");
        assert_eq!((m.kind, m.heavy_kind), (kind::OTHER, 1), "{m:?}");
        assert!((m.heavy_content_h - 44.9).abs() < 0.2, "{m:?}");
        let m = para("$$x^2 + y^2$$\n");
        assert_eq!(
            (m.kind, m.heavy_kind),
            (kind::PARAGRAPH, 3),
            "段落内单行行间公式：{m:?}"
        );
        assert!((m.heavy_content_h - 22.8).abs() < 0.2, "{m:?}");

        // 实际列宽：mo-cols 注释 / HTML colgroup / HTML 表尾注释；无则空
        let m = para("| 名称 | 说明 |\n| --- | --- |\n| 长 | 短 |\n<!-- mo-cols: 120,624 -->\n");
        assert_eq!(m.table_col_widths, vec![120.0, 624.0], "{m:?}");
        assert!(para("| 名称 | 说明 |\n| --- | --- |\n| 长 | 短 |\n")
            .table_col_widths
            .is_empty());
        let html = "<table>\n<colgroup><col width=\"120\"><col width=\"624\"></colgroup>\n<thead><tr><th>名称</th><th>说明</th></tr></thead>\n<tbody><tr><td>长</td><td>短</td></tr></tbody>\n</table>\n";
        let m = para(html);
        assert!(m.html_table, "{m:?}");
        assert_eq!(m.table_col_widths, vec![120.0, 624.0], "{m:?}");
        let m =
            para("<table>\n<tr><td>长</td><td>短</td></tr>\n</table>\n<!-- mo-cols: 120,624 -->\n");
        assert_eq!(m.table_col_widths, vec![120.0, 624.0], "{m:?}");

        // 列表结构化树：逐项多段、代码块、嵌套、任务标记
        let m = para("- 第一段文字\n\n  第二段文字\n\n- 第二项\n");
        assert_eq!(m.kind, kind::LIST);
        assert!(m.list_loose, "{m:?}");
        assert_eq!(m.list_tree.len(), 2, "{m:?}");
        let b0: Vec<_> = m.list_tree[0]
            .blocks
            .iter()
            .map(|b| (b.kind, b.chars))
            .collect();
        assert_eq!(b0, vec![(0, 5), (0, 5)], "{m:?}");
        assert_eq!(m.list_tree[1].blocks[0].chars, 3, "{m:?}");
        let m = para("- 项目一\n\n  ```js\n  const a = 1\n  const b = 2\n  ```\n\n- 项目二\n");
        let b0: Vec<_> = m.list_tree[0]
            .blocks
            .iter()
            .map(|b| (b.kind, b.chars, b.lines))
            .collect();
        assert_eq!(b0, vec![(0, 3, 0), (1, 0, 2)], "{m:?}");
        let m = para("- 父项一\n  - 子项一\n  - 子项二\n    - 孙项一\n- 父项二\n");
        assert_eq!(m.list_tree[0].blocks.len(), 2, "{m:?}");
        assert_eq!(m.list_tree[0].blocks[1].kind, 2, "{m:?}");
        assert_eq!(m.list_tree[0].blocks[1].items.len(), 2, "{m:?}");
        assert_eq!(m.list_tree[0].blocks[1].items[1].blocks[1].kind, 2, "{m:?}");
        let m = para("- [ ] 任务项\n- [x] 完成项\n");
        assert!(m.list_tree[0].task && m.list_tree[1].task, "{m:?}");

        // 引用 / Alert 的直接子块（代码块、嵌套列表）
        let m = para("> 引用文字\n>\n> ```\n> code line\n> ```\n");
        assert_eq!(m.kind, kind::QUOTE);
        let qb: Vec<_> = m
            .quote_blocks
            .iter()
            .map(|b| (b.kind, b.chars, b.lines))
            .collect();
        assert_eq!(qb, vec![(0, 4, 0), (1, 0, 1)], "{m:?}");
        let m = para("> [!TIP]\n> - a\n> - b\n");
        assert_eq!(m.kind, kind::ALERT);
        assert_eq!(m.quote_blocks.len(), 1, "{m:?}");
        assert_eq!(m.quote_blocks[0].kind, 2, "{m:?}");
        assert_eq!(m.quote_blocks[0].items.len(), 2, "{m:?}");
        // Alert 标题不算正文；无正文为空
        let m = para("> [!NOTE]\n> 提示\n");
        assert_eq!(m.quote_blocks.len(), 1, "{m:?}");
        assert_eq!(m.quote_blocks[0].chars, 2, "{m:?}");
        let m = para("> [!NOTE]\n");
        assert!(m.quote_blocks.is_empty(), "{m:?}");

        // 行内代码跨度：只数正文里的 `code`（围栏内不算）
        assert_eq!(para("输入 `[[toc]]` 生成目录。\n").code_span_count, 1);
        assert_eq!(para("```\nconst a = `x`\n```\n").code_span_count, 0);
        assert_eq!(para("转义 \\`不是代码\\` 文本\n").code_span_count, 0);
    }

    /// 新字段的 serde 形状：标量始终输出（默认 false/0），Vec 空时省略、非空按 snake_case 输出。
    #[test]
    fn 新元数据字段serde形状() {
        let doc = Document::new("| a | b |\n| --- | --- |\n| c | d |\n");
        let idx = BlockIndex::build(&doc);
        let json = serde_json::to_string(&meta_of(&doc, &idx.blocks[0])).unwrap();
        for k in [
            "table_rows",
            "table_row_chars",
            "table_row_breaks",
            "table_col_chars",
            "html_table",
            "front_matter",
            "list_loose",
            "list_code_lines",
            "has_media",
        ] {
            assert!(
                json.contains(&format!("\"{k}\":")),
                "serde 输出缺 {k}: {json}"
            );
        }
        assert!(json.contains("\"table_rows\":2"), "{json}");
        assert!(json.contains("\"table_row_chars\":[1,1]"), "{json}");
        assert!(json.contains("\"table_col_chars\":[1,1]"), "{json}");
        assert!(json.contains("\"html_table\":false"), "{json}");
        assert!(json.contains("\"front_matter\":false"), "{json}");
        assert!(json.contains("\"has_media\":false"), "{json}");
        assert!(!json.contains("\"para_chars\""), "空 Vec 应省略：{json}");
        assert!(
            !json.contains("\"list_item_chars\""),
            "空 Vec 应省略：{json}"
        );

        let doc = Document::new("- a\n\n- b\n");
        let idx = BlockIndex::build(&doc);
        let json = serde_json::to_string(&meta_of(&doc, &idx.blocks[0])).unwrap();
        assert!(json.contains("\"list_loose\":true"), "{json}");
        assert!(json.contains("\"list_item_chars\":[1,1]"), "{json}");
        assert!(json.contains("\"list_code_lines\":0"), "{json}");

        let doc = Document::new("> 第一段\n>\n> 第二段\n");
        let idx = BlockIndex::build(&doc);
        let json = serde_json::to_string(&meta_of(&doc, &idx.blocks[0])).unwrap();
        assert!(json.contains("\"para_chars\":[3,3]"), "{json}");

        let doc = Document::new("![图](x.png) 后文\n");
        let idx = BlockIndex::build(&doc);
        let json = serde_json::to_string(&meta_of(&doc, &idx.blocks[0])).unwrap();
        assert!(json.contains("\"has_media\":true"), "{json}");
    }

    /// 部分窗口编辑（full=false）时 `EditOut.meta` 带出的新字段与 `meta_all`
    /// 对应窗口逐字段一致；HTML 表/详情块的窗口 meta 不丢新字段。
    #[test]
    fn 窗口编辑的meta带出新字段() {
        use crate::doc::edit::Editor;
        let src = "前言一\n\n前言二\n\n前言三\n\n前言四\n\n<details>\n<summary>s</summary>\n\n| a | b |\n| --- | --- |\n| 长文本 | x<br>y |\n\n</details>\n\n尾一\n\n尾二\n\n尾三\n\n尾四\n";
        let mut e = Editor::new(src);
        assert_eq!(e.index.len(), 9, "{:?}", e.index.blocks);
        let at = e.doc.text().find("长文本").unwrap();
        let u = e.doc.byte_to_utf16(at) as u32;
        let out = e.edit(u, u, "超");
        assert!(!out.full, "多块文档里编辑 details 应走窗口替换");
        assert_eq!(out.meta.len(), out.win_new_len as usize);
        let all = e.meta_all();
        let win = &all[out.win_from as usize..out.win_from as usize + out.win_new_len as usize];
        let got: Vec<_> = out
            .meta
            .iter()
            .map(|m| serde_json::to_string(m).unwrap())
            .collect();
        let want: Vec<_> = win
            .iter()
            .map(|m| serde_json::to_string(m).unwrap())
            .collect();
        assert_eq!(got, want, "窗口 meta 应与 meta_all 对应窗口一致");
        let hm = out
            .meta
            .iter()
            .find(|m| m.kind == kind::HTML)
            .expect("窗口 meta 缺 HTML 详情块");
        assert!(!hm.html_table, "details 块本身不是表：{hm:?}");
        assert!(!hm.has_media, "{hm:?}");

        // 纯 HTML 表在窗口里：新字段随 EditOut 带出且数值正确
        let src2 = "甲一\n\n甲二\n\n甲三\n\n甲四\n\n<table>\n<tr><td>a</td><td><br>b</td></tr>\n<tr><td>c</td><td>d</td></tr>\n</table>\n\n丙一\n\n丙二\n\n丙三\n\n丙四\n";
        let mut e2 = Editor::new(src2);
        assert_eq!(e2.index.len(), 9, "{:?}", e2.index.blocks);
        let at = src2.find(">a<").unwrap() + 1;
        let u = e2.doc.byte_to_utf16(at) as u32;
        let out = e2.edit(u, u + 1, "长文本");
        assert!(!out.full, "应走窗口替换：{:?}", out);
        let m = out
            .meta
            .iter()
            .find(|m| m.kind == kind::HTML)
            .expect("窗口 meta 缺 HTML 表");
        assert!(m.html_table, "{m:?}");
        assert_eq!(m.table_rows, 2, "{m:?}");
        assert_eq!(m.table_cols, 2, "{m:?}");
        assert_eq!(m.table_row_chars, vec![3, 1], "{m:?}");
        assert_eq!(m.table_row_breaks, vec![1, 0], "{m:?}");
        assert_eq!(m.table_col_chars, vec![3, 1], "{m:?}");
        assert_eq!(m.max_cell_chars, 3, "{m:?}");
        let all = e2.meta_all();
        let win = &all[out.win_from as usize..out.win_from as usize + out.win_new_len as usize];
        let got: Vec<_> = out
            .meta
            .iter()
            .map(|m| serde_json::to_string(m).unwrap())
            .collect();
        let want: Vec<_> = win
            .iter()
            .map(|m| serde_json::to_string(m).unwrap())
            .collect();
        assert_eq!(got, want);
    }

    /// 大量未闭合容器不能退化成 O(n²) 全文扫描；正常闭合的容器仍要合并成 1 块。
    #[test]
    fn 大量未闭合容器合并保持线性() {
        let mut src = String::new();
        for i in 0..4000 {
            src.push_str(&format!("<div>\n\n段落{i}\n\n"));
        }
        let t = std::time::Instant::now();
        let doc = Document::new(&src);
        let idx = BlockIndex::build(&doc);
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        eprintln!("4000 个未闭合容器建索引：{ms:.2} ms（{} 块）", idx.len());
        assert_eq!(idx.len(), 8000, "未闭合容器不应合并");
        assert!(ms < 3000.0, "未闭合容器合并慢得离谱：{ms:.2} ms");

        let closed = "<div>\n\n正文\n\n</div>\n\n后文\n";
        let doc = Document::new(closed);
        let idx = BlockIndex::build(&doc);
        assert_eq!(idx.len(), 2, "{:?}", idx.blocks);
        assert_eq!(idx.blocks[0].kind, BlockKind::HtmlBlock);
        assert!(idx.blocks[0].source(&doc).contains("</div>"));
    }

    /// 随机编辑 fuzz（details / div / 表 / 多行 mo-cols 新语料）：随机插入/替换
    /// （含换行、开闭标签、围栏、注释片段）与 undo/redo；每步增量索引必须与整篇
    /// 重建逐块一致、无重叠、meta 的 u16_start 单调。固定种子，可复现。
    #[test]
    fn 容器编辑fuzz增量始终等于全量() {
        use crate::doc::edit::Editor;
        fn next_rnd(seed: &mut u64) -> usize {
            *seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (*seed >> 33) as usize
        }
        fn key(b: &Block) -> (BlockKind, usize, usize, usize, usize) {
            (b.kind, b.start_byte, b.end_byte, b.start_line, b.end_line)
        }
        fn check(e: &Editor, what: &str) {
            let fresh = BlockIndex::build(&Document::new(e.doc.text()));
            let got: Vec<_> = e.index.blocks.iter().map(key).collect();
            let want: Vec<_> = fresh.blocks.iter().map(key).collect();
            assert_eq!(
                got,
                want,
                "{what}: 增量与重建不一致 text={:?}",
                e.doc.text()
            );
            for w in e.index.blocks.windows(2) {
                assert!(
                    w[0].end_byte <= w[1].start_byte,
                    "{what}: 块重叠 {:?} text={:?}",
                    w,
                    e.doc.text()
                );
                assert!(
                    w[0].end_line < w[1].start_line,
                    "{what}: 行区间重叠 {:?} text={:?}",
                    w,
                    e.doc.text()
                );
            }
            let metas = e.meta_all();
            assert_eq!(metas.len(), e.index.len(), "{what}");
            for w in metas.windows(2) {
                assert!(
                    w[0].u16_start < w[1].u16_start,
                    "{what}: u16_start 非单调：{:?} / {:?}",
                    w[0],
                    w[1]
                );
            }
        }
        const CORPUSES: &[&str] = &[
            "<details>\n<summary>标题</summary>\n\n内容一段\n\n</details>\n\n后文\n",
            "前\n\n<div>\n\n段落 **粗**\n\n- a\n- b\n\n</div>\n\n后\n",
            "<details open>\n<summary>外</summary>\n\n<details>\n<summary>内</summary>\n\n内文\n\n</details>\n\n外文\n\n</details>\n",
            "<table>\n\n<tr><td>a</td><td><br>b</td></tr>\n\n</table>\n",
            "| a | b |\n| --- | --- |\n| 1 | 2 |\n<!--\nmo-cols: 180,0\n-->\n",
        ];
        const TOKENS: &[&str] = &[
            "x",
            "\n",
            "\n\n",
            "</details>",
            "</div>",
            "<details>",
            "<div>",
            "```\n",
            "- ",
            "中",
            "<!--",
            "-->",
            " ",
            "<br>",
        ];
        let mut seed = 0x1234_5678u64;
        for corpus in CORPUSES {
            let mut e = Editor::new(corpus);
            check(&e, "初始");
            for step in 0..50 {
                let text = e.doc.text().to_string();
                let chars: Vec<char> = text.chars().collect();
                let n = chars.len();
                let mode = next_rnd(&mut seed) % 10;
                if mode < 6 {
                    let a = if n == 0 {
                        0
                    } else {
                        next_rnd(&mut seed) % (n + 1)
                    };
                    let b = if a == n || !next_rnd(&mut seed).is_multiple_of(3) {
                        a
                    } else {
                        (a + 1 + next_rnd(&mut seed) % 4).min(n)
                    };
                    let tok = TOKENS[next_rnd(&mut seed) % TOKENS.len()];
                    let ua: u32 = chars[..a].iter().map(|c| c.len_utf16() as u32).sum();
                    let ub: u32 = chars[..b].iter().map(|c| c.len_utf16() as u32).sum();
                    e.edit(ua, ub, tok);
                    check(&e, &format!("corpus={corpus:?} step={step} edit"));
                } else if mode < 8 {
                    let _ = e.undo();
                    check(&e, &format!("corpus={corpus:?} step={step} undo"));
                } else {
                    let _ = e.redo();
                    check(&e, &format!("corpus={corpus:?} step={step} redo"));
                }
            }
            // 全部撤销：每步仍与重建一致
            let mut k = 0;
            while e.undo().is_some() {
                check(&e, "撤销到底");
                k += 1;
                assert!(k < 64, "撤销帧数异常");
            }
        }
    }
}

#[cfg(test)]
#[test]
fn markdown_regression_fence_boundaries() {
    assert_eq!(code_visible_chars("  ~~~\n  甲\n    ~~~"), 6);
    assert_eq!(fence_state("~~~\n"), Some(false));
    assert_eq!(fence_state("~~~\n    ~~~"), Some(false));
    assert_eq!(fence_state("~~~\n   ~~~~\t"), Some(true));
    assert!(fenced_lang_body("    ~~~mermaid\n    graph TD").is_none());
}
