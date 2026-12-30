//! 文件真实落盘、重开和收件检查。仅使用临时目录与库函数，不初始化 Tauri。
use super::{attachments, docx, export, files::DocSession};
use crate::doc::edit::MergeMode;
use std::fs;

#[test]
fn 跨目录交付两次回读清单和附件不变() {
    let dir = std::env::temp_dir().canonicalize().unwrap().join(format!(
        "mo-delivery-{}-{}",
        std::process::id(),
        crate::backup_timestamp()
    ));
    for name in ["原稿", "客户", "客户/副本"] {
        fs::create_dir_all(dir.join(name).join("附件")).unwrap();
    }
    let photo = "附件/交接 静图.png";
    let original = include_bytes!("../../icons/32x32.png");
    let other = include_bytes!("../../icons/128x128.png");
    let source = dir.join("原稿/清单.md");
    let bad = dir.join("客户/清单.md");
    let target = dir.join("客户/副本/清单.md");
    let text = "# 清单\r\n\r\n首批 42 箱。\r\n\r\n![图](<附件/交接 静图.png>){width=96}<!-- mo-image:center -->\r\n\r\n| 编号 | 状态 | 数量 |\r\n| :-- | :-- | --: |\r\n| 0012 | 首检 | 0 |\r\n| 辅料 | 复核 | 16 |\r\n<!-- mo-cols: 100,200,100 -->\r\n\r\n- [ ] 核对\r\n- [x] 确认\r\n\r\n尾注。\r\n";
    fs::write(&source, text).unwrap();
    fs::write(dir.join("原稿").join(photo), original).unwrap();
    fs::write(dir.join("原稿/不要交付.png"), other).unwrap();
    fs::write(dir.join("客户").join(photo), other).unwrap();
    let mut doc = DocSession::open(source.to_str().unwrap()).unwrap();
    for (before, after) in [("[ ] 核对", "[x] 核对"), ("[x] 确认", "[ ] 确认")] {
        let raw = doc.editor.doc.copy_text();
        let at = raw[..raw.find(before).unwrap()].encode_utf16().count() as u32;
        doc.editor.edit(at, at + 3, &after[..3]);
    }
    let expected = text
        .replace("[ ] 核对", "[x] 核对")
        .replace("[x] 确认", "[ ] 确认");
    doc.save().unwrap();
    assert_eq!(fs::read_to_string(&source).unwrap(), expected);
    assert!(matches!(
        attachments::save(&mut doc, bad.to_str().unwrap()),
        Err(attachments::CopyError::Conflict(_))
    ));
    assert!(!bad.exists());
    assert_eq!(fs::read(dir.join("客户").join(photo)).unwrap(), other);
    attachments::save(&mut doc, target.to_str().unwrap()).unwrap();
    let render = |s: &DocSession| {
        let image_html = s.blocks_html(2, 1).pop().unwrap();
        assert!(
            image_html.contains(r#"style="width:96px" />"#),
            "{image_html}"
        );
        let sources = attachments::sources(s).unwrap();
        assert_eq!(sources.len(), 1);
        let word = docx::export_checked(
            &s.editor.doc.copy_text(),
            target.parent().unwrap(),
            Some(&sources),
        )
        .unwrap();
        assert!(word.windows(original.len()).any(|w| w == original));
        let xml = String::from_utf8_lossy(&word);
        assert_eq!(xml.matches("<w:tc>").count(), 9);
        for name in ["0012", "首检", "尾注。", "[x] 核对", "[ ] 确认"] {
            assert!(xml.contains(name));
        }
        assert!(!xml.contains("{width="));
        assert!(!xml.contains("mo-cols:") && !xml.contains("mo-image:"));
        assert!(xml.contains(r#"<w:jc w:val="center"/>"#));
        assert!(xml.contains(r#"<w:gridCol w:w="4819"/>"#));
        (export::export_html(&s.editor, "清单"), word)
    };
    let first = render(&doc);
    drop(doc);
    fs::rename(dir.join("原稿"), dir.join("离线")).unwrap();
    let reopened = DocSession::open_indexed(target.to_str().unwrap())
        .unwrap()
        .0;
    assert_eq!(reopened.editor.doc.copy_text(), expected);
    assert_eq!(first, render(&reopened));
    assert_eq!(
        fs::read(target.parent().unwrap().join(photo)).unwrap(),
        original
    );
    assert!(!target.parent().unwrap().join("不要交付.png").exists());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn 三百项长稿保存撤销和同长度冲突另存() {
    let dir = std::env::temp_dir().join(format!(
        "mo-draft-{}-{}",
        std::process::id(),
        crate::backup_timestamp()
    ));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("稿件.md");
    let copy = dir.join("我的续写.md");
    let mut raw = String::from("# 工作记录\r\n\r\n请复核 42 箱。\r\n\r\n");
    for n in 1..=300 {
        raw.push_str(&format!("第{n:03}项　核对😀数量。\r\n\r\n"));
    }
    fs::write(&path, &raw).unwrap();
    let mut doc = DocSession::open_indexed(path.to_str().unwrap()).unwrap().0;
    let line = raw.lines().nth(474).unwrap();
    assert!(line.starts_with("第236项"));
    let at = raw[..raw.find(line).unwrap() + line.len()]
        .encode_utf16()
        .count() as u32;
    doc.editor.edit_with_merge(at, at, "1", true);
    doc.editor.edit_with_merge(at + 1, at + 1, "2", true);
    doc.save().unwrap();
    let saved = fs::read(&path).unwrap();
    doc.editor
        .edit_with_mode(at + 2, at + 2, "3", MergeMode::Seed);
    doc.editor.edit_with_merge(at + 3, at + 3, "4", true);
    doc.editor.undo().unwrap();
    doc.save().unwrap();
    assert_eq!(saved, fs::read(&path).unwrap());
    doc.editor.redo().unwrap();
    assert!(doc
        .editor
        .doc
        .copy_text()
        .lines()
        .nth(474)
        .unwrap()
        .ends_with("1234"));
    let external = String::from_utf8(saved).unwrap().replace("42 箱", "43 箱");
    fs::write(&path, &external).unwrap();
    assert!(doc.save().is_err());
    attachments::save(&mut doc, copy.to_str().unwrap()).unwrap();
    doc.editor.edit(at + 4, at + 4, "876");
    doc.save().unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), external);
    let next = DocSession::open(copy.to_str().unwrap()).unwrap();
    assert_eq!(
        next.editor.doc.copy_text(),
        raw.replace(line, &format!("{line}1234876"))
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn 等长冲突后无损另存并立即续写() {
    let dir = std::env::temp_dir().join(format!(
        "mo-conflict-{}-{}",
        std::process::id(),
        crate::backup_timestamp()
    ));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("现场.md");
    let copy = dir.join("副本.md");
    fs::write(&path, "20678").unwrap();
    let mut doc = DocSession::open(path.to_str().unwrap()).unwrap();
    fs::write(&path, "20679").unwrap();
    let change = doc.editor.edit(5, 5, "1");
    assert!(doc.save().is_err());
    attachments::save(&mut doc, copy.to_str().unwrap()).unwrap();
    let mut caret = change.caret_u16;
    for key in ["2", "3", "4"] {
        caret = doc.editor.edit(caret, caret, key).caret_u16;
    }
    doc.save().unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "20679");
    let reopened = DocSession::open(copy.to_str().unwrap()).unwrap();
    assert_eq!(reopened.editor.doc.copy_text(), "206781234");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn 第539行续写后撤销第3行不影响深处修改() {
    let dir = std::env::temp_dir().join(format!(
        "mo-anchor-{}-{}",
        std::process::id(),
        crate::backup_timestamp()
    ));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("定位.md");
    let mut raw = String::from("# 核对表😀\n\n首批 42 箱\n\n");
    for i in 1..=300 {
        raw.push_str(&format!("第{i:03}项　核对😀数量。\n\n"));
    }
    fs::write(&path, &raw).unwrap();
    let line = raw.lines().nth(538).unwrap();
    let offset = raw[..raw.find(line).unwrap() + line.len()]
        .encode_utf16()
        .count() as u32;
    let top = raw[..raw.find("42").unwrap() + 2].encode_utf16().count() as u32;
    let mut doc = DocSession::open_indexed(path.to_str().unwrap()).unwrap().0;
    doc.editor
        .edit_with_mode(offset, offset, "862", MergeMode::Seed);
    doc.editor.edit_with_mode(top, top, "17", MergeMode::Seed);
    assert!(doc.editor.doc.copy_text().contains("4217"));
    doc.editor.undo().unwrap();
    doc.save().unwrap();
    let expected = raw.replace(line, &format!("{line}862"));
    let reopened = DocSession::open_indexed(path.to_str().unwrap()).unwrap().0;
    let actual = reopened.editor.doc.copy_text();
    assert_eq!(actual, expected);
    assert_eq!(actual.lines().filter(|x| x.starts_with('第')).count(), 300);
    let html = reopened
        .blocks_html(0, reopened.editor.index.len())
        .join("");
    assert!(html.contains(&format!("{line}862")));
    assert!(!html.contains("4217"));
    fs::remove_dir_all(dir).unwrap();
}
