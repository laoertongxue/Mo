# 墨 · 开发与测试

[返回首页](../README.md)

## 版本与发布

当前源码版本为 **0.7.0**，已发布的正式版为 [v0.6.1](https://github.com/laoertongxue/Mo/releases/tag/v0.6.1)。应用版本同时记录在 package.json、package-lock.json、src-tauri/Cargo.toml、src-tauri/Cargo.lock 和 src-tauri/tauri.conf.json。推送版本标签前请确保五处一致。

发布标签采用 v 加完整版本号。带连字符的预发布标签生成 GitHub Pre-release，保留稳定版的 Latest 指向。操作前将说明写入 `docs/releases/<标签>.md`。工作流校验六个安装包并生成 SHA256SUMS.txt，签名状态随构建结果写入发布页。推送 main 和标签均会触发 CI。发布工作流在标签推送时创建 Release，正式标签会更新 Latest。

本次[源码更新说明](releases/v0.7.0.md)和[使用指南](guide.md)对应 `main`。推送分支只触发 CI，发布时另行推送版本标签。macOS 分别构建 Apple Silicon 和 Intel 磁盘映像。Windows 生成 MSI 和自定义 NSIS 两种安装器。Linux 生成 DEB 与 AppImage。

介绍页的截图保存在 `docs/screenshot.png` 和 `docs/screenshots/`。更新时先提交原图，再在 README、指南和本版发布说明中引用对应的完整提交号，保留 GitHub 仓库原图链接。推送后检查 GitHub 渲染出的图片链接，并将下载内容和本地 PNG 逐字节比对。

## 快速开始

墨使用 Tauri 2、Rust、comrak 和系统 WebView。三个桌面平台共用同一套文档模型。

### 环境要求

| | 要求 |
|---|---|
| Rust | stable（`rustup`） |
| Node.js | **22.12+**（Vite 8 / mermaid 12 与 `--experimental-strip-types` 要求；CI 锁 22） |
| Windows | WebView2（Win11 自带；Win10 装 [Evergreen bootstrapper](https://developer.microsoft.com/microsoft-edge/webview2/)） |
| macOS | Xcode Command Line Tools |
| Linux | `libwebkit2gtk-4.1-dev build-essential libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev` |

### 构建与运行

```bash
npm ci                 # 安装前端依赖
npm run tauri dev      # 开发模式（Vite + Rust 热重载）

npm run tauri build    # 生成当前平台安装包
#   Windows: src-tauri/target/release/bundle/msi/*.msi
#   macOS:   src-tauri/target/release/bundle/dmg/*.dmg
#   Linux:   src-tauri/target/release/bundle/{deb,appimage}/
```

### 测试

日常验证只执行无窗口的库测试、类型检查和前端单元测试。下方带 `--allow-one-window` 的命令会启动原生应用，只能在允许显示窗口的专用测试桌面单独选择一条执行。三个 macOS 脚本均默认拒绝打开窗口，单次调用最多启动一个应用进程。不要将这些命令放进重试、批量循环或文件监听任务。浏览器套件单独运行，不属于无窗口单元测试。

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib   # Rust 单元测试
npm run build                                           # 前端类型检查 + 构建
npm test                                                # 前端单元测试（虚拟滚动、行内格式、分页/表格/拼写）
npm run test:writing -- --allow-one-window --experience=writing-boundaries   # 选区、合段、列表光标和查找
npm run test:writing -- --allow-one-window --experience=position             # 文档重开、源码和阅读位置
npm run test:writing -- --allow-one-window               # macOS 原生 WebKit 写作回归，使用临时文稿
npm run test:markdown -- --allow-one-window              # macOS Markdown 往返、保存及重开
npm run test:browser                                    # 真 Chrome DOM E2E（需系统 Chrome/Chromium，可用 CHROME_PATH 指定）
```

`npm test` 里的用例分两类：**行为测试**直接导入 `web/src` 的纯函数跑输入/输出；
**静态守卫**（`*guards`、`export-ux`、`p*-flows`、`p3-cleanup`、`residual`、`task-css`、`wysiwyg-hotfix`）
读取源码/CSS/README 文本锁定接线与清理状态，只防回归、不替代行为测试。
DOM 级行为由 `npm run test:browser`（CI 在 Linux 跑）覆盖。

macOS 的原生写作测试需要显式传入单窗口选项。Markdown 回归在同一进程关闭并重开标签，不测重新启动应用。该命令编译调试版并启动临时 WebKit 窗口，在隔离的用户目录内验证快速输入、中文选区替换、跨段撤销、分栏、排版、图表和保存重开。运行前需空出本地 1420 端口。测试用例只在本次临时开发服务器中加载。

应用还带真窗口自检：启动后打开 `?selftest=1`（编辑 / IME / caret / 导出等断言）
与 `?verify=1`（滚动、滚动中输入、定位）。

## 目录结构

[前端模块与维护入口](frontend-architecture.md) 包含编辑与保存流程图、各功能对应的源文件和复测命令。

```
src-tauri/          Rust：Tauri 命令、文档模型、块索引、渲染、导出、设置
  src/doc/          核心：切块、sourcepos、编辑、撤销栈、渲染、搜索、高亮
  src/app/          文件、历史、回收站、笔记库、S3、搜索、导出、Word、草稿、拼写
web/src/            前端入口与可复用的文本、渲染和排版算法
  app/              应用启动、跨模块回调、菜单和窗口
  editor/           编辑输入、组字、光标、选区、格式、撤销与分栏
  documents/        标签、打开、保存、关闭、草稿、历史
  settings/         应用设置、六个设置分区和当前文档阅读偏好
  ui/               界面组件与对话框
  library/          书架、搜索、大纲、反向链接
  export/           导出、打印和移动预览
  sync/             文件同步和上传队列
  styles/           按功能拆分的样式
  diagnostics/      自检与性能统计
web/test/           前端单元测试
docs/               使用指南、示例文稿、截图、版本说明与历史验收资料
scripts/            图标生成、构建验证与本地打包脚本
.github/workflows/  CI（三平台测试 / 打包）+ Release 发布
```
