# 墨 Mo

**墨落纸上，文现眼前。**

墨是一款为中文写作设计的开源 Markdown 编辑器，适用于 macOS、Windows 和 Linux。直接打开本地 `.md` 文件，写文章、排图表、整理笔记。关掉文稿再打开，墨会记住你读到的段落和上次落笔的位置。

[下载 v0.6.0 正式版](https://github.com/laoertongxue/Mo/releases/tag/v0.6.0) · [这次更新了什么](docs/releases/v0.6.0.md) · [使用指南](docs/guide.md) · [体验文稿](docs/写作体验试用稿.md) · [反馈问题](https://github.com/laoertongxue/Mo/issues)

[![墨 0.6.0 写作窗口，正文、表格和待办清单](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@8fb9a24d7f918d29d39ca6a3a3fac98523fcfdef/docs/screenshot.png)](docs/screenshot.png)

## 写到哪里，下次就从哪里继续

写到半句，滚到几页后查资料，保存并关闭文稿。再打开时，**阅读的位置和刚才的插入点分别保留**。从查找结果退出后，可以直接在命中处继续改字。记录留在本机，关闭「记录最近打开的文件」可暂停恢复。

- **开始写**　点标签旁的铅笔改名。点文末空白即可接着写，末尾是图、表格或思维导图也可以。
- **挪动段落**　拖动段落左侧的手柄，或点开菜单复制、移动和转换段落。选中多条列表项，按 `Tab` 或 `Shift+Tab` 调整层级，子项随父项移动。
- **整理图表**　拖动独立图片调整顺序，拖角调整大小。鼠标移到表格边缘，即可插入或移动整行、整列。最后一格按 `Tab` 继续录入。
- **改错再来**　撤销连续键入可以整串恢复。把 `42` 改成 `45` 后，撤销一次即可找回原来的两位数字。

| 调整当前窗口的页宽 | 直接在表格边缘操作行列 |
| --- | --- |
| [![更多菜单中的默认、较宽与全宽](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@8fb9a24d7f918d29d39ca6a3a3fac98523fcfdef/docs/screenshots/width.png)](docs/screenshots/width.png) | [![在表格左侧插入、移动和删除行](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@8fb9a24d7f918d29d39ca6a3a3fac98523fcfdef/docs/screenshots/table.png)](docs/screenshots/table.png) |

[查看页宽原图](docs/screenshots/width.png) · [查看表格原图](docs/screenshots/table.png) · [浏览全部截图](docs/screenshots)

## 让每篇文章有自己的节奏

在「更多 → 页宽设置」切换**默认、较宽、全宽**。宽表格适合全宽，回到正文时选默认即可。当前窗口会记住你的选择。

在「更多 → 外观与阅读」为单篇文稿选择**紧凑、日常、舒展**，或单独调整字号、行距、段距和版心。日常排版默认使用 16 像素字号和 820 像素版心，已有的单篇偏好会保留。

把鼠标停在字体名称上，或用方向键浏览，先看一小段中英文和代码的效果。选定后再看整篇文章，点「完成」保存偏好。字体与排版偏好不写入 Markdown。

## 从一篇文章开始

下载[写作体验试用稿](https://raw.githubusercontent.com/laoertongxue/Mo/v0.6.0/docs/写作体验试用稿.md)，在墨中打开副本。试试写下第一段、整理排版，再把文章导出给朋友。

- **写作**　初次打开普通文稿时，正文居中，顶部保留一行常用工具。输入 `/` 选择表格、公式或 Mermaid 图表。需要查找章节时展开大纲。
- **改稿**　把网址粘贴到选中文字上可生成链接。插入脚注后，一次撤销可以同时移除正文编号和文末定义。在表格中框选多格即可复制或清空。要改单格内容，先点击目标格。
- **整理**　打开文件夹作为笔记库，输入 `[[` 连接笔记。标签可以写入 front matter，应用内以本地标签元数据为准。
- **找回**　首页可以分别清除未保存草稿和最近打开记录。草稿移入应用数据回收站，恢复时生成独立副本。清除最近记录会移除路径和阅读位置，保留原文件。另有自动保存和本地版本历史，重要文稿请独立备份。

## 换个光线，继续写

在「更多 → 外观与阅读」里选择纸白、暖纸、夜墨或跟随系统。墨优先使用本机的鸿蒙黑体，未安装时自动回退。可以设置全局默认字体，也能为一篇文稿单独选字体。

| 暖纸上的字体管理 | 夜墨与章节大纲 |
| --- | --- |
| [![全局默认字体、当前文稿字体与本机字体预览](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@8fb9a24d7f918d29d39ca6a3a3fac98523fcfdef/docs/screenshots/fonts.png)](docs/screenshots/fonts.png) | [![夜墨下通过大纲定位章节](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@8fb9a24d7f918d29d39ca6a3a3fac98523fcfdef/docs/screenshots/night.png)](docs/screenshots/night.png) |

右下角的三个文字开关可以叠加。**专注**（F8）突出当前段落，**打字机**（F9）让光标行尽量留在视野中央，**禅**（Mac 上按 `⌘⇧↩`）暂时收起工具栏、书架和大纲。禅模式的退出提示会自动淡出，按 Esc 或将鼠标移到窗口底部即可退出。

[![同时开启专注与打字机](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@8fb9a24d7f918d29d39ca6a3a3fac98523fcfdef/docs/screenshots/modes.png)](docs/screenshots/modes.png)

常用 Typora 的作者可以在「帮助 → 快捷键」切换导航方案。两套方案都支持用 `⌘⇧T` 或 `Ctrl+Shift+T` 重开最近关闭的文件。

## 改好文字，再交付

在支持自动间距的系统上，正文会在汉字和相邻的英文、数字之间留出一点空隙。切到源码，原来的字符仍然不变。

要修改文稿本身，打开「更多 → 整理中文排版…」，选择全文、当前块或选区。逐行核对空格和标点，取消不想应用的改动，确认后可一次撤销。

| 中文排版预览 | 按章节演示 |
| --- | --- |
| [![选择要应用的排版差异](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@8fb9a24d7f918d29d39ca6a3a3fac98523fcfdef/docs/screenshots/typography.png)](docs/screenshots/typography.png) | [![将河岸来信按章节演示](https://cdn.jsdelivr.net/gh/laoertongxue/Mo@8fb9a24d7f918d29d39ca6a3a3fac98523fcfdef/docs/screenshots/present.png)](docs/screenshots/present.png) |

默认表格跟随正文可用宽度，列宽平分。若已手动调整部分列，其他列分配剩余宽度。需要分享时，打开「更多 → 导出」。

| 需要 | 导出格式 |
| --- | --- |
| 继续编辑 | Word（DOCX），支持标题层级、跨页表头、链接和本地图片 |
| 打印或交付定稿 | PDF，纸张与边距对打印、Windows/Linux 直出 PDF 与 macOS 打印面板均生效 |
| 在浏览器阅读 | 自包含 HTML，内嵌本地图片、公式和图表，外部资源可能仍需联网 |
| 分享长图 | PNG，长文自动分页，单块过长时建议使用 PDF |

## 下载与安装

| 平台 | v0.6.0 安装包 |
| --- | --- |
| macOS | [Apple Silicon](https://github.com/laoertongxue/Mo/releases/download/v0.6.0/Mo_0.6.0_macOS_aarch64.dmg) · [Intel](https://github.com/laoertongxue/Mo/releases/download/v0.6.0/Mo_0.6.0_macOS_x64.dmg) |
| Windows x64 | [EXE 自定义安装](https://github.com/laoertongxue/Mo/releases/download/v0.6.0/Mo_0.6.0_x64-setup.exe) · [MSI](https://github.com/laoertongxue/Mo/releases/download/v0.6.0/Mo_0.6.0_x64.msi) |
| Linux amd64 | [Debian / Ubuntu](https://github.com/laoertongxue/Mo/releases/download/v0.6.0/Mo_0.6.0_amd64.deb) · [AppImage](https://github.com/laoertongxue/Mo/releases/download/v0.6.0/Mo_0.6.0_amd64.AppImage) |

升级前，请先保存文稿并退出旧版。新旧版本共用本机数据位置。macOS 安装包未通过 Apple 公证，首次打开可能受到系统限制。请核对[发布说明与签名状态](https://github.com/laoertongxue/Mo/releases/tag/v0.6.0)和 [SHA-256 校验清单](https://github.com/laoertongxue/Mo/releases/download/v0.6.0/SHA256SUMS.txt)。

## 本地数据与长文

本地写作无需注册。启动时应用会向 GitHub 查询稳定版更新。远程图片可能发起网络请求，图床和 S3 同步需自行配置。同步功能建议先用独立目录与测试桶验证，尤其要核对双向删除清单。

打开时读取全文并建立索引，滚动时渲染视口附近的内容。Mermaid 按需加载。[性能测试方法与历史数据](docs/performance/README.md)

## 版本记录

**[v0.6.0 正式版](docs/releases/v0.6.0.md)**　重开文稿恢复阅读位置和光标，新增页宽切换、段落菜单、图片拖动与表格行列操作。修复查找后误写、连续输入撤销残留和粗体合段时标记外露。

以下为历史记录。

[v0.5.1](docs/releases/v0.5.1.md) · [v0.5.0](docs/releases/v0.5.0.md) · [Beta 3](docs/releases/v0.5.0-beta.3.md) · [Beta 2](docs/releases/v0.5.0-beta.2.md) · [Beta 1](docs/releases/v0.5.0-beta.1.md) · [全部版本](https://github.com/laoertongxue/Mo/releases)

[开发与测试](docs/build.md) · [前端架构](docs/frontend-architecture.md) · [MIT 许可证](LICENSE)
