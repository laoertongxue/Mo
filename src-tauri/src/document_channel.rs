//! 高频编辑消息复用原有命令，只省掉每笔请求的 URL 加载和响应对象。
//! 注册仍走 Tauri 主窗口 IPC。消息只能引用已打开的标签，没有文件和窗口操作。
#[cfg(any(target_os = "macos", test))]
use crate::doc::source::SourceEdit;
#[cfg(target_os = "macos")]
use crate::AppState;
#[cfg(any(target_os = "macos", test))]
use serde::Deserialize;

#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Ping,
    GetViewport {
        tab: String,
        from: usize,
        count: usize,
    },
    GetBlockSource {
        tab: String,
        index: usize,
    },
    SourcePage {
        tab: String,
        line: Option<usize>,
        at: Option<usize>,
        rows: usize,
    },
    SourceSlice {
        tab: String,
        version: u64,
        start: usize,
        end: usize,
    },
    SourceEdit {
        tab: String,
        change: SourceEdit,
    },
    #[serde(rename_all = "camelCase")]
    Edit {
        tab: String,
        start: u32,
        end: u32,
        text: String,
        merge: Option<bool>,
        merge_seed: Option<bool>,
        selection_backward: Option<bool>,
        placeholder: Option<bool>,
    },
    Undo {
        tab: String,
    },
    Redo {
        tab: String,
    },
}

// 整篇替换后的撤销无法省略索引。此时复用打开文稿的布局编码，保留全部
// 复杂块的字段；普通段只传坐标和布局长度。原 Tauri 通道的协议不变。
#[cfg(any(target_os = "macos", test))]
fn encode_edit<T: serde::Serialize>(
    mut value: T,
    select: fn(&mut T) -> &mut crate::doc::edit::EditOut,
) -> serde_json::Result<String> {
    #[derive(serde::Serialize)]
    struct Encoded<T> {
        #[serde(flatten)]
        value: T,
        compact_layout: Vec<crate::app::files::OpenBlock>,
    }
    let edit = select(&mut value);
    if !edit.full || edit.meta.len() < 512 {
        return serde_json::to_string(&value);
    }
    let mut compact_layout = Vec::new();
    for block in std::mem::take(&mut edit.meta) {
        crate::app::files::push_layout(&mut compact_layout, block);
    }
    serde_json::to_string(&Encoded {
        value,
        compact_layout,
    })
}

#[cfg(target_os = "macos")]
fn encode_history(out: Option<crate::doc::edit::EditOut>) -> serde_json::Result<String> {
    match out {
        Some(edit) => encode_edit(edit, |e| e),
        None => Ok("null".to_owned()),
    }
}

#[cfg(target_os = "macos")]
fn run(payload: &[u8], state: tauri::State<'_, AppState>) -> Result<String, String> {
    let request: Request = serde_json::from_slice(payload).map_err(|_| "无效的文稿消息")?;
    use Request::*;
    match request {
        Ping => return Ok("ok".into()),
        GetViewport { tab, from, count } => {
            serde_json::to_string(&crate::get_viewport(tab, from, count, state)?)
        }
        GetBlockSource { tab, index } => {
            serde_json::to_string(&crate::get_block_source(tab, index, state)?)
        }
        SourcePage {
            tab,
            line,
            at,
            rows,
        } => serde_json::to_string(&crate::source_page(tab, line, at, rows, state)?),
        SourceSlice {
            tab,
            version,
            start,
            end,
        } => serde_json::to_string(&crate::source_slice(tab, version, start, end, state)?),
        SourceEdit { tab, change } => {
            encode_edit(crate::source_edit(tab, change, state)?, |r| &mut r.out)
        }
        Edit {
            tab,
            start,
            end,
            text,
            merge,
            merge_seed,
            selection_backward,
            placeholder,
        } => encode_edit(
            crate::edit(
                tab,
                start,
                end,
                text,
                merge,
                merge_seed,
                None,
                placeholder,
                selection_backward,
                None,
                state,
            )?,
            |r| r,
        ),
        Undo { tab } => encode_history(crate::undo(tab, state)?),
        Redo { tab } => encode_history(crate::redo(tab, state)?),
    }
    .map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
mod native {
    use std::ffi::{c_char, c_void, CString};
    use tauri::Manager;

    unsafe extern "C" {
        fn mo_connect_editor(view: *mut c_void, context: *mut c_void, key: *const c_char) -> bool;
    }

    pub(super) fn attach(window: tauri::WebviewWindow, key: String) -> bool {
        if window.label() != "main"
            || key.len() != 64
            || !key.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return false;
        }
        let Ok(url) = window.url() else {
            return false;
        };
        let local =
            url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none();
        let dev = cfg!(debug_assertions)
            && window
                .app_handle()
                .config()
                .build
                .dev_url
                .as_ref()
                .is_some_and(|dev| {
                    dev.origin() == url.origin()
                        && matches!(dev.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
                });
        if !local && !dev {
            return false;
        }
        let Ok(key) = CString::new(key) else {
            return false;
        };
        let app = window.app_handle().clone();
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        if window
            .with_webview(move |webview| {
                let ctx = Box::into_raw(Box::new(app));
                // SAFETY: WKWebView 只在主线程使用。成功后 context 转交给 handler，失败则在此回收。
                let ok = unsafe { mo_connect_editor(webview.inner(), ctx.cast(), key.as_ptr()) };
                if !ok {
                    unsafe { drop(Box::from_raw(ctx)) };
                }
                let _ = tx.send(ok);
            })
            .is_err()
        {
            return false;
        }
        rx.recv_timeout(std::time::Duration::from_secs(5))
            .unwrap_or(false)
    }

    // SAFETY: handler 只在持有自身期间传入由 attach 创建的上下文和有效的 NSData。
    // reply 只在本调用期间复制 UTF8 字节。异常不跨过 Objective-C 边界。
    #[no_mangle]
    unsafe extern "C" fn mo_editor_call(
        context: *const c_void,
        data: *const u8,
        length: usize,
        result: *mut c_void,
        reply: extern "C" fn(*mut c_void, *const u8, usize, bool),
    ) {
        let response = std::panic::catch_unwind(|| {
            let app = unsafe { &*context.cast::<tauri::AppHandle>() };
            let bytes = unsafe { std::slice::from_raw_parts(data, length) };
            super::run(bytes, app.state::<super::AppState>())
        })
        .unwrap_or_else(|_| Err("文稿操作意外中断，请核对内容".into()));
        let ok = response.is_ok();
        let text = response.unwrap_or_else(|err| err);
        reply(result, text.as_ptr(), text.len(), ok);
    }

    #[no_mangle]
    unsafe extern "C" fn mo_editor_release(context: *mut c_void) {
        // SAFETY: 仅在 handler 析构时调用一次，此时没有尚在使用它的工作项。
        unsafe { drop(Box::from_raw(context.cast::<tauri::AppHandle>())) }
    }
}

#[tauri::command]
pub(crate) async fn connect_document_channel(window: tauri::WebviewWindow, key: String) -> bool {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || native::attach(window, key))
            .await
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, key);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn whole_history_keeps_geometry_and_shrinks_regular_paragraphs() {
        let raw = "普通段落 😀\n\n".repeat(1400) + "|列|\n|---|\n|值|\n";
        let mut editor = crate::doc::edit::Editor::new(&raw);
        editor.edit(0, raw.encode_utf16().count() as u32, "替换");
        let undo = editor.undo().unwrap();
        assert!(undo.full);
        let old = serde_json::to_string(&undo).unwrap();
        let encoded = super::encode_edit(undo, |e| e).unwrap();
        assert!(encoded.len() * 50 < old.len());
        let record: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        assert_eq!(record["compact_layout"][0][0], 1400);
        assert_eq!(record["compact_layout"][1]["table_cols"], 1);
        assert_eq!(record["block_count"], 1401);
        assert_eq!(record["meta"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn only_editor_operations_and_exact_arguments() {
        let parse = |s: &str| serde_json::from_str::<Request>(s);
        assert!(matches!(
            parse(r#"{"op":"edit","tab":"t1","start":1,"end":2,"text":"改","mergeSeed":true}"#),
            Ok(Request::Edit {
                merge_seed: Some(true),
                ..
            })
        ));
        assert!(parse(r#"{"op":"source_page","tab":"t1","rows":40,"at":91}"#).is_ok());
        assert!(parse(r#"{"op":"source_edit","tab":"t1","change":{"version":4,"start":1,"end":5,"text":"😀","merge":false,"mergeSeed":true}}"#).is_ok());
        for input in [
            r#"{"op":"save_document","tab":"t1"}"#,
            r#"{"op":"open_document","path":"untrusted"}"#,
            r#"{"op":"get_viewport","tab":"t1","from":1,"count":8,"extra":true}"#,
            r#"{"op":"edit","tab":"t1","start":0,"end":1,"text":"","snapshotSource":"a"}"#,
        ] {
            assert!(parse(input).is_err());
        }
    }
}
