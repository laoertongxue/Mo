# 第四轮：第三轮“已知限制/降级/近似”清零（2026-12-20）

> 起点 `main` @ `246bbef`；用户明确不接受把“安全降级/近似/运行时兜底”当完成，要求把第三轮报告 §3 仍存的限制真正修掉并验证。
> 本轮提交：`42bdad2`（details 写回源码 + burst Seed + Rust MergeMode）、`fc537c1`（估算器清零 + R-15 双反斜杠回归）、`dc3199c`（F-06/F-12 容器/嵌套/多表完整编辑）+ 本文档/证据提交。
> 方法：3 路并行（表格全量重做、估算器清零、输入/details/merge seed 三态）+ root 真机/真 Sogou IME/只读/整合验证；表格与输入在独立 worktree 提交，cherry-pick/打补丁合入 main。

## 1. F-06 / F-12：不再降级，容器表与嵌套/多表完整可编辑

### 1.1 实现（`markup-edit.ts` 重写 + 新 `table-dom.ts` + `main.ts` 表格接线）

- **容器 Markdown 表**（引用 `>` 多级、列表首行 `- |…|`/`1. |…|` + 续行缩进、`- item` 后缩进表、`> - `、`- - `、无外竖线表）：按行拆「前缀 + 表体」，全部 API 保留每行前缀：
  `isTable / tableRowCount / tableCellStart / tableCellStartAtIndex / tableCaretCell / tableDataIndex / tableColIndex / tableCellOffset / tableNav / tableAddRow / tableDeleteRow / tableDeleteRowAt / tableInsertColAt / tableInsertCol / tableInsertColTarget / tableAlign / tableSetColWidth / tableColWidths / tableMerge`。
  新行/新列/对齐/删行/`mo-cols` 注释都带容器前缀；`tableMerge` 在容器内输出带前缀的 raw HTML 表（列表首行 `- <table>`、续行缩进）。
- **容器 HTML 表**（手写或合并后）：`isHtmlTable` 识别；直接 `tr/td/th` 结构操作加行/插列/删行/`<colgroup>`/容器内 `mo-cols` 注释，保留容器前缀；onMount `annotateHtmlTables` 给容器/嵌套 raw HTML 的 `<td>/<th>` 与内表注入**源码精确 `data-src`**（空新格用开标签区间），点击/输入/caret 映射到正确格；空新格 caret 用 `tableEmptyCellRect` 兜底画在自身。
- **F-12 多顶层/嵌套 HTML 表**：`parseHtmlTablesAll` depth-aware token 栈，支持任意层嵌套 `<table>`、同块多个顶层表、省略可选闭合标签（`</td>/</th>/</tr>/<tbody>`）；全部 API 增加可选 `table=0` 目标索引（旧调用兼容），`tableIndexAt/tableTargetAt` 按 caret/目标定位；`tableMerge/Align` 对 HTML 表安全 no-op（Markdown 语义，不破坏原表）。
- **接线/交互**：`wireTable` 逐表接列宽手柄（`dataset.tableIndex`）；`cellAt` 要求 `cell.closest('table')===table`；`cellRange`/`paintCellRange` 只作用于目标表；`applyTableWidths` 逐表应用 colgroup/表尾注释（多表/嵌套各写自己的 `<colgroup>`，单表与容器单表沿用表尾 `mo-cols`）；右键目标由 `target.closest('table')` + 块内 DOM 表序号传目标表/格，给出正常表格菜单（**不再显示“容表/嵌套暂不支持”提示**）；`handleTableTab` 走 `tableTargetAt` + 末格加行落目标表；`applyTableEnter` 支持容器 MD/HTML、多/嵌套表（格内 `<br>`，结构行吞掉 Enter）；只读仍不接手柄/不编辑/只显示只读提示。

### 1.2 验证

- **Node**：`table-deep.test.ts` 原 F-02..F-11 回归断言保留（F-08 colspan 仍用无 colspan 3 列对照），改写的 F-06/F-12 由「安全 no-op」改为完整编辑断言；新增容器/多表/嵌套/前缀/注释/CRLF/默认 tableIndex 兼容/静态接线守卫。`tsc --noEmit`、`npm test`（30 脚本）0 失败。
- **真 Chrome**：`table.html` **104 项全过**；全 `test:browser` **557 ok / 0 FAIL**（此前 491）。覆盖引用/列表表加行/插列/删行/列宽/合并、容器 HTML、多/嵌套表内外层各自增删行列宽真实像素、`cellAt/tableCellGridPos/annotateHtmlTables`+`caret.ts` 映射、空新格 caret/点击、`applyTableWidths`。
- **Rust 结构**：`/tmp/mo-probe` 对 85 组生成的容器/多/嵌套改写：**85/85 仍为 1 个 Quote/List/HtmlBlock、含 table、无容器外 Paragraph/`<p>|` 幽灵**（覆盖 CRLF、多级引用/列表、合并后再操作、嵌套内外层、多顶层、省略闭合标签）。
- **真 Tauri（debug Mo，隔离 HOME/vault，后台探针 + 真实 Rust）**：
  - 打开含 5 块的 fixture：meta 5；引用 MD 表/列表 MD 表/顶层 HTML 表/嵌套两表/普通表 `.col-resize` 分别 2/2/2/4/2（共 12）——容器/嵌套均已有手柄，不再是 0。
  - 引用 MD 表 `q1` 右键菜单正常（左/中/右对齐、下方加一行、右侧加一列、删除此行，无“不支持”）；点「下方加一行」→ 源码 `> | qa | qb | … > |  |  |`；仍 meta 5/1 Quote/手柄 2，下一块 top 自适应 260；光标落新行。
  - 列表 MD 表 `l1` 右键「右侧加一列」→ `- | la |  | lb |` / `  | --- | --- | --- |` / `  | l1 |  | l2 |`；仍 1 List/手柄 3/meta 5。
  - 容器 HTML：`> <table>…` 与 `- <table>…` 各 1 块、各 2 手柄、td 均有 `data-src`；点 `q1` 输入 X → `> <tr><td>qX1</td><td>q2</td></tr>`；右键 `q2` 加行 → `> <tr><td></td><td></td></tr></tbody>`（仍在 quote 内），块高 127→142、下一块 top 245→260；点 `l1` 输入 Y → `<td>lY1</td>`，容器前缀不丢。
  - 多/嵌套 HTML：`inA` 的 td 标注 `data-src="59:62"`；点击 → focus 3/sel 61/caret block；输入 Z → 仅内层 `<td>inZA</td>`，外层 `outA/outB/outC` 不变；右键 `inB` 加行 → 内层 rows 1→2、外层仍 2，新 `<tr>` 落在内层 `</tbody>` 前；右键 `outB` 加行 → 外层 rows 2→3、内层仍 2，新行落在外层 tbody；源仍是 1 个 HTML 块 + 后续普通表/段落，meta 5。

### 1.3 边界（如实记录）

- 同一块里同时混用 **Markdown 表与 raw HTML 表** 时，目标表索引在 MD 区域与 HTML infos 两套解析间未统一（纯容器 MD、容器 HTML、纯 HTML 多表/嵌套均已覆盖）；不建议同块混排。
- 未闭合且无 `</table>` 的畸形 raw HTML 表仍不识别（原行为）；仅支持省略可选闭合标签。
- 同块多表/嵌套表的列宽只写各自 `<colgroup>`；手工在这些块尾只写一个全局 `<!-- mo-cols -->` 会被忽略（单表与容器单表仍读/写表尾注释）。
- raw HTML 表的对齐/再合并仍为语义 no-op（菜单不提供）；Markdown 表合并/对齐完整支持。
- `<template>`/`<svg>` 内的 `<table>` 与浏览器会重排的畸形表未覆盖；列宽拖动后光标保持为 `mapCaretOffset` 启发式，真机未实际拖拽（Chrome 覆盖拖拽几何）。
- F-06/F-12 原清单之外新增的支持范围以本节为准；无“暂不支持编辑容器/嵌套表”的降级。

## 2. 估算器清零（`blocks.rs` + `virtual.ts`，真实 Rust meta × 真 Chrome）

**结果：137 个 fixture / 179 块行，`|actual−est| > 1px` 的行 = 0，最大误差 0.6px**（修复前同一批 130 fixture 有 70 行 >1px，最大 639.3px）。完整表：`/tmp/round3-estimator/out/final-all-comparison.md`、`REPORT-R4.md`。

新可选元数据（旧字段全保留作旧后端回退；`estimateHeight` 签名不变）：

| 字段 | 用途/来源 |
|---|---|
| `fixed_height` | HTML 根显式 height/min-height（`htmlBox` 200/200、Width 120、Min 140） |
| `media_width/media_height/media_count` | raw `<img>` width/height/style、Markdown 默认 400×260、`{width=N}`→N×0.65、max-width 夹 744；坏图按 `.img-fail` 占位（`paraImg` 288/287.7、`paraImgTooWide` 687/687.1、`htmlImgBlock` 267/266.6、坏图 38/37.5） |
| `heavy_kind / heavy_content_h` | KaTeX 行间/段落内 `$$…$$`（frac/sqrt/integral/pmatrix/cases/aligned 规则）/mermaid（graph TD/LR/RL/sequence/class/unknown）结构启发；`katexFence` 44/43.8、frac 54/53.5、integral 66/65.9、`paraMathDisplay` 66/65.9、Sum 74/74.2、`mermaidFence` 265/265.0、seq 360/360.0 |
| `table_col_widths` | 表尾 `mo-cols` 或 `<colgroup>` 的 width/style；优先实际列宽、auto 列按内容比例分剩余；`tableMocolsLong` 166/165.6、`htmlTableColgroup` 166/165.6、sum 重归一样例 141/141.0 |
| `list_tree` | 每顶层项 `blocks:[{kind(段/代码/嵌套列表),chars,lines,loose,items}]`+task；`listLooseMulti` 145/145.1、3 段 223/222.5、`listTwoCode` 271/271.1、`listNestedLoose` 177/176.8、deep 240/240.2 |
| `quote_blocks` | Quote/Alert 直接子块序列（段落/代码/列表）；`quoteCode` 149/148.9、两代码块 220/219.8、quoteList 153/153.1、alertCode 169/168.5、alertList 150/150.1 |
| `code_span_count` | 行内代码行盒 +2.3px（`tocCode` 50/50.0） |
| `front_matter` 展开 | `Virtualizer.setFrontMatterOpen`（main `wireFrontMatter`/toggle 同步）；默认折叠 27，展开未挂载/relayout 用 `27 + lines*codeLineH+52`：真实 Chrome `.fm-toggle` 含按钮 195/590，估 195.1/589.8；mounted 实测不被 setter 覆盖；折叠重挂回 27 |
| 标定 | `deriveCharsPerLine` 保持整数行交集；`recalibrate` 累计样本、文首 `scrollTop ≤3×clientHeight` 内才重试（≤4 次）、一次生效/滚离锁定；`calText/calContam/paraImg` 保持 45.09；真 Chrome 46 短段→6 长段：滚 y=900 重标 84.00 且 `driftPx=0`，直接 y=1800 则锁定 45.09 |

其它：mermaid 一行式 `graph TD; A-->B; B-->C` 解析修正；`estimate_inline_visible` 不再把图片后 `{width=N}` 计入可见字符；69 个原 fixture + 新增媒体/固定高度/KaTeX 多公式/mermaid 多图/列宽/列表树/Quote/Alert/坏图/FM 展开/标定重试断言进 `estimate-ux07.test.ts`、`estimate.test.ts`、`browser/virtual.html`；`virtual.html` +11 条 Chrome 测试，全 `test:browser` 502（估算器单独时）→ 合表后 557。

**本质边界（不是已知 fixture 偏差）**：图片内在尺寸不在 Markdown/meta 中——未加载前未知图按 400×260 默认、坏图按编辑器占位；KaTeX/mermaid 用结构启发式，非常规公式/图挂载前可能有差、挂载后 remeasure 校正；HTML 只提根元素固定高度；行内代码按段计一次；未知 mermaid 给 160 占位。

## 3. `<details>` open 写回源码 + burst Seed 三态（`42bdad2`）

### 3.1 details：运行时状态改为源码真值
- 新增 `web/src/details-source.ts`：`scanDetailsTags/setDetailsOpenInSource/detailsCaretAfter`——扫描源码真实 `<details ...>` 开标签，跳过注释/CDATA/声明、```/~~~ 围栏、行内代码、其它标签引号属性里的 `<details>`、script/style/textarea/title 原文、反斜杠转义/双反斜杠；按源码文档序先外后内对应 DOM `querySelectorAll('details')`，按 ord 加/删布尔 `open`（保留其它属性/空白/大小写；`open=""`/`OPEN`/多行均可删）。
- `main.ts` toggle 捕获：先 `rememberDetailsOpen + remeasure`，`if (!readOnly) mutateBlock(idx, src=>setDetailsOpenInSource(src,ord,target.open), detailsCaretAfter)` 走正常编辑队列；程序性 restore 用 `WeakMap` 登记目标值抑制 toggle 回写；`detailsOpenMemo` 仅在只读/在途过渡兜底，写回 applied/matched 后清除，undo/redo/重开以源码为准；离屏旧 DOM 不写。
- Mock E2E **31 ok**：开→源码 `<details open>`、1 edit；输入 XY 保持 open 且无额外写回；undo XY 仍 open；undo open→源码无 open/DOM 闭合；redo 恢复；关闭→源码删 open；嵌套只改目标 ord；只读 0 edit；合成 `.click()` 正常；两并列 details 各改各块。
- **真 Tauri**：初始 closed/meta2/块高 23；点 summary → 源码 `<details open>`、DOM open、块高 70、下一块 top 141→188、caret 可见；点正文输入 X/Y → `折叠正文XY一段`、保持 open/top188/meta2；**undo1** 去 XY 仍 open；**undo2** 去 open 并闭合（高 23/top141）；redo1 重新 open；redo2 恢复 XY。真实源码与 DOM 逐项一致。

### 3.2 burst Seed 三态：首字+后续同帧、不并旧链
- Rust `edit.rs`：`MergeMode { Off, Merge, Seed }` + `edit_with_mode`（`edit_with_merge` 保留 wrapper）；`lib.rs` `edit` 新增可选 `merge_seed`（JS `mergeSeed`）。`Seed` 跳过并入上一帧（清旧 tail），仅当本帧为**单字符纯插入/删除**才置 `merge_tail`（供后续单字键入 `Merge` 并入），多字替换/IME/粘贴/换行/undo/redo 保持 Off/清尾。
- 前端 `burstMode(reason,base,d,seed)`：仅 `reason==='input'` 且可合并形状时 Seed/Merge；IME/粘贴/多字/换行/选区替换 Off；`gotoTab` 目标标签有未闭合链才 one-shot `mergeSeedNext`；`commitInput/commitSource` 传 `{merge, mergeSeed}`，Open chain 维护与 IME/paste/undo/命令清理；保留旧 `burstMerge/isBurstEdit` 导出。
- Mock E2E **51 ok**：A `ab` 一帧→切 B `xy`→回 A `c`(seed)/`de`(merge)：undo1→`ab`、undo2→空，B 保持 `xy`；删除 seed（连删 b/a）：undo1 恢复 `ab`、undo2 恢复 `c`→`abc`、undo3 空；源码模式同；切回后首键 IME/paste 清旧链且不 seed；单字 IME/粘贴不并前 burst；Backspace 连击仍合并；Ctrl+0 无 edit。
- **真 Tauri**：A 键入 `ab`→`Aab`；切 B 键入 `xy`→`Bxy`；回 A 键入 `cde`→`Aabcde`；**Cmd+Z 一次→`Aab`，第二次→`A`**；B 仍 `Bxy`。证明 `mergeSeed` 真实 IPC 与 Rust 三态生效。

## 4. 真 Sogou IME（守卫后重测）+ 只读真机

> 隔离 HOME/vault + debug Mo；用 `/tmp/verify-deep/scripts/x.sh` 仅在桌面空闲门控下短暂置前（每次约数秒），trap 恢复原前台应用；有真实候选窗/预编辑（见 `evidence/r4-ime-*.png`）。

- **空 H1**：点空 `# ` → sel 2、caret block 高 51.19（40px/700）；真 Sogou 输入 `xiufu` → preedit `fu` 可见，字体 `700 40px/47.1`、rect 紧贴 caret；空格提交后源码 `# xiu服`（仍 1 块合法标题，无丢字/错位）。
- **空列表项**：点击 → sel 2、caret 29.7px；输入 `ni` → preedit `ni` 16.5px/400、rect 在空项行内；空格提交 → `- 你`；后续空任务仍在。
- **空任务项**：点击 `- [ ] ` → sel 11、caret 29.7px 在行内；输入 `hao` → preedit 16.5px/400、位于任务行；空格提交 → `- [ ] 好`。
- **空引用**：点击 `> ` → sel 2、caret 28.8px/16px；输入 `ma` → preedit 16px、位于引用行；空格提交 → `> 吗`。
- **守卫（真实 composing 中）**：
  - Cmd+Z：第二段末尾输入 `xiu` → 源码只先落 `x`、preedit `iu` 可见；按 Cmd+Z → 源码仍 `第二段目标x`（未被撤销/损坏），preedit 保留；继续 `fu` + 空格提交 → `第二段目标x修复`，第一段不动。
  - Cmd+B：输入 `ni`（compositionstart/update 事件与 preedit 实测在组字）→ Cmd+B → proxy 仍 `第二段目标ni`、源码不变（未插入 `**`）；空格提交 → `第二段目标你` 纯文本。
  - Tab：空列表项输入 `ni`（preedit 可见）→ Tab → 源码仍 `- 列表项目`、preedit 保持；空格提交 → `- 列表项目泥`（未缩进/未拆列表）。
  - 说明：若 Sogou 处于英文/直通态（无 composition，输入直接落字），Cmd+B/Tab 按普通编辑器快捷键处理属预期，不算 IME 守卫失败。
- **只读真机**：命令面板输入「只读模式」回车 → `.md-proxy.readOnly=true`、`.col-resize` 2→0、状态「只读模式：开（不能编辑）」；点正文输入 Z 无源码变化；右键表格首项为「只读模式：不能修改表格」（无表格编辑项）；再次命令面板关闭 → readOnly=false、grips 回 2、状态「只读模式：关」。
- **R-15 双反斜杠边角**：`outline.rs` 新增回归并通过（`# \\[[页面]] 尾`→`\页面 尾`、`# \\==高亮== 尾`→`\高亮 尾`、`# \\[[页面|别名]] 尾`→`\别名 尾`），与本轮补测前端 postprocess 输出一致。
- **未复跑项（如实）**：纯图/嵌套 reveal 的**真 Sogou**组合输入在本次桌面门控窗口里未完成（中断前未保存证据）；这两项由真 Chrome 合成 composition（pure-image 41/41、reveal 36/36、F7 11/11）+ 前轮真机纯图 ASCII/左右 caret、真机真实点击展开+输入 ASCII（round3）覆盖。

## 5. 验证汇总

- Rust：`cargo test --lib` **333 passed, 0 failed**；`clippy --all-targets -- -D warnings`、`rustc --lib -- -D warnings` 通过；`MD_FUZZ_SEEDS=200 MD_FUZZ_STEPS=120` release 通过（3.06s）。
- 前端：`npx tsc --noEmit`、`npm run build` 通过；`npm test` **30 脚本 0 失败**（新 details-source/inline-reveal 等）；`npm run test:browser` 真 Chrome **557 ok / 0 FAIL**（table 104、virtual 含 11 新、caret 202、其余回归）。
- 真机：details 源码写回/undo/redo、burst seed A/B 跨标签、容器 MD/HTML + 多/嵌套表真实右键/输入/手轮、只读命令面板开关、真 Sogou 空 H1/列表/任务/引用 + 守卫矩阵。
- 清理：容器/探针/Chrome/Vite 均停，localStorage 恢复备份（17 键），vault 删除 r4 临时 fixtures；前台恢复。
- CI：`6aa3e2c` 的静态检查、ubuntu/macos/windows 测试与三平台打包 **全部 success**（run `50573408244`）。此前 `b695be7` 的 ubuntu 浏览器 E2E 有 5 条新虚拟器断言硬编码 macOS 字体高度（FM 展开 195/折叠 27/初始 cpl 45.09）失败；`6aa3e2c` 改为平台无关断言（实挂高度在估高 ±6 内/紧凑态 15–35/用本机初始 cpl 基线/远滚保持自身基线），本地 557 ok 后三平台全绿。

## 6. 仍存边界（不属于本轮原清单/不伪装修复）

1. 表格 §1.3：同块 MD+raw HTML 混排索引未统一、无 `</table>` 畸形 raw 表不识别、多表列宽只写各自 `<colgroup>`、raw HTML 对齐/合并语义 no-op、`<template>/<svg>` 表、列宽拖动后光标启发式。
2. 估算器 §2 本质边界：未知图内在尺寸默认、KaTeX/mermaid 结构启发（非常规图/公式）、仅 HTML 根固定高度、未知 mermaid 160。
3. 真 Sogou 未复跑纯图/嵌套 reveal（见 §4）；本机真实输入法事件中英文直通态快捷键属预期。
4. 既有非本轮项：R-08 保守重扫开销、R-13 自引用回退仅删首个（视觉已有定义引用）、R-15 仅同源文本节点（跨元素合成标记前端同不折）、多行/极端畸形 details HTML（`<template>`/`<pre>` 内反引号等）、只读 memo save-as key。
