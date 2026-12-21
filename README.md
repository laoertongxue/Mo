# 墨 Mo · 所见即所得的 Markdown 编辑器

[![Release](https://img.shields.io/github/v/release/laoertongxue/Mo?color=247651)](https://github.com/laoertongxue/Mo/releases/latest)
[![CI](https://github.com/laoertongxue/Mo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/laoertongxue/Mo/actions/workflows/ci.yml)
[![License MIT](https://img.shields.io/badge/license-MIT-52645b)](LICENSE)

**打开一个本地文件夹，就有了一座书架。** 在排好版的正文里直接写作，保存后仍是普通的 `.md` 文件。支持 macOS、Windows 和 Linux。

[下载最新版](https://github.com/laoertongxue/Mo/releases/latest) · [试写一篇文章](docs/写作体验试用稿.md) · [长文性能](#性能) · [写作快捷键](#写作操作) · [从源码构建](#快速开始)

![墨 v0.4.0 工作区示例。左侧书架用路径区分两篇旅行日记，中央编辑正文，右侧按大纲跳转章节](docs/screenshot.png)

## 介绍

- **直接改正文。** 把光标移进粗体或链接，Markdown 标记随即展开，离开时自动收起。跨段拖选后可以一次加粗、一次撤销。需要查看整篇源码时，打开分栏预览。
- **把零散笔记写成长文。** 在书架里按目录、星标或标签找素材，用 `[[` 连接笔记。左右两边分别放着文件和章节，用快速跳转可以直接找到想改的那一节。
- **找回未保存的稿件。** 自动保存、崩溃草稿和本地版本历史各有用途。恢复的草稿会保留副本，保存失败时可以重试或另存。可选的 S3 文件夹同步会在执行前列出改动清单。
- **一份稿件，多种交付方式。** 正文中可插入表格、公式和 Mermaid 图。写完后预览手机排版，或者导出 Word、PDF、自包含 HTML 和分页 PNG。

*Mo is a desktop Markdown editor for macOS, Windows and Linux. Write directly in formatted text, organize local files with tags and backlinks, and keep your work in plain Markdown.*

## 性能

**一篇有 67,205 段的文稿，滚动时需要排版多少段？** 在下面这组测试里，每次采样时，正文区都只挂载了 **12–13 段**。墨按需渲染视口附近的内容，滚出范围的段落会从页面中移除。

![v0.4.0 在 Apple M3 上的调试版测试。1、10、50 MB 文稿从启动到首段获得焦点分别耗时 0.98、4.56、20.36 秒，滚动采样时均挂载 12 至 13 段](docs/performance/long-form.svg)

打开文件时仍需读取全文、解析内容和建立索引。50 MB 样本的启动耗时中位数为 **20.36 秒**，应用主进程峰值内存中位数约 **1.11 GiB**。超长文稿的首次打开和内存占用仍有优化空间。

本次使用 Apple M3、macOS 和调试版原生程序，每档独立启动 3 次。挂载段数反映页面规模，不能推算输入延迟或滚动帧率。表格、长代码块和图片也会改变结果。

[查看逐轮数据、内存及历史对比](docs/performance/README.md) · [原始样本记录](docs/performance/v0.4.0-macos.jsonl) · [运行复测脚本](scripts/benchmark-writing.mjs)

## 下载

[最新稳定版](https://github.com/laoertongxue/Mo/releases/latest) · [v0.4.0 更新说明](https://github.com/laoertongxue/Mo/releases/tag/v0.4.0) · [v0.4.0 文件校验值](https://github.com/laoertongxue/Mo/releases/download/v0.4.0/SHA256SUMS.txt)

| 系统 | v0.4.0 安装包 | 如何选择 |
| --- | --- | --- |
| macOS | [Apple 芯片 DMG](https://github.com/laoertongxue/Mo/releases/download/v0.4.0/Mo_0.4.0_macOS_aarch64.dmg) · [Intel DMG](https://github.com/laoertongxue/Mo/releases/download/v0.4.0/Mo_0.4.0_macOS_x64.dmg) | 在「关于本机」查看芯片或处理器 |
| Windows x64 | [EXE](https://github.com/laoertongxue/Mo/releases/download/v0.4.0/Mo_0.4.0_x64-setup.exe) · [MSI](https://github.com/laoertongxue/Mo/releases/download/v0.4.0/Mo_0.4.0_x64.msi) | EXE 可自选快捷方式、文件关联和右键菜单 |
| Linux amd64 | [DEB](https://github.com/laoertongxue/Mo/releases/download/v0.4.0/Mo_0.4.0_amd64.deb) · [AppImage](https://github.com/laoertongxue/Mo/releases/download/v0.4.0/Mo_0.4.0_amd64.AppImage) | Debian 和 Ubuntu 可用 DEB，也可选择 AppImage |

> **升级提示**　仓库已从 MarkEditor 更名为 Mo。使用 v0.3.0 或更早版本时，请保存稿件后从本页手动升级，沿用原安装格式。配置目录、钥匙串和应用标识保持不变。
>
> v0.4.0 的 macOS 应用使用本地签名，未经公证，首次打开可能被系统阻止。Windows 安装包未签名，可能出现 SmartScreen 提示。

<details>
<summary>Windows 自定义安装选项</summary>

EXE 安装器提供桌面快捷方式、关联 .md、加入右键菜单和注册默认程序候选等选项。安装范围为当前用户。Windows 10/11 的默认程序需在系统设置里确认。

![Windows 安装选项](docs/installer-options.png)

</details>

## 写作操作

可以用[写作体验试用稿](docs/写作体验试用稿.md)练习。macOS 使用 ⌘ 和 ⌥，Windows、Linux 对应 Ctrl 和 Alt。

| 操作 | 效果 |
| --- | --- |
| 拖选文字 | 在浮动工具条上加粗、高亮、添加链接、清除格式或生成 2× PNG 摘录卡。跨普通段落的格式修改可一次撤销 |
| 选中文字后粘贴 http 或 https 网址 | 保留选中文字作为链接标题 |
| 选中单行文字，按左括号或引号 | 为所选内容补上两侧符号 |
| ⌥ ↑ / ↓ | 移动当前 Markdown 块，列表和代码围栏按整块移动 |
| ⌘ J | 搜索并跳转章节，没有标题时用段首文字定位 |
| ⌘ ⇧ T | 整理全文中文标点和中英文间距。含链接、公式等语法的行会保守跳过，⌘ Z 一次撤销 |
| ⌘ + 滚轮 | 单独调整当前文档正文字号。命令面板可恢复默认字号 |
| 行首输入 /mermaid | 选择九种图表示例。单击图表可定位到分栏中的源码 |
| 分栏中线 | 拖动调整左右栏比例，双击等分。聚焦中线后可按方向键、Home、End 和 Enter |
| 更多 → 手机预览 | 查看 375 px 排版，复制公众号外链注释版、知乎富文本或掘金 Markdown。仅写入剪贴板，不会发布 |

相关命令可通过 ⌘ ⇧ P 查找。⌘ K 仍用于添加链接，⌘ \ 仍用于清除格式。

## 特性

<details>
<summary>编辑、格式与文档保护</summary>


- 所见即所得：渲染层排版；光标进入加粗、`==高亮==`、链接等行内样式时展开 Markdown 标记，离开自动收起
- **行内格式**：加粗 `⌘B`、斜体 `⌘I`、行内代码 `⌘⇧\``、删除线 `⌘⇧X`、高亮 `⌘⇧H`、链接 `⌘K`、清除格式 `⌘\`；「格式」菜单、右键与命令面板共用一份命令表
- 1px 代理 textarea 承接输入法；可见光标是 2px 细条。组字有预编辑；确认和普通按键都先把字画出来，文档补丁落地后再收起
- 连续编辑同一窗口时保留已挂载的块，相同 HTML 跳过重绘；专注模式重挂直接标亮当前块
- 保存时保留 Markdown 源码和原有换行风格，便于用 Git 审阅改动
- 单击链接或双链直接打开，`⌥` 单击进入文字编辑；悬停有提示
- 粘贴网页或 Word 会按常见标签转成 Markdown（脚本样式丢弃，超过 1 MB 退回纯文本）；复制为纯文本 / HTML / Markdown；离开编辑器的文本不带占位零宽字符
- 表格：`Tab` 在单元格间跳转，可框选单元格后右键合并，右键还可增删行列、对齐；列宽记在 HTML 注释里，不改表头短横；合并结果写成 HTML 表格
- 图片：右键替换、写图注、小 / 中 / 大，宽度写成标准 `<img width>` 标签；粘贴 / 拖入自动存到文档旁的 `.assets/`
- 公式点击就地编辑；`[[toc]]` 目录随标题更新；文首 YAML 收成一行；`/` 只在行首触发斜杠菜单；`[[` 双链选择器；列表 Enter 续项 / 空项退出；块和列表项可拖动重排
- 在本文查找 `⌘F`（不占用 macOS 的 `⌘H`）：区分大小写 / 全词 / 正则，正文里标出命中，全部替换一步撤销
- **专注** `F8`、**打字机** `F9`、**禅**、只读、视图缩放、全屏；**保存所有**；多标签、自动保存（新装默认 10 秒）、右侧停靠大纲（`⌘⇧O`）
- **应用设置整页**：通用 / 外观 / 编辑器 / 图像 / 文件 / 导出；未保存可取消，Esc 放弃本次修改；正文字体、字号、行距、段间距与版心在「外观」
- **本地版本历史**（删除进版本回收站，不占份数名额；恢复后保存才写盘）、**文件回收站**（应用数据目录，可在应用内恢复）、**崩溃草稿**（自动保存关闭时也每 10 秒写草稿）、**最近打开**、**标签**（设置页点「完成」才暂存写入文首 front matter，可随文件带走、可撤销；应用内以本地标签元数据为准，无本地条目时读取文件 front matter；星标仅本机）、**S3 图床与笔记同步**（含冲突副本与删除传播）
- 拼写检查（macOS 用系统拼写，附常用中文错词表；代码和公式不查）、思维导图、演示模式、反向链接面板、笔记库标签筛选
- `⌘⇧P` 命令面板（含段落块/视图/导出/打印/设置）；检查更新按语义化版本判断，按平台与应用架构筛选安装包。当前无法识别原安装来源，有多种格式时请沿用原格式（Windows MSI 或 NSIS EXE，Linux DEB 或 AppImage）。下载时可查看进度或取消，完成后可在文件夹中显示，不自动安装

</details>

<details>
<summary>书架与写作模式</summary>


- 显示名：中文 **墨**、英文 **Mo**（macOS Dock / 安装包走本地化显示名；GitHub 仓库已更名为 Mo，应用标识保持不变）
- 欢迎页：新建 / 打开 / 写出第一段（带链接、表格、公式、图片的示例）；最近打开与未保存草稿直接列在首屏，笔记库入口单独一行
- 界面布局参考 [ivyNote](https://ivynote.net/zh)。左侧书架树（墨 + 版本徽标 / 全部笔记 / 无标签 / 星标 / 回收站 / 标签 / 文件夹嵌套；底部图标坞切换笔记、筛文件、双链、设置）+ 右侧正文 + 右侧停靠大纲；编辑器顶部是胶囊标签页、面包屑和图标动作
- 单套浅色配色：白纸 + `#f6f8fa` 书架 + 常青绿强调色；不再提供深色、多套命名主题、代码主题与自定义 CSS
- 收起书架即简洁模式（书架顶部按钮或 `⌘⇧M`）；大纲属于当前文档，停靠在右侧，点标题跳转；专注 / 打字机 / 禅在状态栏右侧有开关：专注只亮当前块（`F8`），打字机把光标行留在视口中部（`F9`），禅收起书架、标签与动作行、大纲和状态栏，只留正文（`⇧⌘↩`，Esc 退出）
- 状态栏：左侧文档状态 / 字数（点击看字数统计）/ 行号，中间选区字数，右侧专心写作用的专注 / 打字机 / 禅开关（「视图」菜单与命令面板也保留同名命令）
- **原生菜单栏**：文件 / 编辑 / 段落 / 格式 / 视图 / 帮助（macOS 另有应用菜单与窗口菜单）；与更多菜单、命令面板共用命令分发；「关于墨」显示版本及发行说明提示，「帮助 → 快捷键」与命令表同源（含段落块、视图、导出与打印）
- `⌘K` 插入或编辑链接；`⌘⇧P` 打开命令面板；`⌘/` 切换源码模式。键盘焦点统一 `:focus-visible`；重命名、图注、确认走应用内对话框

</details>

<details>
<summary>渲染、文件同步与导出</summary>


- 语法高亮（Rust 侧 syntect，按块懒做；固定一套与常青绿搭配的配色）
- 数学公式（KaTeX，点击就地编辑）、Mermaid 图（懒加载）、GFM 表格、任务列表、脚注、引用式链接、`==高亮==`
- callout / 警告框（`> [!NOTE]` 五种类型）

**文件与导出**

- 拖放 `.md`、双击关联、设为默认打开程序；macOS Finder「打开方式」通过 Apple Event 接入；单实例热启动
- 导出：**自包含 HTML**（内联应用 CSS/字体与本地图片 data URL，KaTeX 公式与 Mermaid SVG 已渲染，可离线单独打开）/ 分页 PNG / Word / PDF 文件（另有「打印…」）。PDF 带当前配色、页眉和目录；纸张与边距对打印、Windows/Linux 直出 PDF 与 macOS 打印面板（「存储为 PDF」）都生效
- Word 导出覆盖标题、段落、列表、代码块、表格、公式（含上下标）、链接、本地图片和常用行内样式；脚注、警告框、Mermaid 等复杂对象以简化文本输出
- 图片粘贴 / 拖入自动存到文档旁的 `.assets/`；可选 **S3 预签名 URL** 上传（密钥不落本地）
- S3 文件同步需要直接填 Access Key / Secret Key：Windows / macOS 存入系统钥匙串；Linux 先试 Secret Service，失败才写入本机设置文件
- 删除文件会进墨的应用数据回收站（`~/.config/markeditor/trash`；可在应用内恢复，不进系统废纸篓）。删除版本会进版本回收站，不占「每个文件保留 N 版」的名额，可以再放回；恢复历史版本只改当前内容，保存后才写盘
- “同步指定文件夹”先列出本地和远端目标及完整清单，确认后重新核对，有变化需再次确认。只有同一目标的历史记录才可能触发删除。另一端已修改时保留改稿。远端删除后，本地未改稿经确认移入应用回收站。请使用支持条件请求的对象存储服务
- 远端列表使用 ListObjectsV2 分页（单次同步上限 100,000 个对象）；本地删除传播失败时不会把文件重新下载回来

</details>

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

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib   # Rust 单元测试
npm run build                                           # 前端类型检查 + 构建
npm test                                                # 前端单元测试（虚拟滚动、行内格式、分页/表格/拼写）
npm run test:browser                                    # 真 Chrome DOM E2E（需系统 Chrome/Chromium，可用 CHROME_PATH 指定）
```

`npm test` 里的用例分两类：**行为测试**直接导入 `web/src` 的纯函数跑输入/输出；
**静态守卫**（`*guards`、`export-ux`、`p*-flows`、`p3-cleanup`、`residual`、`task-css`、`wysiwyg-hotfix`）
读取源码/CSS/README 文本锁定接线与清理状态，只防回归、不替代行为测试。
DOM 级行为由 `npm run test:browser`（CI 在 Linux 跑）覆盖。

macOS 上可运行 `npm run test:writing`。该命令编译调试版并启动临时 WebKit 窗口，在隔离的用户目录内验证快速输入、中文选区替换、跨段撤销、分栏、排版、图表和保存重开。运行前需空出本地 1420 端口。测试用例只在本次临时开发服务器中加载。

应用还带真窗口自检：启动后打开 `?selftest=1`（编辑 / IME / caret / 导出等断言）
与 `?verify=1`（滚动、滚动中输入、定位）。

### Windows 构建提示

如果编译卡在「应用程序控制策略已阻止此文件 (os error 4551)」，通常是 **Smart App Control**
拦截了未签名的 rustc 产物：

1. 管理员 PowerShell 给构建目录加排除项：`Add-MpExclusion -Path 'src-tauri\target'`
2. 或在「Windows 安全中心 → 应用和浏览器控制 → 智能应用控制」中关闭

## 目录结构

[前端模块与维护入口](docs/frontend-architecture.md) 包含编辑与保存流程图、各功能对应的源文件和复测命令。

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
docs/               截图、当前问题清单（2026-12-16）、历史归档、审查原文与调整方案
scripts/            本地打包辅助脚本
.github/workflows/  CI（三平台测试 / 打包）+ Release 发布
```

## 版本记录

> 以下为历史记录；功能与行为以当前代码和上方说明为准。界面改版已移除多主题、代码主题与自定义 CSS（旧版本记录中的这些功能不再提供）。

**v0.4.0** 改进中文输入、选区、源码多行缩进及撤销重做。书架标明笔记库范围与重名路径，草稿保护失败时可重试，目录同步先核对清单再执行。

界面采用单套浅色配色（白纸 + 浅灰书架 + 常青绿）、
左侧书架树、底部图标坞、编辑器顶部胶囊标签与面包屑、右侧停靠大纲；去掉多主题、代码主题与自定义 CSS。

**v0.3.0**（历史）：按当时的调整方案完成一轮大修：行内格式与「格式」菜单、右键分对象菜单；
单击打开链接 / 双链；粘贴网页 / Word 转 Markdown；表格单元格操作与合并、图片宽度写回标准
`<img>`、公式就地编辑、`[[toc]]` 动态目录；查找支持大小写 / 全词 / 正则与正文高亮；导出
Word、跨平台 PDF 与分页 PNG，新增打印；崩溃草稿、最近打开、当前目录文件列表、标签写进
front matter、版本回收站、自定义 CSS（已移除）、拼写检查；欢迎页 / 状态栏 / 设置 / 关于 / 帮助整理；
macOS 增加 Intel 安装包。

**v0.2.5**（历史）：细条光标，量不到位置时留在上一帧并短暂停闪；输入先画字再等补丁；
同窗块数不变时保留 DOM，相同 HTML 跳过重绘；专注模式重挂当下标亮，避免每键暗闪。

**v0.2.4**（历史）：所见即所得 Enter 与段尾占位符；保存前刮除孤立 ZWSP 并重写撤销栈；光标定位与
IME 合成态更稳；WebKit 代理透明度门控；保存路径先 flush 编辑尾。

**v0.2.3**（历史）：品牌统一为墨 / Mo；中文输入与行内所见即所得（标记进出展开）；斜杠命令 / 双链 /
列表 Enter；主题与代码主题；思维导图 / 演示 / 反向链接；macOS Dock 本地化显示名。

另已验收：虚拟化、源码为准、语法高亮、KaTeX / Mermaid、图床与 S3 同步、大纲、查找替换、
自动保存、段落命令、多标签、版本历史与回收站。

当前已知限制：

- 安装包由 GitHub Actions 构建。未提供发行证书时，macOS 应用使用 ad hoc 本地签名，Windows 安装包未签名
- 「导出 PDF」：Windows/Linux 写成文件（Linux 需要本机 Chrome/Chromium）；macOS 打开系统打印面板选「存储为 PDF」，纸张与边距按设置生效。打印走系统对话框
- 超长文档的 PNG 会分成多张；单块超过画布上限时请改用 PDF
- Word 导出为最小实现：脚注、警告框、Mermaid 等复杂对象不转成 Word 对象
- 拼写：macOS 用系统拼写（系统没有中文词典时只靠内置的常用中文错词表）；Windows / Linux 用内置英文词表与中文错词表
- 配色固定为 ivyNote 同款浅色，不提供深色模式、多套主题或自定义 CSS
- S3 需要自建或自备兼容端点；默认构建不含发行证书签名

## License

MIT，见 [LICENSE](LICENSE)。
