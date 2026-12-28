# 墨 Mo

**墨落纸上，文现眼前。**

墨是一款为中文写作与排版设计的开源 Markdown 编辑器，支持 macOS、Windows 和 Linux。打开本地 `.md` 文件，在正文里直接写。想核对标记时，切到源码，或把两种视图并排放在一起。

[下载 v0.5.1 正式版](https://github.com/laoertongxue/Mo/releases/tag/v0.5.1) · [这次更新了什么](docs/releases/v0.5.1.md) · [使用指南](docs/guide.md) · [体验文稿](docs/写作体验试用稿.md) · [反馈问题](https://github.com/laoertongxue/Mo/issues)

[![在墨里写《河岸来信》，表格与正文等宽](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@v0.5.1/docs/screenshot.png)](docs/screenshot.png)

## 让每篇文章有自己的节奏

同一台电脑上，工作笔记可以排得紧凑，长篇游记可以留得舒展。在「更多 → 外观与阅读」选择**紧凑、日常、舒展**，或单独调整字号、行距、段距和版心。已有的单篇排版会保留。

把鼠标停在字体名称上，或用方向键浏览，先看一小段中英文和代码的效果。选定后再看整篇文章，点「完成」保存偏好。字体与排版偏好不写入 Markdown。

## 从一篇文章开始

下载[写作体验试用稿](https://raw.githubusercontent.com/laoertongxue/Mo/v0.5.1/docs/写作体验试用稿.md)，在墨中打开副本。试试写下第一段、整理排版，再把文章导出给朋友。

- **写作**　初次打开普通文稿时，正文居中，顶部保留一行常用工具。输入 `/` 选择表格、公式或 Mermaid 图表。需要查找章节时展开大纲。
- **改稿**　把网址粘贴到选中文字上可生成链接。插入脚注后，一次撤销可以同时移除正文编号和文末定义。首次合并表格、写入列宽注释或将 Markdown 图片改写为 HTML 前，会先提示源码变化。
- **整理**　打开文件夹作为笔记库，输入 `[[` 连接笔记。标签可以写入 front matter，应用内以本地标签元数据为准。
- **找回**　首页可以分别清除未保存草稿和最近打开记录。草稿移入应用数据回收站，恢复时生成独立副本。清除最近记录只移除路径。另有自动保存和本地版本历史，重要文稿请独立备份。

## 换个光线，继续写

在「更多 → 外观与阅读」里选择纸白、暖纸、夜墨或跟随系统。墨优先使用本机的鸿蒙黑体，未安装时自动回退。可以设置全局默认字体，也能为一篇文稿单独选字体。

| 暖纸上的字体管理 | 夜墨与章节大纲 |
| --- | --- |
| [![全局默认字体、当前文稿字体与本机字体预览](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@v0.5.1/docs/screenshots/fonts.png)](docs/screenshots/fonts.png) | [![夜墨下通过大纲定位章节](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@v0.5.1/docs/screenshots/night.png)](docs/screenshots/night.png) |

右下角的三个文字开关可以叠加。**专注**（F8）突出当前段落，**打字机**（F9）让光标行尽量留在视野中央，**禅**（Mac 上按 `⌘⇧↩`）暂时收起工具栏、书架和大纲。禅模式的退出提示会自动淡出，按 Esc 或将鼠标移到窗口底部即可退出。

[![同时开启专注与打字机](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@v0.5.1/docs/screenshots/modes.png)](docs/screenshots/modes.png)

常用 Typora 的作者可以在「帮助 → 快捷键」切换导航方案。两套方案都支持用 `⌘⇧T` 或 `Ctrl+Shift+T` 重开最近关闭的文件。

## 改好文字，再交付

在支持自动间距的系统上，正文会在汉字和相邻的英文、数字之间留出一点空隙。切到源码，原来的字符仍然不变。

要修改文稿本身，打开「更多 → 整理中文排版…」，选择全文、当前块或选区。逐行核对空格和标点，取消不想应用的改动，确认后可一次撤销。

| 中文排版预览 | 按章节演示 |
| --- | --- |
| [![选择要应用的排版差异](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@v0.5.1/docs/screenshots/typography.png)](docs/screenshots/typography.png) | [![演示时表格按正文宽度均分各列](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@v0.5.1/docs/screenshots/present.png)](docs/screenshots/present.png) |

默认表格跟随正文可用宽度，列宽平分。若已手动调整部分列，其他列分配剩余宽度。需要分享时，打开「更多 → 导出」。

| 需要 | 导出格式 |
| --- | --- |
| 继续编辑 | Word（DOCX），支持标题层级、跨页表头、链接和本地图片 |
| 打印或交付定稿 | PDF，纸张与边距对打印、Windows/Linux 直出 PDF 与 macOS 打印面板均生效 |
| 在浏览器阅读 | 自包含 HTML，内嵌本地图片、公式和图表，外部资源可能仍需联网 |
| 分享长图 | PNG，长文自动分页，单块过长时建议使用 PDF |

## 下载与安装

| 平台 | v0.5.1 安装包 |
| --- | --- |
| macOS | [Apple Silicon](https://github.com/laoertongxue/Mo/releases/download/v0.5.1/Mo_0.5.1_macOS_aarch64.dmg) · [Intel](https://github.com/laoertongxue/Mo/releases/download/v0.5.1/Mo_0.5.1_macOS_x64.dmg) |
| Windows x64 | [EXE 自定义安装](https://github.com/laoertongxue/Mo/releases/download/v0.5.1/Mo_0.5.1_x64-setup.exe) · [MSI](https://github.com/laoertongxue/Mo/releases/download/v0.5.1/Mo_0.5.1_x64.msi) |
| Linux amd64 | [Debian / Ubuntu](https://github.com/laoertongxue/Mo/releases/download/v0.5.1/Mo_0.5.1_amd64.deb) · [AppImage](https://github.com/laoertongxue/Mo/releases/download/v0.5.1/Mo_0.5.1_amd64.AppImage) |

升级前，请先保存文稿并退出旧版。新旧版本共用本机数据位置。macOS 安装包未通过 Apple 公证，首次打开可能受到系统限制。请核对[发布说明与签名状态](https://github.com/laoertongxue/Mo/releases/tag/v0.5.1)和 [SHA-256 校验清单](https://github.com/laoertongxue/Mo/releases/download/v0.5.1/SHA256SUMS.txt)。

## 本地数据与长文

本地写作无需注册。启动时应用会向 GitHub 查询稳定版更新。远程图片可能发起网络请求，图床和 S3 同步需自行配置。同步功能建议先用独立目录与测试桶验证，尤其要核对双向删除清单。

打开时读取全文并建立索引，滚动时渲染视口附近的内容。Mermaid 按需加载。[性能测试方法与历史数据](docs/performance/README.md)

## 版本记录

**[v0.5.1 正式版](docs/releases/v0.5.1.md)**　新增三种单篇排版预设和字体试看，调整中英混排、标题断行和导出分页，修复启动时控件短暂堆在左上角的问题。

以下为历史记录。

[v0.5.0](docs/releases/v0.5.0.md) · [Beta 3](docs/releases/v0.5.0-beta.3.md) · [Beta 2](docs/releases/v0.5.0-beta.2.md) · [Beta 1](docs/releases/v0.5.0-beta.1.md) · [全部版本](https://github.com/laoertongxue/Mo/releases)

[开发与测试](docs/build.md) · [前端架构](docs/frontend-architecture.md) · [MIT 许可证](LICENSE)
