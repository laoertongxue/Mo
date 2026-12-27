# 墨 Mo

**墨落纸上，文现眼前。**

墨是一款为中文写作设计的开源 Markdown 编辑器，支持 macOS、Windows 和 Linux。直接在排好版的正文里写作，光标移入加粗、链接等内容时再查看标记。保存后仍是本地的 `.md` 文件。

[下载稳定版](https://github.com/laoertongxue/Mo/releases/latest) · [试用 0.5.0 Beta 3](https://github.com/laoertongxue/Mo/releases/tag/v0.5.0-beta.3) · [使用指南](docs/guide.md) · [反馈问题](https://github.com/laoertongxue/Mo/issues)

![墨 Beta 3 的单栏写作界面](docs/screenshot.png)

## Beta 3 · 写作时把文章留在眼前

初次打开普通文稿，顶部只留一行工具。打开「更多 → 外观与阅读」，在文章上方预览纸白、暖纸或夜墨。点「完成」保存，按 Esc 回到改动前的设置。书架和大纲随时可以重新展开。

| 暖纸与设置弹窗 | 夜墨与章节大纲 |
| --- | --- |
| ![暖纸上的外观设置弹窗](docs/screenshots/settings.png) | ![夜墨外观与展开的大纲](docs/screenshots/night.png) |

**习惯 Typora？** 在「帮助 → 快捷键」里切换导航方案。两套方案都可以用 `⌘⇧T` 或 `Ctrl+Shift+T` 重开最近关闭的文件。可以直接引用带中文文件名的本地图片。首次合并 Markdown 表格、把图片改写为 HTML 或写入列宽注释前，墨会先说明文件将怎样变化。

**想统一一篇文章的中文排版？** 选中文字，打开「更多 → 整理中文排版…」。选择范围、逐行核对，取消不想应用的改动。确认后的修改可以一次撤销。

![选择要应用的中文排版差异](docs/screenshots/typography.png)

## 从一篇文章开始

下载[写作体验试用稿](docs/写作体验试用稿.md)，在墨中打开副本。试着改写开头，在大纲跳到下一节，再把它导出给别人。

- **写作**　正文、源码、分栏三种视图可以随时切换。选择文字就能修改格式，在空行输入 `/` 插入表格、公式或 Mermaid 图表。
- **改稿**　用章节大纲、全文查找替换和跨段选区整理长文。可自定义常用快捷键，随时撤销与重做。
- **整理**　打开文件夹作为笔记库，用 `[[` 连接笔记。标签可以写入 front matter，应用内以本地标签元数据为准。
- **找回**　可开启自动保存，使用草稿恢复和本地版本历史。移入应用数据回收站的文稿可以恢复。重要文件请另做备份。

## 把作品交出去

| 需要 | 导出格式 |
| --- | --- |
| 给别人继续编辑 | Word（DOCX），支持标题层级、跨页表头、链接和本地图片 |
| 打印或交付定稿 | PDF，纸张与边距对打印、Windows/Linux 直出 PDF 与 macOS 打印面板均生效 |
| 用浏览器阅读 | 自包含 HTML，内嵌本地图片、公式和图表，外部资源可能仍需联网 |
| 分享长图 | PNG，长文自动分页；单块过长时建议使用 PDF |

## 下载和安装

[稳定版](https://github.com/laoertongxue/Mo/releases/latest)适合日常使用。[Beta 3 更新说明](docs/releases/v0.5.0-beta.3.md)列出本轮改动与已知限制。测试版可能与稳定版共用设置或覆盖安装，试用前请备份文稿。

| 系统 | 选择安装包 |
| --- | --- |
| macOS | Apple 芯片选 `aarch64.dmg`，Intel 选 `x64.dmg` |
| Windows x64 | EXE 可选择快捷方式、文件关联与右键菜单，也提供 MSI |
| Linux amd64 | Debian 和 Ubuntu 可用 DEB，其他发行版可试用 AppImage |

请以对应发布页的签名说明和 `SHA256SUMS.txt` 为准。本次 macOS 测试包未公证，浏览器下载后系统可能阻止首次打开，未签名的 Windows 安装包可能出现安全提示。升级前请先保存文稿，选择与原安装方式一致的格式。

## 本地数据与长文

本地写作无需注册。应用启动时会向 GitHub 检查稳定版更新。图床和 S3 同步需自行配置；远程图片可能发起网络请求。同步仍在验证中，建议先用独立目录和测试桶。

打开文稿时读取全文并建立索引，滚动时渲染视口附近的内容，Mermaid 图表按需加载。[性能测试方法与历史数据](docs/performance/README.md)

## 版本记录

**[v0.5.0-beta.3](docs/releases/v0.5.0-beta.3.md)**　改进连续编辑、导航快捷键和 Markdown 兼容提示。新增单栏默认布局、三种外观、中文排版预览与设置弹窗。

**[v0.5.0-beta.2](docs/releases/v0.5.0-beta.2.md)**　修复从欢迎页新建后偶尔无法立即输入的问题。PDF 和 HTML 不再重复显示同名标题，打印时勾选状态更清楚，macOS 的短首段尽量随标题一起分页。

**[v0.5.0-beta.1](docs/releases/v0.5.0-beta.1.md)**　改进中文输入、文稿保护、Markdown 往返编辑和四种导出格式。

以下为历史记录，见 [GitHub Releases](https://github.com/laoertongxue/Mo/releases)。

[开发与测试](docs/build.md) · [前端架构](docs/frontend-architecture.md) · [MIT 许可证](LICENSE)
