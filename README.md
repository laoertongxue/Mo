# 墨 / Mo

[![CI](https://github.com/laoertongxue/Mo/actions/workflows/ci.yml/badge.svg)](https://github.com/laoertongxue/Mo/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/laoertongxue/Mo)](https://github.com/laoertongxue/Mo/releases/latest)

> **墨（Mo）** — 所见即所得 Markdown 编辑器。你看到排好的文章，磁盘上仍是原来的 Markdown。

![墨 主界面](docs/screenshot.png)

## 介绍

墨是面向长文的桌面 Markdown 编辑器。正文直接排成阅读样式；光标走进加粗、斜体、行内代码、删除线、高亮或链接时才展开源码标记，离开就收起。加粗、斜体、行内代码、删除线、高亮、链接和清除格式都有快捷键、「格式」菜单、右键与命令面板入口。不需要在「源码模式」和「预览」之间来回切，也不把标记永远铺在字面上。

保存按字节写回，不重排空格、不改换行。磁盘上的文件就是正在编辑的那一份，`git diff` 里只有真正改过的字，同一篇文档可以交给版本管理和 agent 一起改。

编辑器按视口挂载附近的文档块，减少同时参与布局的 DOM 元素。打开文件仍需读取全文、转换文本并创建编辑器，耗时和内存占用会受文件大小与内容结构影响。

中文输入按桌面编辑器来做。组字时有预编辑层；确认后，以及普通按键在补丁回来之前，字先画在短时的待落盘层上，避免闪空。可见光标是 2px 细条，优先贴在前一个字的右缘，不叠在汉字上；某一帧量不到位置时留在上一帧，不忽然消失。连续改同一段时，已挂上的块就地更新，相同 HTML 不再拆掉重画，表格和引用不会每敲一键整窗闪一次。专注模式只亮当前块，重挂时直接标亮，不再先暗后亮。

窗口里的名字随语言变化：中文环境是 **墨**，其他语言是 **Mo**。安装包、Dock 和应用菜单用这个显示名。配置目录、钥匙串和 bundle id 仍是 MarkEditor，已有设置不用迁移。

技术栈是 Tauri 2、Rust（comrak）和系统 WebView，Windows、macOS、Linux 共用同一套文档模型。

*Mo is a WYSIWYG Markdown editor: the file on disk stays the Markdown you are editing and is written back byte-for-byte. Block-level virtualization keeps the DOM small, so multi-megabyte documents stay responsive. Inline formatting, paste-as-Markdown, multi-platform export, crash drafts and in-place block updates are part of the editing path.*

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

## 下载

从 [GitHub Releases](https://github.com/laoertongxue/Mo/releases/latest) 下载对应平台的安装包：

| 平台 | 产物 |
|---|---|
| Windows x64 | `.msi`（通用）/ `.exe`（自定义安装器，可选桌面快捷方式、.md 关联、右键菜单） |
| macOS | `.dmg`（Apple Silicon 与 Intel） |
| Linux amd64 | `.deb` / `.AppImage` |

> **Windows 自定义安装器**（.exe）会在安装向导里提供四个选项：
> 创建桌面快捷方式、关联 .md、加入右键菜单、注册为 .md 默认程序候选。
> 安装只写入当前用户目录与 HKCU，不需要管理员权限；Windows 10/11 的默认程序仍需在系统设置里最终确认。
>
> ![Windows 安装选项](docs/installer-options.png)
>
> 未配置发行证书时，Windows 安装包未签名，可能触发 SmartScreen 提示。
> macOS 无发行证书时仅使用 ad hoc 本地签名，未经公证，系统可能阻止首次打开。请查看该版本的发布说明，遇到拦截请保留提示并反馈。
> 配置 Apple 证书时，发布流程会验证应用的 Developer ID 签名以及应用和 DMG 的公证票据。挂载后启动进程的检查无法覆盖真实下载隔离提示，Intel 和 Apple Silicon 仍需分别用下载件验证安装、首开和双击 Markdown 文件，并记录提示与恢复步骤。
>
> 「导出 PDF」：Windows 用 WebView2 直写文件，Linux 需要本机 Chrome/Chromium 直写文件（没有时改用「打印…」）；macOS 打开系统打印面板，选「存储为 PDF」，纸张与边距按设置生效。「打印…」走系统对话框。Intel Mac 的 `.dmg` 自 v0.3.0 起随发布流程一并产出。

## 特性

**编辑**

- 所见即所得：渲染层排版；光标进入加粗、`==高亮==`、链接等行内样式时展开 Markdown 标记，离开自动收起
- **行内格式**：加粗 `⌘B`、斜体 `⌘I`、行内代码 `⌘⇧\``、删除线 `⌘⇧X`、高亮 `⌘⇧H`、链接 `⌘K`、清除格式 `⌘\`；「格式」菜单、右键与命令面板共用一份命令表
- 1px 代理 textarea 承接输入法；可见光标是 2px 细条。组字有预编辑；确认和普通按键都先把字画出来，文档补丁落地后再收起
- 连续编辑同一窗口时保留已挂载的块，相同 HTML 跳过重绘；专注模式重挂直接标亮当前块
- **源码为准**：保存时**原样写回字节**，不重排格式——`git diff` 干净，可与 agent 协作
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

**界面**

- 显示名：中文 **墨**、英文 **Mo**（macOS Dock / 安装包走本地化显示名；GitHub 仓库已更名为 Mo，应用标识保持不变）
- 欢迎页：新建 / 打开 / 写出第一段（带链接、表格、公式、图片的示例）；最近打开与未保存草稿直接列在首屏，笔记库入口单独一行
- 界面照 [ivyNote](https://ivynote.net/zh) 改：左侧书架树（墨 + 版本徽标 / 全部笔记 / 无标签 / 星标 / 回收站 / 标签 / 文件夹嵌套；底部图标坞切换笔记、筛文件、双链、设置）+ 右侧正文 + 右侧停靠大纲；编辑器顶部是胶囊标签页、面包屑和图标动作
- 单套浅色配色：白纸 + `#f6f8fa` 书架 + 常青绿强调色；不再提供深色、多套命名主题、代码主题与自定义 CSS
- 收起书架即简洁模式（书架顶部按钮或 `⌘⇧M`）；大纲属于当前文档，停靠在右侧，点标题跳转；专注 / 打字机 / 禅在状态栏右侧有开关：专注只亮当前块（`F8`），打字机把光标行留在视口中部（`F9`），禅收起书架、标签与动作行、大纲和状态栏，只留正文（`⇧⌘↩`，Esc 退出）
- 状态栏：左侧文档状态 / 字数（点击看字数统计）/ 行号，中间选区字数，右侧专心写作用的专注 / 打字机 / 禅开关（「视图」菜单与命令面板也保留同名命令）
- **原生菜单栏**：文件 / 编辑 / 段落 / 格式 / 视图 / 帮助（macOS 另有应用菜单与窗口菜单）；与更多菜单、命令面板共用命令分发；「关于墨」显示版本及发行说明提示，「帮助 → 快捷键」与命令表同源（含段落块、视图、导出与打印）
- `⌘K` 插入或编辑链接；`⌘⇧P` 打开命令面板；`⌘/` 切换源码模式。键盘焦点统一 `:focus-visible`；重命名、图注、确认走应用内对话框

**渲染**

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

## 性能

以下为同一份 2.6 MB、12,916 块文稿的历史测量。复杂表格、长代码块等内容会影响单块的布局成本。

| 指标 | 全量 DOM | 块级虚拟化 |
|---|---|---|
| 2.6 MB / 12,916 块文档的 DOM 元素 | 52,604 | **约 108** |
| 首次布局 | 523 ms | **1–2 ms** |
| 总打开耗时 | 719 ms | **63–81 ms** |
| 滚动帧间隔 | — | 中位 **16.7 ms**（60 Hz vsync） |
| 高度估算误差 | — | **约 3%**（目标 < 5%） |

> 测量环境为本机 Tauri WebView2、release 构建。滚动帧间隔与输入到画面更新的延迟是不同指标。
>
> 在 Apple M3 的 macOS 调试版下，1、10、50 MB 的纯段落样本从启动进程到正文可聚焦分别约 1.0、4.5、20.9 秒。每档各测一次。平台、构建和计时口径与上表不同，不能直接比较。[样本结构、内存和滚动测量方法](docs/audit/2026-12-21/recheck/README.md#长文实测)

## 快速开始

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
