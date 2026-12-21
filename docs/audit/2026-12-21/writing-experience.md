# 墨 0.3.0 写作体验与原生回归

本轮在原有未提交修改上继续开发。基线提交为 `9d790828f7d8e7f6fb765c0d1d21625b2d78dca9`，该 SHA 不包含本轮代码。试用入口见[写作体验试用稿](../../写作体验试用稿.md)。

## 对照与取舍

查看了 [Blue Editor 功能说明](https://github.com/betterblueblue/blue-editor) 与[更新记录](https://github.com/betterblueblue/blue-editor/blob/HEAD/CHANGELOG.md)。本次借鉴交互方式，沿用墨的 Rust 文档模型、UTF-16 编辑区间、虚拟化正文与现有撤销链。未引入第二套富文本编辑器。保留现有 ⌘ K 链接、⌘ ⇧ P 命令面板、F11 全屏和 ⌘ ⇧ Enter 禅模式。Windows/Linux 对应 Ctrl 和 Alt。

| 写作任务 | 实际操作与边界 |
| --- | --- |
| 继续输入 | 按键排队时保留本轮代理文本及原始起点。段中、段尾回车后紧跟文字，后续差分沿用同一基准。普通输入、粘贴、中文确认、格式修改保持各自撤销语义 |
| 选区与格式 | 鼠标拖选后直接使用工具条；反向选择保留原区间。跨普通段落修改合为一个编辑事务，标题、代码、列表等结构块不跨块套用标记 |
| 智能粘贴 | 选中一段单行文字，粘贴 HTTP(S) 地址。也可以按左括号、引号等包住选区。可用 ⌥ ↑ / ↓ 移动整块 |
| 文档导航 | ⌘ J 搜索当前标题，无标题时取段首文字。菜单可用方向键和回车，输入法组字期间不提前执行 |
| 中文排版 | ⌘ ⇧ T 对全文主动执行一次整理，可整批撤回。保护代码、表格、HTML、公式、链接等内容，遇到复杂标记保守跳过所在行 |
| 分栏与阅读 | 源码和正文按滚动比例联动；分栏 28% 到 72%，双击恢复等宽。⌘ 滚轮按文件调整字号；禅模式切换补偿光标位置 |
| 图表 | 行首 /mermaid 或命令面板可插入流程、时序、状态、类、实体关系、甘特、思维导图、Git 和饼图示例。单击图表进入分栏源码位置 |
| 手机预览与复制 | 375 px 的隔离预览，公众号富文本将外链去重转为文末注释，知乎富文本保留 HTTP(S) 链接，掘金复制 Markdown。操作只写剪贴板，不自动发布 |
| 摘录 | 浮动工具条生成 880 像素宽 PNG 画布，预览后由用户选择路径。过长选区会提示缩短 |
| 历史对比 | 分批显示、两侧垂直联动、增删行统计和行号。向前搜索 80 行内的对齐点，极大改动可能产生近似对齐 |

## 问题复现与回读

- 原生窗口中段中 Enter 紧接字符曾把前段内容重复写回。修复后 `AB|CDE` 在光标处换段、立即输入 XY，得到两段 `AB` 和 `XYCDE`，后续段落不变。
- 选中 ABC 后输入中文曾得到 ABC中文DE。现在得到中文DE。跨段替换也能一次撤回。
- 真实 WebKit 文本几何坐标上派发鼠标拖动，选取「春江潮水」并点击工具条，Rust 回读得到「**春江潮水**连海平」对应的 Markdown 标记，撤销后全文恢复。
- 首次启动的旧安装说明弹窗会拦住编辑器粘贴操作。改用欢迎页提示，真实模态框继续保护正文。
- 原生版本历史插入一行后比对，下一行空白保持对齐，只有新增行标为增加。
- 原生菜单与更多菜单一致性测试曾失败，已为跳转、排版、手机预览补齐 Rust 菜单入口。

## 回归方法

项目根目录需要 Node、Cargo 和项目依赖。原生测试与浏览器测试顺序运行，避免占用相同端口。

```sh
npm test
npm run test:writing
CI=true npm run test:browser
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
cargo test --manifest-path src-tauri/Cargo.toml --locked --release --lib
npm run tauri build -- --bundles app
codesign --verify --deep --strict --verbose=2 src-tauri/target/release/bundle/macos/Mo.app
git diff --check
```

原生测试由 [test-writing.mjs](../../../scripts/test-writing.mjs) 创建临时 HOME、测试文件、Vite 服务和 Tauri 窗口。测试内容仅在临时服务注入。应用内置的 selftest 和 verify 另在临时样稿运行。没有向第三方投稿、操作用户真实剪贴板或修改用户笔记。合成组字事件不能替代实体输入法候选窗和多平台验收。

## 本机验收记录

| 检查 | 结果 |
| --- | --- |
| 前端脚本、类型检查及生产构建 | 34 个脚本通过。主入口 495.19 kB，Mermaid 相关按需资源仍有两项体积警告 |
| 原生写作专项 | 38 项通过，包括关标签后重开和独立磁盘内容校验 |
| 原生内置自检 | 常规与 1,001 块样稿各 27/27。公式 8/8、图表 5/5、导出 2/2、模拟上传 3/3 |
| WebKit 1,001 块样稿 | 按键至上屏中位 2 ms、P95 8 ms。滚动中输入中位 4 ms、P95 7 ms，布局跳动 0 px。单次本机样本 |
| Chrome | 600 项通过，0 跳过，含富文本外链处理与独立 HTML 打印 PDF |
| Rust | 调试版、发布版各 360 项通过。全目标严格 Clippy 和格式检查通过 |
| macOS arm64 生产包 | Mo.app 0.3.0，22.72 MiB。ad hoc 签名严格校验通过，隔离启动并从最近文件记录读回指定的测试文档路径 |

可执行文件 `Mo.app/Contents/MacOS/Mo` SHA-256 为 `03fed12e6de6c5875f5a0a600373498e3a6bcb7d6e60168fcbd3f70283d9d220`。

未验证 Windows、Linux、Intel Mac、Apple 发行公证、真实第三方输入法和各发布平台粘贴后的最终显示。未修改已安装应用，未推送仓库或发布。
