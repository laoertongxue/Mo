# 墨 Mo

本地优先的 Markdown 编辑器，支持 macOS、Windows 和 Linux。

直接在排好版的正文中写作，随时切换到源码或分栏视图。打开文件夹就能用书架整理笔记，保存后仍是普通的 `.md` 文件。

**[下载最新版](https://github.com/laoertongxue/Mo/releases/latest)** · [试写一篇文章](docs/写作体验试用稿.md) · [使用指南](docs/guide.md) · [开发与测试](docs/build.md)

![墨的写作界面，左侧是书架，右侧是章节大纲](docs/screenshot.png)

## 下载

| 系统 | v0.4.2 安装包 | 如何选择 |
| --- | --- | --- |
| macOS | [Apple 芯片 DMG](https://github.com/laoertongxue/Mo/releases/download/v0.4.2/Mo_0.4.2_macOS_aarch64.dmg) · [Intel DMG](https://github.com/laoertongxue/Mo/releases/download/v0.4.2/Mo_0.4.2_macOS_x64.dmg) | 在「关于本机」查看芯片或处理器 |
| Windows x64 | [EXE](https://github.com/laoertongxue/Mo/releases/download/v0.4.2/Mo_0.4.2_x64-setup.exe) · [MSI](https://github.com/laoertongxue/Mo/releases/download/v0.4.2/Mo_0.4.2_x64.msi) | EXE 可自选快捷方式、文件关联和右键菜单 |
| Linux amd64 | [DEB](https://github.com/laoertongxue/Mo/releases/download/v0.4.2/Mo_0.4.2_amd64.deb) · [AppImage](https://github.com/laoertongxue/Mo/releases/download/v0.4.2/Mo_0.4.2_amd64.AppImage) | Debian 和 Ubuntu 可用 DEB，也可选择 AppImage |

[安装包校验值](https://github.com/laoertongxue/Mo/releases/download/v0.4.2/SHA256SUMS.txt) · [更新说明与签名状态](https://github.com/laoertongxue/Mo/releases/tag/v0.4.2)

从 v0.3.0 或更早版本升级时，请先保存文稿，再手动下载与原安装格式一致的安装包。

## 写作与整理

- 用大纲跳转章节，用 `[[` 连接笔记。标签可以写入文件的 front matter，应用内以本地标签元数据为准。
- 自动保存、草稿恢复和本地版本历史帮助找回改动。删除的笔记可以从应用数据回收站恢复。
- 支持表格、公式和 Mermaid 图表，可导出自包含 HTML、PDF、Word 和分页 PNG。纸张与边距对打印、Windows/Linux 直出 PDF 与 macOS 打印面板均生效。

## 长文性能

打开时读取全文并建立索引，滚动时只渲染视口附近的内容。连续输入时，图表会等到停笔后再排版。[查看测试方法与历史数据](docs/performance/README.md)

## 版本记录

**v0.4.2** 改进中文组字与撤销，优化长文分页、快速滚动和后台草稿写入。

以下为历史记录，见 [GitHub Releases](https://github.com/laoertongxue/Mo/releases)。

[MIT 许可证](LICENSE)
