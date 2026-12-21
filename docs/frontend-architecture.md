# 墨的前端模块与维护入口

在仓库根目录运行命令。项目保留原来的 Tauri、Rust 文档模型、TypeScript 和 Vite，未增加运行依赖。

## 从哪里开始读

[main.ts](../web/src/main.ts) 引入样式，连接跨模块回调，再调用 [app/startup.ts](../web/src/app/startup.ts)。启动过程安装输入代理、读取偏好、创建虚拟滚动器、加载文档、绑定窗口事件。新功能放到对应模块，入口不承担业务逻辑。

| 需求 | 对应位置 |
| --- | --- |
| 工具栏、原生菜单、命令面板、全局快捷键 | [toolbar](../web/src/app/toolbar.ts)、[palette](../web/src/app/palette.ts)、[shortcuts](../web/src/app/shortcuts.ts) |
| 中文输入、打字与回车 | [IME 守卫](../web/src/ime.ts)、[代理事件](../web/src/editor/proxy-input.ts)、[输入队列](../web/src/editor/typing.ts)、[键盘](../web/src/editor/keyboard.ts) |
| 指针、选择范围、跨段移动 | [input](../web/src/editor/input.ts)、[selection](../web/src/editor/selection.ts)、[navigation](../web/src/editor/navigation.ts) |
| 光标位置与可见光标 | [源码和 DOM 的映射](../web/src/caret.ts)、[光标绘制](../web/src/editor/caret.ts)、[组字层](../web/src/editor/composition.ts) |
| 源码及分栏 | [源码输入](../web/src/editor/source-input.ts)、[模式切换与回写](../web/src/editor/source.ts) |
| 格式、表格、撤销重做 | [formatting](../web/src/editor/formatting.ts)、[tables](../web/src/editor/tables.ts)、[history](../web/src/editor/history.ts) |
| 打开、切换、保存、关闭 | [open](../web/src/documents/open.ts)、[tabs](../web/src/documents/tabs.ts)、[save](../web/src/documents/save.ts)、[lifecycle](../web/src/documents/lifecycle.ts) |
| 草稿、版本历史、回收站 | [drafts](../web/src/documents/drafts.ts)、[history](../web/src/documents/history.ts)、[trash](../web/src/ui/trash.ts) |
| 文档库、大纲、搜索和双链 | [library](../web/src/library/)、[文档内搜索](../web/src/editor/search.ts) |
| 设置六个分区 | [通用](../web/src/settings/general.ts)、[外观](../web/src/settings/appearance.ts)、[编辑器](../web/src/settings/editor.ts)、[图像](../web/src/settings/images.ts)、[文件](../web/src/settings/files.ts)、[导出](../web/src/settings/export.ts) |
| 打印、导出、手机预览 | [文档导出](../web/src/export/document.ts)、[预览](../web/src/export/preview.ts)、[页面参数](../web/src/page-setup.ts) |
| 图片上传、文档同步 | [uploads](../web/src/sync/uploads.ts)、[documents](../web/src/sync/documents.ts) |
| 外观和界面组件 | [样式顺序](../web/src/style.css)、[组件公共导出](../web/src/ui.ts) |

## 编辑与落盘

```mermaid
flowchart TD
  A[正文按键或组字确认] --> B[editor/proxy-input]
  B --> C[editor/typing]
  S[源码输入] --> D[editor/source]
  C --> E[按标签排队]
  D --> E
  F[格式或撤销重做] --> E
  E --> G[Rust 文档编辑]
  G --> H[editor/patch 更新文档版本和视图]
  H --> I[光标和选区重绘]
  H --> J[草稿和自动保存调度]
  J --> K[documents/save]
  L[关闭标签或窗口] --> K
  K --> M{保存版本仍为最新且没有排队输入}
  M -->|是| N[清理对应草稿并允许关闭]
  M -->|否| O[保留修改并暂停关闭]
```

- [documents/session.ts](../web/src/documents/session.ts) 持有标签和当前文档信息，不依赖界面对象。切换标签的快照和恢复在 tabs.ts。读取块源码及 UTF-16 位置统一经过 [block-source.ts](../web/src/editor/block-source.ts)。
- [editor/session.ts](../web/src/editor/session.ts) 管理活动块、光标、选区和每个标签的编辑队列。编辑入口先捕获目标标签，异步结果回到原标签。输入时保留 CRLF 和 UTF-16 的转换规则。
- [app/connect.ts](../web/src/app/connect.ts) 在启动前装配应用、文档、编辑器、笔记库四组回调。actions.ts 只用类型导入描述反向调用。跨模块调用应优先使用直接的单向依赖，确有反向依赖才接入回调。不要在模块求值期间执行尚未绑定的回调。
- [settings/page.ts](../web/src/settings/page.ts) 负责设置页的导航、快照、提交和取消。各分区使用同一个偏好对象，因此载入和重置通过 Object.assign 更新，避免闭包持有旧对象。
- [ui.ts](../web/src/ui.ts) 保留组件公共入口。组件接收回调，不直接调用编辑或文件控制器。[style.css](../web/src/style.css) 的顺序影响级联，尤其是主题、窄窗、打印和选区样式。
- [diagnostics/verify.ts](../web/src/diagnostics/verify.ts) 只在 selftest 或 verify 模式动态加载。日常状态栏只依赖独立的统计函数。

## 验证

```sh
npm test
npm run build
npm run test:writing
CI=true npm run test:browser
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
cargo test --manifest-path src-tauri/Cargo.toml --locked --release --lib
```

原生专项限 macOS，和 Chrome 测试顺序运行以免争用 1420 端口。测试服务动态加载 [原生写作用例](../web/test/native-writing.js)，不向生产窗口写入测试全局变量。诊断模式会修改文档，请使用临时副本。

[依赖测试](../web/test/module-boundaries.test.ts) 解析本地 TypeScript 的静态运行时导入、再导出，检查循环、入口反向引用、UI 越层依赖、诊断模块按需加载和样式清单。类型引用与动态导入不作为同步依赖。静态接线测试通过 [sources.ts](../web/test/sources.ts) 定位真实函数，涉及输入与保存的行为继续通过原生窗口回读验证。
