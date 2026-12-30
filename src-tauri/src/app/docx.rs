//! 最小 docx：标题、段落、列表、代码、加粗、斜体、链接、文档旁边已有的图片。
//! STORE 方式打包，不引入压缩库。用户点导出才走这里。

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

#[cfg(test)]
pub fn export_docx(text: &str, doc_dir: &Path) -> Vec<u8> {
    export_checked(text, doc_dir, None).unwrap()
}

/// 与编辑器实际渲染的图片逐一对照。Word 无法嵌入的图片不能静默退化为替代文本。
pub fn export_checked(
    text: &str,
    doc_dir: &Path,
    sources: Option<&[String]>,
) -> Result<Vec<u8>, String> {
    let mut images: Vec<(String, Vec<u8>)> = Vec::new();
    let mut links = WordLinks::default();
    let body = blocks_xml(text, doc_dir, &mut images, &mut links);
    if let Some(sources) = sources {
        if sources.len() != images.len() {
            return Err(format!("Word 仅能嵌入文稿目录内的 PNG/JPEG 图片（最多 20 张，每张不超过 8 MB）。当前 {} 张中只能嵌入 {} 张，请检查图片或改用 HTML。",sources.len(),images.len()));
        }
        for (url, (_, bytes)) in sources.iter().zip(&images) {
            let path =
                resolve_image(doc_dir, url).ok_or("Word 无法读取图片，请检查路径或改用 HTML")?;
            if std::fs::read(path).as_ref().ok() != Some(bytes) {
                return Err("图片内容已变化，请重新打开核对后导出".into());
            }
        }
    }
    let mut rels = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
"#,
    );
    let mut overrides = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="jpg" ContentType="image/jpeg"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
"#,
    );
    let mut doc_rels = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
"#,
    );
    // WPS 默认在第一次保存时按显示尺寸重采样。保留嵌入原图，便于后续放大和打印。
    doc_rels.push_str(r#"<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>"#);
    let settings = r#"<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat><w:doNotAutoCompressPictures/></w:settings>"#;
    doc_rels.push_str(r#"<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>"#);
    // macOS WPS 未指定中文正文时会在编辑后写入缺失的宋体。
    let east_asia = if cfg!(target_os = "macos") {
        r#"<w:rFonts w:eastAsia="Songti SC"/>"#
    } else {
        ""
    };
    // 行距使用倍数，避免更换中文字体或混排上标时固定行高裁切。间距由 Word 排版，不向文本补空格。
    let mut styles = format!(
        r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:widowControl/><w:kinsoku/><w:autoSpaceDE/><w:autoSpaceDN/><w:spacing w:after="100" w:line="336" w:lineRule="auto"/></w:pPr><w:rPr>{east_asia}<w:sz w:val="22"/></w:rPr></w:style>"#,
    );
    for (idx, size) in [36, 30, 27, 25, 24, 23].into_iter().enumerate() {
        let level = idx + 1;
        let (before, after) = match level {
            1 => (360, 180),
            2 => (320, 120),
            _ => (240, 80),
        };
        styles.push_str(&format!(r#"<w:style w:type="paragraph" w:styleId="Heading{level}"><w:name w:val="heading {level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="{before}" w:after="{after}" w:line="288" w:lineRule="auto"/><w:outlineLvl w:val="{idx}"/></w:pPr><w:rPr><w:b/><w:sz w:val="{size}"/></w:rPr></w:style>"#));
    }
    styles.push_str("</w:styles>");
    for (i, (name, _)) in images.iter().enumerate() {
        let id = format!("rIdImg{}", i + 1);
        doc_rels.push_str(&format!(
            r#"<Relationship Id="{id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/{name}"/>"#
        ));
    }
    for (id, url) in &links.external {
        doc_rels.push_str(&format!(
            r#"<Relationship Id="{id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="{}" TargetMode="External"/>"#,
            escape_attr(url)
        ));
    }
    doc_rels.push_str("</Relationships>");
    rels.push_str("</Relationships>");
    overrides.push_str("</Types>");

    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body>
{body}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>
</w:body>
</w:document>"#
    );

    let mut files: Vec<(String, Vec<u8>)> = vec![
        ("[Content_Types].xml".into(), overrides.into_bytes()),
        ("_rels/.rels".into(), rels.into_bytes()),
        ("word/document.xml".into(), document.into_bytes()),
        ("word/styles.xml".into(), styles.into_bytes()),
        ("word/settings.xml".into(), settings.as_bytes().to_vec()),
        ("word/_rels/document.xml.rels".into(), doc_rels.into_bytes()),
    ];
    for (name, bytes) in images {
        files.push((format!("word/media/{name}"), bytes));
    }
    Ok(zip_store(&files))
}

/// 中文文内目标映射为短书签名，链接与标题的先后顺序不影响编号。
#[derive(Default)]
struct WordLinks {
    external: Vec<(String, String)>,
    numbers: HashMap<String, usize>,
    defined: HashSet<String>,
    next: HashMap<String, usize>,
}

impl WordLinks {
    fn number(&mut self, key: &str) -> usize {
        let id = self.numbers.len() + 1;
        *self.numbers.entry(key.to_owned()).or_insert(id)
    }

    fn link(&mut self, url: &str, label: &str) -> String {
        let text = run(&escape(label), "link");
        if let Some(fragment) = url.strip_prefix('#') {
            let key = percent_encoding::percent_decode_str(fragment).decode_utf8_lossy();
            if key.is_empty() {
                return text;
            }
            let id = self.number(&key);
            return format!(r#"<w:hyperlink w:anchor="MoSection{id}">{text}</w:hyperlink>"#);
        }
        let id = format!("rIdH{}", self.external.len() + 1);
        self.external.push((id.clone(), url.to_owned()));
        format!(r#"<w:hyperlink r:id="{id}">{text}</w:hyperlink>"#)
    }

    fn heading(&mut self, label: &str, runs: String) -> String {
        let base = label.split_whitespace().collect::<Vec<_>>().join("-").to_lowercase();
        if base.is_empty() {
            return runs;
        }
        let n = self.next.entry(base.clone()).or_default();
        let mut key = if *n == 0 { base.clone() } else { format!("{base}-{n}") };
        while self.defined.contains(&key) || matches!(key.as_str(), "content" | "print-root") {
            *n += 1;
            key = format!("{base}-{n}");
        }
        *n += 1;
        self.bookmark(key, runs)
    }

    fn bookmark(&mut self, key: String, runs: String) -> String {
        if key.is_empty() || !self.defined.insert(key.clone()) {
            return runs;
        }
        let id = self.number(&key);
        format!(r#"<w:bookmarkStart w:id="{id}" w:name="MoSection{id}"/>{runs}<w:bookmarkEnd w:id="{id}"/>"#)
    }
}

fn blocks_xml(
    text: &str,
    doc_dir: &Path,
    images: &mut Vec<(String, Vec<u8>)>,
    links: &mut WordLinks,
) -> String {
    let mut out = String::new();
    let has_fragments = text.contains("](#") || text.contains("](<#");
    let mut lines = text.split('\n').peekable();
    while let Some(line) = lines.next() {
        let trimmed = line.trim_end_matches('\r');
        if let Some((fence, lang)) = code_fence(trimmed) {
            let mut body = Vec::new();
            for l in lines.by_ref() {
                let l = l.trim_end_matches('\r');
                if l.trim_start().starts_with(fence)
                    && l.trim().bytes().all(|b| b == fence.as_bytes()[0])
                    && l.len() - l.trim_start().len() <= 3
                {
                    break;
                }
                body.push(l);
            }
            let code = body.join("\n");
            if lang == "mermaid" {
                out.push_str(&para(&run("Mermaid 图", "b"), "p"));
            }
            out.push_str(&para(&escape(&code), "code"));
            continue;
        }
        if let Some(rest) = trimmed.trim().strip_prefix("[^") {
            if let Some((id, def)) = rest.split_once("]:") {
                let runs = format!(
                    "{}{}",
                    run(&escape(&format!("[{id}] ")), "sup"),
                    inlines(def.trim(), doc_dir, images, links)
                );
                out.push_str(&para(&runs, "p"));
                continue;
            }
        }
        if trimmed.trim().is_empty() {
            continue;
        }
        if let Some((level, title)) = heading(trimmed) {
            let mut runs = inlines(title, doc_dir, images, links);
            if has_fragments {
                let label = super::outline::heading_label(trimmed, level)
                    .unwrap_or_else(|| title.to_owned());
                runs = links.heading(&label, runs);
            }
            out.push_str(&para(&runs, &format!("h{level}")));
            continue;
        }
        if is_image_line(trimmed) {
            let image = trimmed.trim_end();
            let (token, kind) = if let Some(raw) = image.strip_suffix("<!-- mo-image:center -->") {
                (raw, "image-center")
            } else if let Some(raw) = image.strip_suffix("<!-- mo-image:right -->") {
                (raw, "image-right")
            } else {
                (image, "p")
            };
            out.push_str(&para(&inlines(token, doc_dir, images, links), kind));
            continue;
        }
        if trimmed.trim() == "$$" {
            let mut math = String::new();
            for l in lines.by_ref() {
                let t = l.trim_end_matches('\r');
                if t.trim() == "$$" {
                    break;
                }
                if !math.is_empty() {
                    math.push('\n');
                }
                math.push_str(t);
            }
            out.push_str(&math_xml(&escape(&math)));
            continue;
        }
        if is_md_table(trimmed, lines.peek().copied()) {
            let mut rows = vec![split_cells(trimmed)];
            let spec = split_cells(lines.next().unwrap());
            while let Some(n) = lines.peek() {
                let t = n.trim_end_matches('\r');
                if t.trim().is_empty() || !t.contains('|') {
                    break;
                }
                rows.push(split_cells(lines.next().unwrap().trim_end_matches('\r')));
            }
            // 可选的列宽注释属于表格。不能泄漏到正文，也不能吞掉任意 HTML 注释。
            let mut widths = Vec::new();
            loop {
                let mut probe = lines.clone();
                let Some(line) = probe.find(|l| !l.trim().is_empty()) else { break };
                let Some(raw) = line.trim().strip_prefix("<!-- mo-cols:").and_then(|v| v.strip_suffix("-->")) else { break };
                let Ok(parsed) = raw.split(',').map(|n| n.trim().parse::<u32>()).collect::<Result<Vec<_>, _>>() else { break };
                widths = parsed;
                lines = probe;
            }
            out.push_str(&table_xml(&rows, &spec, &widths, doc_dir, images, links));
            continue;
        }
        if list_marker(trimmed).is_some() {
            let mut items = vec![trimmed.to_string()];
            while let Some(n) = lines.peek() {
                if list_marker(n.trim_end_matches('\r')).is_some() {
                    items.push(lines.next().unwrap().trim_end_matches('\r').to_string());
                } else {
                    break;
                }
            }
            for item in items {
                let body = list_marker(&item).unwrap_or(&item);
                out.push_str(&para(&inlines(body, doc_dir, images, links), "li"));
            }
            continue;
        }
        let mut buf = trimmed.to_string();
        while let Some(n) = lines.peek() {
            let t = n.trim_end_matches('\r');
            if t.trim().is_empty()
                || code_fence(t).is_some()
                || t.trim() == "$$"
                || t.trim_start().starts_with('|')
                || heading(t).is_some()
                || list_marker(t).is_some()
                || is_image_line(t)
            {
                break;
            }
            buf.push(' ');
            buf.push_str(lines.next().unwrap().trim_end_matches('\r').trim());
        }
        out.push_str(&para(&inlines(&buf, doc_dir, images, links), "p"));
    }
    if out.is_empty() {
        out.push_str(&para("", "p"));
    }
    out
}

fn code_fence(line: &str) -> Option<(&str, &str)> {
    let t = line.trim_start_matches(' ');
    let c = *t.as_bytes().first()?;
    if line.len() - t.len() > 3 || !matches!(c, b'`' | b'~') {
        return None;
    }
    let n = t.bytes().take_while(|v| *v == c).count();
    if n < 3 || (c == b'`' && t[n..].contains('`')) {
        return None;
    }
    Some((&t[..n], t[n..].trim()))
}

fn is_sep_row(line: &str) -> bool {
    // 与编辑器解析一致，允许 :--、--: 等短对齐标记，逐列校验。
    line.contains('|') && split_cells(line).iter().all(|cell| {
        let bare = cell.strip_prefix(':').unwrap_or(cell);
        let bare = bare.strip_suffix(':').unwrap_or(bare);
        !bare.is_empty() && bare.bytes().all(|b| b == b'-')
    })
}

fn is_md_table(line: &str, next: Option<&str>) -> bool {
    line.contains('|') && !is_sep_row(line) && next.map(is_sep_row).unwrap_or(false)
}

fn split_cells(line: &str) -> Vec<String> {
    let trimmed = line.trim();
    if !trimmed.contains('|') {
        return vec![trimmed.to_string()];
    }
    // GFM 的首/尾竖线都可选：`a | b`、`| a | b |`、`| a | b`、`a | b |` 是同一套列。
    let mut cells = Vec::new();
    let mut cell = String::new();
    let mut chars = trimmed
        .strip_prefix('|')
        .unwrap_or(trimmed)
        .chars()
        .peekable();
    let mut ended = false;
    while let Some(ch) = chars.next() {
        ended = false;
        match ch {
            '\\' if matches!(chars.peek(), Some('|' | '\\')) => cell.push(chars.next().unwrap()),
            '|' => {
                cells.push(cell.trim().to_string());
                cell.clear();
                ended = true;
            }
            _ => cell.push(ch),
        }
    }
    if !ended {
        cells.push(cell.trim().to_string());
    }
    cells
}

fn table_xml(
    rows: &[Vec<String>],
    spec: &[String],
    widths: &[u32],
    doc_dir: &Path,
    images: &mut Vec<(String, Vec<u8>)>,
    links: &mut WordLinks,
) -> String {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
    let weights: Vec<_> = (0..columns)
        .map(|i| {
            rows.iter()
                .filter_map(|row| row.get(i))
                .map(|v| v.chars().count())
                .max()
                .unwrap_or(0)
                .clamp(6, 24)
        })
        .collect();
    let weights = if widths.iter().any(|&w| w != 0) {
        let assigned = widths.iter().take(columns).map(|&w| w.min(1200) as usize).sum::<usize>();
        let remaining = columns - widths.iter().take(columns).filter(|&&w| w != 0).count();
        let auto = (642usize.saturating_sub(assigned) / remaining.max(1)).max(48);
        (0..columns).map(|i| match widths.get(i) {
            Some(&w) if w > 0 => w.clamp(48,1200) as usize,
            _ => auto,
        }).collect()
    } else {
        weights
    };
    let total: usize = weights.iter().sum();
    let mut t = String::from(
        r#"<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders><w:bottom w:val="single" w:sz="6" w:color="8B9691"/><w:insideH w:val="single" w:sz="4" w:color="DDE3DF"/></w:tblBorders></w:tblPr><w:tblGrid>"#,
    );
    for weight in weights {
        t.push_str(&format!(r#"<w:gridCol w:w="{}"/>"#, 9638 * weight / total));
    }
    t.push_str("</w:tblGrid>");
    for (index, row) in rows.iter().enumerate() {
        t.push_str("<w:tr><w:trPr><w:cantSplit/>");
        if index == 0 {
            t.push_str("<w:tblHeader/>");
        }
        t.push_str("</w:trPr>");
        for (i, cell) in row.iter().enumerate() {
            let align = match spec.get(i).map(|s| (s.starts_with(':'), s.ends_with(':'))) {
                Some((true, true)) => "center",
                Some((false, true)) => "right",
                _ => "left",
            };
            t.push_str("<w:tc>");
            if index == 0 {
                t.push_str(r#"<w:tcPr><w:shd w:val="clear" w:fill="EBF1ED"/></w:tcPr>"#);
            }
            t.push_str(&format!(r#"<w:p><w:pPr><w:spacing w:before="60" w:after="60"/><w:jc w:val="{align}"/></w:pPr>"#));
            t.push_str(&inlines(cell, doc_dir, images, links));
            t.push_str("</w:p></w:tc>");
        }
        t.push_str("</w:tr>");
    }
    t.push_str("</w:tbl>");
    t
}

fn math_xml(inner: &str) -> String {
    let chars: Vec<char> = inner.chars().collect();
    let mut body = String::new();
    let mut plain = String::new();
    let mut i = 0;
    while i < chars.len() {
        let op = chars[i];
        if (op == '^' || op == '_') && !plain.is_empty() {
            let base = plain.pop().unwrap_or(' ');
            if !plain.is_empty() {
                body.push_str(&format!(
                    r#"<m:r><m:t xml:space="preserve">{}</m:t></m:r>"#,
                    escape(&plain)
                ));
                plain.clear();
            }
            i += 1;
            let script = if i < chars.len() && chars[i] == '{' {
                i += 1;
                let start = i;
                while i < chars.len() && chars[i] != '}' {
                    i += 1;
                }
                let s: String = chars[start..i].iter().collect();
                if i < chars.len() {
                    i += 1;
                }
                s
            } else if i < chars.len() {
                let c = chars[i];
                i += 1;
                c.to_string()
            } else {
                String::new()
            };
            let (tag, slot) = if op == '^' {
                ("sSup", "sup")
            } else {
                ("sSub", "sub")
            };
            body.push_str(&format!(
                r#"<m:{tag}><m:e><m:r><m:t>{}</m:t></m:r></m:e><m:{slot}><m:r><m:t>{}</m:t></m:r></m:{slot}></m:{tag}>"#,
                escape(&base.to_string()),
                escape(&script)
            ));
            continue;
        }
        plain.push(op);
        i += 1;
    }
    if !plain.is_empty() {
        body.push_str(&format!(
            r#"<m:r><m:t xml:space="preserve">{}</m:t></m:r>"#,
            escape(&plain)
        ));
    }
    format!(
        r#"<w:p><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">{body}</m:oMath></w:p>"#
    )
}

fn heading(line: &str) -> Option<(u8, &str)> {
    let bytes = line.as_bytes();
    let mut n = 0;
    while n < bytes.len() && n < 6 && bytes[n] == b'#' {
        n += 1;
    }
    if n == 0 || n >= line.len() || !line[n..].starts_with(' ') && !line[n..].starts_with('\t') {
        return None;
    }
    Some((n as u8, line[n..].trim()))
}

fn list_marker(line: &str) -> Option<&str> {
    let t = line.trim_start();
    if let Some(rest) = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")) {
        return Some(rest);
    }
    let chars = t.chars();
    let mut num = String::new();
    for c in chars {
        if c.is_ascii_digit() {
            num.push(c);
        } else if c == '.' && !num.is_empty() {
            let prefix = num.len() + 1;
            let rest = t[prefix..].strip_prefix(' ')?;
            return Some(rest);
        } else {
            break;
        }
    }
    None
}

fn is_image_line(line: &str) -> bool {
    let t = line.trim();
    t.starts_with("![") || t.starts_with("<img")
}

fn para(inner: &str, kind: &str) -> String {
    if let Some(level) = kind.strip_prefix('h') {
        return format!(r#"<w:p><w:pPr><w:pStyle w:val="Heading{level}"/></w:pPr>{inner}</w:p>"#);
    }
    let ppr = match kind {
        "code" => {
            r#"<w:pPr><w:shd w:val="clear" w:fill="F4F4F4"/><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/><w:spacing w:line="276" w:lineRule="auto"/></w:pPr>"#
        }
        "li" => r#"<w:pPr><w:ind w:left="420"/></w:pPr>"#,
        "image-center" => r#"<w:pPr><w:jc w:val="center"/></w:pPr>"#,
        "image-right" => r#"<w:pPr><w:jc w:val="right"/></w:pPr>"#,
        _ => "",
    };
    if kind == "code" {
        let inner = inner.replace('\n', "</w:t><w:br/><w:t xml:space=\"preserve\">");
        return format!("<w:p>{ppr}<w:r><w:rPr><w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\"/></w:rPr><w:t xml:space=\"preserve\">{inner}</w:t></w:r></w:p>");
    }
    format!("<w:p>{ppr}{inner}</w:p>")
}

// Markdown 地址允许平衡的括号、反斜杠转义、尖括号及可选标题。
fn destination(tail: &str) -> Option<(usize, &str)> {
    let mut depth = 0;
    let mut escaped = false;
    let mut angle = tail.starts_with('<');
    let mut quote = None;
    let mut end = None;
    for (i, ch) in tail.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if angle {
            if ch == '>' {
                angle = false;
            }
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            continue;
        }
        if depth == 0 && ch.is_whitespace() && end.is_none() {
            end = Some(i)
        }
        if end.is_some() && matches!(ch, '"' | '\'') {
            quote = Some(ch);
            continue;
        }
        match ch {
            '(' => depth += 1,
            ')' if depth == 0 => {
                let url = &tail[..end.unwrap_or(i)];
                return Some((
                    i,
                    url.strip_prefix('<')
                        .and_then(|s| s.strip_suffix('>'))
                        .unwrap_or(url),
                ));
            }
            ')' => depth -= 1,
            _ => {}
        }
    }
    None
}

fn inlines(
    src: &str,
    doc_dir: &Path,
    images: &mut Vec<(String, Vec<u8>)>,
    links: &mut WordLinks,
) -> String {
    let mut out = String::new();
    let b = src.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i..].starts_with(b"<a ") {
            if let Some((tag, rest)) = src[i..].split_once('>') {
                if rest.starts_with("</a>") {
                    if let Some(name) = attr(tag, " id").or_else(|| attr(tag, " name")) {
                        out.push_str(&links.bookmark(name.to_owned(), String::new()));
                        i += tag.len() + "></a>".len();
                        continue;
                    }
                }
            }
        }
        if b[i..].starts_with(b"<img") {
            if let Some(end) = src[i..].find('>') {
                let tag = &src[i..i + end + 1];
                out.push_str(&image_or_text(tag, doc_dir, images));
                i += end + 1;
                continue;
            }
        }
        if b[i..].starts_with(b"![") {
            if let Some(rel) = src[i..].find("](") {
                if let Some((close, url)) = destination(&src[i + rel + 2..]) {
                    let alt = &src[i + 2..i + rel];
                    i += rel + close + 3;
                    let rest = &src[i..];
                    let width = rest.trim_start_matches([' ', '\t']).strip_prefix("{width=")
                        .and_then(|s| s.split_once('}'))
                        .and_then(|(n, tail)| {
                            let pixels = n.parse::<u32>().ok()?;
                            i = src.len() - tail.len();
                            Some(pixels)
                        });
                    out.push_str(&image_or_text_url(url.trim(), alt, doc_dir, images, width));
                    continue;
                }
            }
        }
        if b[i..].starts_with(b"**") {
            if let Some(end) = src[i + 2..].find("**") {
                out.push_str(&run(&escape(&src[i + 2..i + 2 + end]), "b"));
                i = i + 2 + end + 2;
                continue;
            }
        }
        if b[i] == b'*' {
            if let Some(end) = src[i + 1..].find('*') {
                if end > 0 {
                    out.push_str(&run(&escape(&src[i + 1..i + 1 + end]), "i"));
                    i = i + 1 + end + 1;
                    continue;
                }
            }
        }
        if b[i] == b'`' {
            if let Some(end) = src[i + 1..].find('`') {
                out.push_str(&run(&escape(&src[i + 1..i + 1 + end]), "code"));
                i = i + 1 + end + 1;
                continue;
            }
        }
        if b[i..].starts_with(b"~~") {
            if let Some(end) = src[i + 2..].find("~~") {
                out.push_str(&run(&escape(&src[i + 2..i + 2 + end]), "strike"));
                i = i + 2 + end + 2;
                continue;
            }
        }
        if b[i..].starts_with(b"==") {
            if let Some(end) = src[i + 2..].find("==") {
                out.push_str(&run(&escape(&src[i + 2..i + 2 + end]), "mark"));
                i = i + 2 + end + 2;
                continue;
            }
        }
        if b[i..].starts_with(b"[^") {
            if let Some(end) = src[i + 2..].find(']') {
                let id = &src[i + 2..i + 2 + end];
                if !id.is_empty() && !id.contains('\n') {
                    out.push_str(&run(&escape(&format!("[{id}]")), "sup"));
                    i = i + 2 + end + 1;
                    continue;
                }
            }
        }
        if b[i] == b'[' {
            if let Some(mid) = src[i..].find("](") {
                if let Some((close, url)) = destination(&src[i + mid + 2..]) {
                    let label = &src[i + 1..i + mid];
                    out.push_str(&links.link(url.trim(), label));
                    i += mid + close + 3;
                    continue;
                }
            }
        }
        // 只合并相邻的纯文字。拼接 XML 会让前一段粗体或斜体泄漏到后文。
        let start = i;
        i += src[i..].chars().next().unwrap().len_utf8();
        while i < b.len() && !b"<!*`~=[".contains(&b[i]) {
            i += 1;
        }
        out.push_str(&run(&escape(&src[start..i]), ""));
    }
    out
}

fn run(text: &str, kind: &str) -> String {
    if text.is_empty() && kind.is_empty() {
        return String::new();
    }
    let rpr = match kind {
        "b" => "<w:rPr><w:b/></w:rPr>",
        "i" => "<w:rPr><w:i/></w:rPr>",
        "code" => "<w:rPr><w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\"/></w:rPr>",
        "link" => "<w:rPr><w:color w:val=\"0563C1\"/><w:u w:val=\"single\"/></w:rPr>",
        "strike" => "<w:rPr><w:strike/></w:rPr>",
        "mark" => "<w:rPr><w:highlight w:val=\"yellow\"/></w:rPr>",
        "sup" => "<w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr>",
        _ => "",
    };
    format!("<w:r>{rpr}<w:t xml:space=\"preserve\">{text}</w:t></w:r>")
}

fn image_or_text(tag: &str, doc_dir: &Path, images: &mut Vec<(String, Vec<u8>)>) -> String {
    let url = attr(tag, "src").unwrap_or("");
    let alt = attr(tag, "alt").unwrap_or("");
    image_or_text_url(
        url,
        alt,
        doc_dir,
        images,
        attr(tag, "width").and_then(|x| x.parse().ok()),
    )
}

// 仅从 PNG IHDR / JPEG SOF 取尺寸，不解压或重采样图片。
fn image_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(12..16)? == b"IHDR" {
        return Some((
            u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?),
            u32::from_be_bytes(bytes.get(20..24)?.try_into().ok()?),
        ));
    }
    let mut rest = bytes.strip_prefix(&[255, 216])?;
    while !rest.is_empty() {
        rest = rest.strip_prefix(&[255])?;
        let marker = *rest.first()?;
        rest = rest.get(1..)?;
        if matches!(marker, 0xda | 0xd9) {
            break;
        }
        let n = u16::from_be_bytes(rest.get(..2)?.try_into().ok()?) as usize;
        if n < 2 {
            break;
        }
        let segment = rest.get(..n)?;
        if matches!(marker,0xc0..=0xc3|0xc5..=0xc7|0xc9..=0xcb|0xcd..=0xcf) {
            return Some((
                u16::from_be_bytes(segment.get(5..7)?.try_into().ok()?) as u32,
                u16::from_be_bytes(segment.get(3..5)?.try_into().ok()?) as u32,
            ));
        }
        rest = rest.get(n..)?;
    }
    None
}

fn image_or_text_url(
    url: &str,
    alt: &str,
    doc_dir: &Path,
    images: &mut Vec<(String, Vec<u8>)>,
    width: Option<u32>,
) -> String {
    if images.len() >= 20 {
        return run(&escape(alt), "");
    }
    let Some(path) = resolve_image(doc_dir, url) else {
        return run(&escape(if alt.is_empty() { url } else { alt }), "");
    };
    let Ok(bytes) = std::fs::read(&path) else {
        return run(&escape(if alt.is_empty() { url } else { alt }), "");
    };
    if bytes.len() > 8_000_000 {
        return run(&escape(alt), "");
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let ext = if ext == "jpg" || ext == "jpeg" || ext == "png" {
        ext
    } else {
        "png".into()
    };
    let name = format!("image{}.{}", images.len() + 1, ext);
    let id = format!("rIdImg{}", images.len() + 1);
    let (w, h) = image_size(&bytes)
        .filter(|(w, h)| *w != 0 && *h != 0)
        .unwrap_or((336, 252));
    let scale = (width.unwrap_or(w).clamp(1, 620) as f64 / w as f64).min(880.0 / h as f64);
    let cx = ((w as f64 * scale * 9525.).round() as u64).max(1);
    let cy = ((h as f64 * scale * 9525.).round() as u64).max(1);
    let description = escape_attr(alt);
    images.push((name, bytes));
    format!(
        r#"<w:r><w:drawing><wp:inline><wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="{n}" name="img" descr="{description}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="img"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"#,
        n = images.len()
    )
}

fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let key = format!("{name}=\"");
    let i = tag.find(&key)?;
    let rest = &tag[i + key.len()..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

/// Word 导出只认写入器能正确声明/命名的图片格式（见 `[Content_Types].xml`）。
const DOCX_IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg"];

/// 解析 Markdown 里的图片地址：只允许文档目录内的相对路径图片。
///
/// 先拒绝空串、`..`、绝对路径、盘符/前缀、网络/data 等 scheme，再对文档目录和候选文件
/// 都做 canonicalize，确认真实路径仍在文档目录内（符号链接逃逸会被拦下），
/// 最后要求请求路径与真实文件都在图片扩展名白名单内。
fn resolve_image(doc_dir: &Path, url: &str) -> Option<PathBuf> {
    let decoded = super::media::local_image_url(url.trim());
    let url = decoded.as_ref();
    if url.is_empty() || url.contains("..") || url.contains('\0') {
        return None;
    }
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("asset:")
        || lower.starts_with("file:")
        || lower.starts_with("//")
    {
        return None;
    }
    let rel = Path::new(url);
    if rel.is_absolute() {
        return None;
    }
    // 只接受普通相对段：`./a.png`、`a/./b.png`、`C:/x.png`、UNC 前缀等一律拒绝。
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let ext = rel
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !DOCX_IMAGE_EXTS.contains(&ext.as_str()) {
        return None;
    }
    // 文档目录 canonicalize 失败（不存在/无权限）时宁可不嵌图，也不去猜路径。
    let doc_root = doc_dir.canonicalize().ok()?;
    if !doc_root.is_dir() {
        return None;
    }
    let real = doc_root.join(rel).canonicalize().ok()?;
    if !real.starts_with(&doc_root) || !real.is_file() {
        return None;
    }
    // 真实文件也必须在白名单内：防文档目录内 `.png -> .txt` 这类符号链接。
    let real_ext = real
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !DOCX_IMAGE_EXTS.contains(&real_ext.as_str()) {
        return None;
    }
    Some(real)
}

fn escape(s: &str) -> String {
    s.chars()
        .filter(|&ch| {
            matches!(ch, '\t' | '\n' | '\r') || (ch >= ' ' && ch != '\u{fffe}' && ch != '\u{ffff}')
        })
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn escape_attr(s: &str) -> String {
    escape(s).replace('"', "&quot;")
}

fn zip_store(files: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in files {
        let name_b = name.as_bytes();
        let crc = crc32(data);
        let local_at = out.len() as u32;
        out.extend_from_slice(&0x04034b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // store
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0x21u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_b);
        out.extend_from_slice(data);

        central.extend_from_slice(&0x02014b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0x21u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&local_at.to_le_bytes());
        central.extend_from_slice(name_b);
    }
    let central_at = out.len() as u32;
    out.extend_from_slice(&central);
    let count = files.len() as u16;
    out.extend_from_slice(&0x06054b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&(central.len() as u32).to_le_bytes());
    out.extend_from_slice(&central_at.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffffffffu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb88320 & mask);
        }
    }
    !crc
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docx_是_zip_且含标题() {
        let bytes = export_docx(
            "# 标题\n\n一段 **加粗** 和 *斜体*。\n\n- 一项\n",
            Path::new("/tmp/no-such-doc"),
        );
        assert_eq!(&bytes[..2], b"PK");
        let xml = String::from_utf8_lossy(&bytes);
        assert!(xml.contains("标题") || bytes.windows(6).any(|w| w == "标题".as_bytes()));
        // stored uncompressed, the heading text is inside the zip bytes
        assert!(bytes
            .windows(b"outlineLvl".len())
            .any(|w| w == b"outlineLvl"));
    }

    #[test]
    fn docx_表格和公式是对象() {
        let bytes = export_docx(
            "| 左 | 右 |\n| --- | --- |\n| 甲 | 乙 |\n\n$$\ne=mc^2\n$$\n",
            Path::new("/tmp/no-such-doc"),
        );
        let xml = String::from_utf8_lossy(&bytes);
        assert!(xml.contains("<w:tbl>"), "表格应是 w:tbl");
        assert!(xml.contains("<w:t xml:space=\"preserve\">甲</w:t>"));
        assert!(xml.contains("<m:oMath"), "公式应是 oMath");
        assert!(xml.contains("<m:sSup>"), "上标应是 sSup");
        assert!(xml.contains(">2<"));
    }

    fn table_cells(xml: &str) -> Vec<Vec<String>> {
        let Some(start) = xml.find("<w:tbl>") else {
            return Vec::new();
        };
        let Some(end) = xml[start..].find("</w:tbl>").map(|i| start + i) else {
            return Vec::new();
        };
        xml[start..end]
            .split("<w:tr>")
            .skip(1)
            .map(|row| {
                row.split("<w:tc>")
                    .skip(1)
                    .map(|cell| {
                        let mut text = String::new();
                        let mut rest = cell;
                        while let Some(i) = rest.find("<w:t xml:space=\"preserve\">") {
                            rest = &rest[i + "<w:t xml:space=\"preserve\">".len()..];
                            let Some(j) = rest.find("</w:t>") else { break };
                            text.push_str(&rest[..j]);
                            rest = &rest[j + "</w:t>".len()..];
                        }
                        text
                    })
                    .collect()
            })
            .collect()
    }

    #[test]
    fn 表格行切分兼容可选外框并去空白() {
        assert_eq!(split_cells("a | b | c"), vec!["a", "b", "c"]);
        assert_eq!(split_cells("| a | b |"), vec!["a", "b"]);
        assert_eq!(split_cells("| a | b"), vec!["a", "b"]);
        assert_eq!(split_cells("a | b"), vec!["a", "b"]);
        assert_eq!(split_cells("  | 甲 | 乙 |  "), vec!["甲", "乙"]);
        assert_eq!(split_cells("无竖线"), vec!["无竖线"]);
    }

    #[test]
    fn 表格判定要求表头含竖线且下一行是分隔行() {
        assert!(is_md_table("a | b", Some("--- | ---")));
        assert!(is_md_table("| 甲 | 乙 |", Some("| :-- | --: |")));
        assert!(!is_md_table("| 甲 | 乙 |", Some("| : | --- |")));
        assert!(is_md_table("| a | b |", Some("| --- | --- |")));
        assert!(!is_md_table("普通段落", Some("--- | ---")));
        assert!(!is_md_table("a | b", Some("普通段落")));
        assert!(!is_md_table("--- | ---", Some("--- | ---")));
    }

    #[test]
    fn docx_有无外框表格都保留全部单元格与列数() {
        let cases: Vec<(&str, Vec<Vec<&str>>)> = vec![
            (
                "a | b | c\n--- | --- | ---\n1 | 2 | 3\n",
                vec![vec!["a", "b", "c"], vec!["1", "2", "3"]],
            ),
            (
                "| a | b |\n| --- | --- |\n| 1 | 2 |\n",
                vec![vec!["a", "b"], vec!["1", "2"]],
            ),
            (
                "| a | b\n--- | ---\n1 | 2 |\n",
                vec![vec!["a", "b"], vec!["1", "2"]],
            ),
            (
                "a | b\n--- | ---\n1 | 2",
                vec![vec!["a", "b"], vec!["1", "2"]],
            ),
        ];
        for (md, expected) in cases {
            let bytes = export_docx(md, Path::new("/tmp/no-such-doc"));
            let xml = String::from_utf8_lossy(&bytes);
            let expected: Vec<Vec<String>> = expected
                .iter()
                .map(|row| row.iter().map(|s| s.to_string()).collect())
                .collect();
            assert_eq!(table_cells(&xml), expected, "md={md:?}\n{xml}");
            assert!(
                !xml.contains(">---<") && !xml.contains(":---"),
                "分隔行不应写成数据行：{xml}"
            );
            assert_eq!(
                xml.matches("<w:tc>").count(),
                expected.iter().map(Vec::len).sum::<usize>()
            );
        }
    }

    #[test]
    fn docx_无外框表格后的段落不被吞() {
        let bytes = export_docx(
            "a | b\n--- | ---\n1 | 2\n\n后记\n",
            Path::new("/tmp/no-such-doc"),
        );
        let xml = String::from_utf8_lossy(&bytes);
        assert_eq!(
            table_cells(&xml),
            vec![
                vec!["a".to_string(), "b".to_string()],
                vec!["1".to_string(), "2".to_string()]
            ]
        );
        assert!(
            xml.contains("<w:t xml:space=\"preserve\">后记</w:t>"),
            "{xml}"
        );
    }

    #[test]
    fn docx_链接是超链接_单元格保留加粗() {
        let bytes = export_docx(
            "看 [墨](https://example.com) 和 ~~删~~ 和 ==亮==\n\n| 列 |\n| --- |\n| **粗** |\n\n[^1]\n\n[^1]: 注\n",
            Path::new("/tmp/no-such-doc"),
        );
        let xml = String::from_utf8_lossy(&bytes);
        assert!(xml.contains("<w:hyperlink"), "{xml}");
        assert!(xml.contains("https://example.com"));
        assert!(xml.contains("<w:strike"));
        assert!(xml.contains("highlight"));
        assert!(xml.contains("superscript"));
        assert!(xml.contains("<w:b/>"));
    }

    fn zip_contains(haystack: &[u8], needle: &[u8]) -> bool {
        !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
    }

    #[test]
    fn docx_只嵌入文档目录内的白名单图片() {
        let root = std::env::temp_dir().join(format!("md_docx_img_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let doc_dir = root.join("doc");
        std::fs::create_dir_all(doc_dir.join("sub")).unwrap();
        std::fs::write(doc_dir.join("a.png"), b"PNG-INSIDE-A").unwrap();
        std::fs::write(doc_dir.join("inside-abs.png"), b"PNG-INSIDE-ABS").unwrap();
        std::fs::write(doc_dir.join("note.txt"), b"DOC-TXT").unwrap();
        let secret_txt = root.join("secret.txt");
        std::fs::write(&secret_txt, b"SECRET-TXT").unwrap();
        let secret_png = root.join("secret.png");
        std::fs::write(&secret_png, b"SECRET-PNG").unwrap();

        // 相对路径、白名单内的图片正常嵌入。
        let sized = export_docx("![图](<a.png>){width=96}\n", &doc_dir);
        assert!(!String::from_utf8_lossy(&sized).contains("{width="));
        assert!(String::from_utf8_lossy(&sized).contains("914400"));
        let embedded = export_docx("![图](a.png)\n", &doc_dir);
        assert!(
            zip_contains(&embedded, b"word/media/image1.png"),
            "相对路径图片应嵌入"
        );
        assert!(zip_contains(&embedded, b"PNG-INSIDE-A"));

        std::fs::write(doc_dir.join("图 1.png"), b"PNG-LOCAL-ENCODED").unwrap();
        let encoded = export_docx("![图](%E5%9B%BE%201.png)", &doc_dir);
        assert!(zip_contains(&encoded, b"PNG-LOCAL-ENCODED"));

        // 绝对路径（外部 .txt/.png）、`..` 穿越、网络/data URL，全部拒绝。
        let mut cases = vec![
            format!("![x]({})\n", secret_txt.display()),
            format!("![x]({})\n", secret_png.display()),
            format!("![x]({})\n", doc_dir.join("inside-abs.png").display()),
            "![x](../secret.png)\n".to_string(),
            "![x](../secret.txt)\n".to_string(),
            "![x](sub/../../secret.png)\n".to_string(),
            "![x](sub/../../secret.txt)\n".to_string(),
            "![x](https://example.com/a.png)\n".to_string(),
            "![x](http://example.com/a.png)\n".to_string(),
            "![x](data:image/png;base64,AAAA)\n".to_string(),
            "![x](note.txt)\n".to_string(),
        ];
        for md in cases.drain(..) {
            let out = export_docx(&md, &doc_dir);
            assert!(!zip_contains(&out, b"word/media/"), "不应嵌入图片：{md}");
            assert!(!zip_contains(&out, b"SECRET-TXT"), "不应读到外部文件：{md}");
            assert!(!zip_contains(&out, b"SECRET-PNG"), "不应读到外部文件：{md}");
            assert!(
                !zip_contains(&out, b"PNG-INSIDE-ABS"),
                "绝对路径也不应嵌入：{md}"
            );
            assert!(
                !zip_contains(&out, b"DOC-TXT"),
                "非白名单扩展名不应嵌入：{md}"
            );
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            // 符号链接指向文档目录之外：canonicalize 后不在 doc_dir 内，拒绝。
            let escape = doc_dir.join("escape.png");
            symlink(&secret_png, &escape).unwrap();
            let out = export_docx("![x](escape.png)\n", &doc_dir);
            assert!(!zip_contains(&out, b"word/media/"), "符号链接逃逸不应嵌入");
            assert!(
                !zip_contains(&out, b"SECRET-PNG"),
                "符号链接指向的外部文件不能被读入"
            );

            // 文档目录内指向 .txt 的 .png 别名：真实扩展名不在白名单，拒绝。
            let alias = doc_dir.join("alias.png");
            symlink(doc_dir.join("note.txt"), &alias).unwrap();
            let out = export_docx("![x](alias.png)\n", &doc_dir);
            assert!(
                !zip_contains(&out, b"word/media/"),
                "真实文件不是白名单图片时不应嵌入"
            );
            assert!(!zip_contains(&out, b"DOC-TXT"));
        }

        // 文档目录不存在 / 无法 canonicalize 时不嵌入也不 panic。
        let missing = root.join("no-such-doc-dir");
        let out = export_docx("![x](a.png)\n", &missing);
        assert!(!zip_contains(&out, b"word/media/"));

        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod product {
    use super::*;

    #[test]
    fn word_internal_links_share_bookmarks_and_keep_external_urls_separate() {
        let source = "[进入](#%E9%99%84%E5%BD%95-1) [外部](https://example.org/page#top)\n\n\
                      # 附录\n\n甲\n\n# **附录**\n\n乙\n\n[首节](#附录)\n\n\
                      [核对](#交付-qa)\n\n## 交付 QA\n\n[自定](#自定义)\n\n<a id=\"自定义\"></a>";
        let mut links = WordLinks::default();
        let xml = blocks_xml(source, Path::new("."), &mut vec![], &mut links);
        assert_eq!(links.external.len(), 1);
        assert_eq!(links.external[0].1, "https://example.org/page#top");
        assert!(xml.contains(r#"<w:hyperlink r:id="rIdH1">"#));
        assert_eq!(links.numbers.len(), 4);
        for name in ["附录", "附录-1", "交付-qa", "自定义"] {
            let number = links.numbers[name];
            let target = format!(r#"w:anchor="MoSection{number}""#);
            let start = format!(r#"<w:bookmarkStart w:id="{number}" w:name="MoSection{number}"/>"#);
            let end = format!(r#"<w:bookmarkEnd w:id="{number}"/>"#);
            assert_eq!(xml.matches(&target).count(), 1);
            assert_eq!(xml.matches(&start).count(), 1);
            assert_eq!(xml.matches(&end).count(), 1);
        }
        assert_eq!(links.numbers["附录-1"], 1);
        assert!(xml.find("甲").unwrap() < xml.find("w:name=\"MoSection1\"").unwrap());
        assert!(xml.find("乙").unwrap() > xml.find("w:name=\"MoSection1\"").unwrap());
    }

    #[test]
    fn mixed_table_links_and_style_boundaries() {
        assert_eq!(split_cells(r"| 甲\|乙 | 丙 |"), ["甲|乙", "丙"]);
        assert_eq!(split_cells(r"x | y\|"), ["x", "y|"]);
        let mut links = WordLinks::default();
        let xml = inlines(
            "**河**边[路线](https://example.org/walk(a))。",
            Path::new("."),
            &mut vec![],
            &mut links,
        );
        assert_eq!(links.external[0].1, "https://example.org/walk(a)");
        assert!(xml.contains("河</w:t></w:r><w:r><w:t xml:space=\"preserve\">边"));
        assert!(!xml.contains(")。"));
        assert_eq!(escape("甲\u{0001}乙"), "甲乙");
    }

    #[test]
    fn native_ratio_and_code_fences() {
        assert_eq!(
            image_size(&[255, 216, 255, 192, 0, 8, 8, 0, 90, 0, 160, 3]),
            Some((160, 90))
        );
        assert_eq!(image_size(&[255, 216, 255, 192, 0, 8]), None);
        let xml = blocks_xml(
            "~~~~md\n~~~\n正文\n~~~\n~~~~\n\n结尾",
            Path::new("."),
            &mut vec![],
            &mut WordLinks::default(),
        );
        assert_eq!(xml.matches("<w:br/>").count(), 2);
        assert_eq!(xml.matches("~~~").count(), 2);
        assert!(xml.contains("结尾"));
    }
}

#[test]
fn word_heading_and_repeating_table_header() {
    let b = export_docx(
        "# 一级\n\n###### 六级\n\n| A | B | C |\n|:---|:---:|---:|\n| 一 | 二 | 三 |",
        Path::new("."),
    );
    let xml = String::from_utf8_lossy(&b);
    for part in [
        r#"<w:pStyle w:val="Heading6"/>"#,
        r#"<w:outlineLvl w:val="5"/>"#,
        "<w:keepNext/>",
        "<w:widowControl/>",
        "<w:kinsoku/>",
        r#"<w:spacing w:after="100" w:line="336" w:lineRule="auto"/>"#,
        r#"w:before="320" w:after="120""#,
        "word/styles.xml",
        "<w:tblGrid>",
        r#"<w:jc w:val="center"/>"#,
        r#"<w:jc w:val="right"/>"#,
    ] {
        assert!(xml.contains(part), "{part}");
    }
    #[cfg(target_os = "macos")]
    assert!(xml.contains(r#"w:eastAsia="Songti SC""#));
    assert_eq!(xml.matches("<w:tblHeader/>").count(), 1);
    assert_eq!(xml.matches("<w:cantSplit/>").count(), 2);
}

#[test]
fn code_font_available_on_macos_and_windows() {
    let bytes = export_docx("正文含 `inline`\n\n```js\nconst a = 1\n```", Path::new("."));
    let xml = String::from_utf8_lossy(&bytes);
    assert_eq!(
        xml.matches(r#"<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>"#)
            .count(),
        2
    );
}

#[test]
fn preserve_original_pictures_when_resaving() {
    let bytes = export_docx("测试", Path::new("."));
    let xml = String::from_utf8_lossy(&bytes);
    for part in [
        r#"PartName="/word/settings.xml""#,
        r#"relationships/settings" Target="settings.xml""#,
        r#"w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14""#,
        "<w:doNotAutoCompressPictures/>",
    ] {
        assert!(xml.contains(part), "{part}");
    }
}
