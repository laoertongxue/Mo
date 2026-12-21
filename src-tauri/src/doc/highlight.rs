//! 代码块语法高亮（M4.3）。
//!
//! 输出 **HTML 片段**（不含 `<pre><code>` 外壳）：`<span class="hl-keyword">…</span>`。
//!
//! 两条硬约束：
//! - **文本逐字一致**：前端靠"元素内所有文本节点拼起来 == 源码"对齐光标偏移，
//!   插入 span 没事，**多/少一个字符光标定位就全错** → `&` `<` `>` `"` 做 HTML 转义。
//! - **只分类不上色**：颜色交给前端 CSS（`.hl-keyword{…}`）→ 随明暗主题切换。
//!
//! 分类依据是 syntect 的 **scope**（`keyword.control` / `string.quoted.double`…），
//! 不是主题颜色 —— 换主题不该改这里的输出。

use std::sync::OnceLock;

use syntect::parsing::{ParseState, Scope, ScopeStack, SyntaxSet};

/// scope 名 → CSS class。**顺序敏感**，先匹配到的优先。
///
/// 匹配的是 scope 名的**点分段前缀**：`keyword` 命中 `keyword.control.rust`，
/// `entity.name.function` 命中 `entity.name.function.rust`。
const CLASS_TABLE: &[(&str, &str)] = &[
    ("keyword", "hl-keyword"),
    ("storage", "hl-keyword"),
    ("string", "hl-string"),
    ("comment", "hl-comment"),
    ("constant.numeric", "hl-number"),
    ("number", "hl-number"),
    ("constant", "hl-constant"),
    ("entity.name.function", "hl-function"),
    ("support.function", "hl-function"),
    ("entity.name.type", "hl-type"),
    ("support.type", "hl-type"),
    ("variable", "hl-variable"),
    ("entity.name.tag", "hl-tag"),
    ("meta.tag", "hl-tag"),
    ("entity.other.attribute-name", "hl-attr"),
    ("meta.attribute", "hl-attr"),
    ("macro", "hl-macro"),
    ("entity.name.namespace", "hl-namespace"),
    ("operator", "hl-operator"),
    ("punctuation", "hl-punct"),
    ("invalid", "hl-invalid"),
    ("preproc", "hl-preproc"),
];

/// 代码块语言名 → syntect 语法 token（`find_syntax_by_token`：先扩展名，再语法名）。
///
/// 围栏信息串可能带属性（```rust,ignore / ```js title="x"）→ 取第一个逗号前、
/// 第一个空白前的部分再查表。查不到 → 返回 `None`（当纯文本，不报错）。
fn alias_token(lang: &str) -> Option<&'static str> {
    let name = lang
        .split(',')
        .next()
        .unwrap_or("")
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    Some(match name.as_str() {
        "rs" | "rust" => "rs",
        "js" | "javascript" => "js",
        "jsx" => "jsx",
        "ts" | "typescript" => "ts",
        "tsx" => "tsx",
        "py" | "python" => "py",
        "c" => "c",
        "cpp" | "c++" | "cc" => "cpp",
        // "h" 不能用：syntect 的扩展名查找按集合逆序命中，"h" 会落到 Objective-C
        // → 头文件统一按 C++ 走（高亮是 C 的超集）。
        "h" | "hpp" => "hpp",
        "cs" | "csharp" => "cs",
        "go" => "go",
        "java" => "java",
        "kt" | "kotlin" => "kt",
        "swift" => "swift",
        "rb" | "ruby" => "rb",
        "php" => "php",
        "sh" | "bash" | "shell" | "zsh" => "sh",
        "ps" | "powershell" => "ps1",
        "html" => "html",
        "xml" => "xml",
        "css" => "css",
        "scss" => "scss",
        "less" => "less",
        "json" | "jsonc" => "json",
        "yaml" | "yml" => "yml",
        "toml" => "toml",
        "ini" => "ini",
        "sql" => "sql",
        "md" | "markdown" => "md",
        "diff" | "patch" => "diff",
        "dockerfile" => "dockerfile",
        "lua" => "lua",
        "r" => "r",
        "perl" => "perl",
        "scala" => "scala",
        "vue" => "vue",
        "graphql" => "graphql",
        "make" | "makefile" => "makefile",
        // 纯文本：不高亮
        "text" | "plain" | "txt" => "Plain Text",
        _ => return None,
    })
}

/// 默认语法集**只加载一次**（反序列化 packdump 很慢，不能每个代码块都来一遍）。
fn syntax_set() -> &'static SyntaxSet {
    static SET: OnceLock<SyntaxSet> = OnceLock::new();
    SET.get_or_init(SyntaxSet::load_defaults_newlines)
}

/// 代码块语法高亮：返回 HTML 片段（不含 `<pre><code>` 外壳）。
///
/// - 语言不认识 → 返回转义后的纯文本（不报错）。
/// - 解析出错 → 同样降级成纯文本（**不能崩**）。
/// - 输出的可见文本与 `code` **逐字一致**（只多 span，不多/少字符）。
pub fn highlight_code(lang: &str, code: &str) -> String {
    let Some(token) = alias_token(lang) else {
        return escape_html(code);
    };
    let ss = syntax_set();
    let Some(syntax) = ss.find_syntax_by_token(token) else {
        return escape_html(code);
    };
    // Plain Text 没有高亮规则 → 当纯文本（省掉一堆没用的 span）
    if syntax.name == "Plain Text" {
        return escape_html(code);
    }

    let mut parse_state = ParseState::new(syntax);
    let mut stack = ScopeStack::new();
    let mut out = String::with_capacity(code.len() + 64);
    // 当前正在攒的一段：(class, 源码起始, 源码结束) —— 相邻同类合并成一个 span
    let mut run: Option<(&'static str, usize, usize)> = None;
    let mut offset = 0usize;

    for line in code.split_inclusive('\n') {
        let ops = match parse_state.parse_line(line, ss) {
            Ok(ops) => ops,
            // 解析失败 → 整段当纯文本
            Err(_) => return escape_html(code),
        };
        // ops 里的位置是"这一行的下一个 scope 变化点"：
        // 变化点之间的文本用的是**变化前**的 scope（和 syntect 自己切分的方式一致）。
        let mut pos = 0usize;
        for (end, op) in ops {
            if end > line.len() {
                break;
            }
            let scope = stack.scopes.last().copied();
            push_run(
                &mut run,
                &mut out,
                code,
                offset + pos,
                offset + end,
                class_of(scope),
            );
            if stack.apply(&op).is_err() {
                return escape_html(code);
            }
            pos = end;
        }
        // 行尾剩下的部分
        let scope = stack.scopes.last().copied();
        push_run(
            &mut run,
            &mut out,
            code,
            offset + pos,
            offset + line.len(),
            class_of(scope),
        );
        offset += line.len();
    }
    flush_run(&mut run, &mut out, code);
    out
}

/// scope → CSS class。拿不到 scope（空栈）→ `hl-other`。
fn class_of(scope: Option<Scope>) -> &'static str {
    let Some(scope) = scope else {
        return "hl-other";
    };
    let name = scope.build_string();
    for (key, class) in CLASS_TABLE {
        // 按**点分段**匹配：`keyword` 命中 `keyword.control`，但不命中 `keywordfoo`
        if let Some(rest) = name.strip_prefix(key) {
            if rest.is_empty() || rest.starts_with('.') {
                return class;
            }
        }
    }
    "hl-other"
}

/// 把一段源码并进当前 run；class 变了就先把上一段吐出来。
fn push_run(
    run: &mut Option<(&'static str, usize, usize)>,
    out: &mut String,
    code: &str,
    start: usize,
    end: usize,
    class: &'static str,
) {
    if start >= end {
        return;
    }
    match run {
        // 同类且首尾相接 → 合成一个 span（不然 HTML 体积爆炸）
        Some((c, _, e)) if *c == class && *e == start => *e = end,
        _ => {
            flush_run(run, out, code);
            *run = Some((class, start, end));
        }
    }
}

/// 吐出当前 run：一个 `<span class="hl-xxx">转义后的文本</span>`。
fn flush_run(run: &mut Option<(&'static str, usize, usize)>, out: &mut String, code: &str) {
    let Some((class, start, end)) = run.take() else {
        return;
    };
    out.push_str("<span class=\"");
    out.push_str(class);
    out.push_str("\">");
    escape_html_into(out, &code[start..end]);
    out.push_str("</span>");
}

/// HTML 转义（`&` `<` `>` `"`）。
fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    escape_html_into(&mut out, text);
    out
}

fn escape_html_into(out: &mut String, text: &str) {
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 剥掉 HTML 标签并反转义（测试用）。
    fn strip_tags(html: &str) -> String {
        let mut out = String::new();
        let mut in_tag = false;
        for ch in html.chars() {
            match ch {
                '<' => in_tag = true,
                '>' => in_tag = false,
                _ if !in_tag => out.push(ch),
                _ => {}
            }
        }
        out.replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&amp;", "&")
    }

    /// 高亮后的可见文本必须与源码**逐字一致**。
    #[test]
    fn 高亮后文本与源码逐字一致() {
        // 第一段是 render.rs 里的验收用例原文（前端靠它对齐光标偏移）
        for code in [
            "fn main() { let x = 1 < 2 && 3 > 2; }\n",
            "fn main() {\n\tlet s = \"中<文&符\"; // 注释\n\tif a < b && c > d {}\n}\n",
            "",
        ] {
            let html = highlight_code("rust", code);
            assert_eq!(strip_tags(&html), code, "高亮后文本变了：{html}");
        }
    }

    /// 语言不认识 → 纯文本（没有 span），但仍然要转义。
    #[test]
    fn 未知语言返回纯文本() {
        let html = highlight_code("不存在的语言", "x < y");
        assert!(!html.contains("class=\"hl-"), "不该有 span：{html}");
        assert!(html.contains("&lt;"), "没有转义：{html}");
        assert_eq!(strip_tags(&html), "x < y");
    }

    /// 特殊字符必须转义（否则会被当成 HTML 标签）。
    #[test]
    fn 特殊字符被转义() {
        let html = highlight_code("rust", "a < b && c");
        assert!(html.contains("&lt;"), "没有转义 <：{html}");
        assert!(html.contains("&amp;"), "没有转义 &：{html}");
        assert!(!html.contains("a < b"), "有裸的 <：{html}");
    }

    /// 关键字要能认出来。
    #[test]
    fn 能识别出关键字() {
        let html = highlight_code("rust", "fn main() {}");
        assert!(
            html.contains("class=\"hl-keyword\""),
            "没认成关键字：{html}"
        );
    }

    /// 别名和正式名输出必须一样。
    #[test]
    fn 别名可用() {
        let code = "fn main() { let x = 1; }";
        assert_eq!(highlight_code("rs", code), highlight_code("rust", code));
    }

    /// 语言名带属性（```rust,ignore / ```js title="x"）→ 取第一段。
    #[test]
    fn 语言名带属性时取第一段() {
        let code = "fn main() {}";
        assert_eq!(
            highlight_code("rust,ignore", code),
            highlight_code("rust", code)
        );
        assert_eq!(
            highlight_code("js title=\"x\"", "var a = 1;"),
            highlight_code("js", "var a = 1;")
        );
    }

    /// 相邻同类 token 合并成一个 span（不然 HTML 体积爆炸）。
    #[test]
    fn 相邻同类token合并() {
        let html = highlight_code("rust", "let x = 1;");
        assert_eq!(
            html.matches("class=\"hl-").count(),
            html.matches("</span>").count(),
            "span 没有闭合：{html}"
        );
        assert!(
            html.contains("<span class=\"hl-keyword\">let</span>"),
            "{html}"
        );
    }

    /// 纯文本语言不高亮。
    #[test]
    fn 纯文本不高亮() {
        let html = highlight_code("text", "abc < def");
        assert!(!html.contains("class=\"hl-"), "不该有 span：{html}");
        assert_eq!(strip_tags(&html), "abc < def");
    }

    /// 别名表里 **syntect 默认语法集确实有**的语言都要能高亮。
    #[test]
    fn 有语法的语言都能高亮() {
        for lang in [
            "rs", "js", "py", "c", "cpp", "hpp", "cs", "go", "java", "rb", "php", "sh", "html",
            "xml", "css", "json", "yaml", "sql", "md", "diff", "lua", "r", "perl", "scala", "make",
        ] {
            let html = highlight_code(lang, "x");
            assert!(html.contains("class=\"hl-"), "{lang} 没有高亮：{html}");
        }
    }
}
