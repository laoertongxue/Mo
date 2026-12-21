# MarkEditor 0.3.0 保存、同步与编辑回归

本次覆盖本地 main 工作区，基线为 `9d790828f7d8e7f6fb765c0d1d21625b2d78dca9`。基线之后有未提交修改，不能用这个提交号代表本次实测版本。运行环境为 macOS arm64、Node 26.13.1 和 Cargo 1.97.1。

## 内容保护规则

| 场景 | 通过条件 | 验证入口 |
| --- | --- | --- |
| 保存和另存为期间继续输入 | 版本已变或仍有排队输入时，不清脏状态，不删草稿，不继续关闭 | web/test/save-lifecycle.test.ts |
| 另存为期间切换标签 | 只更新原标签路径和保存状态，当前标签的标题、时间、会话路径不被改写 | web/test/save-lifecycle.test.ts |
| 关闭窗口时重新编辑较早处理的标签 | 关窗前再次检查全部标签。后续取消时保留此前选择放弃的草稿 | web/test/save-lifecycle.test.ts |
| 目录同步遇到已打开文件、无效文档或本地并发变更 | 保留本地和原基线，远端版本写入冲突副本。无本地文件的异常文档跳过并报告 | src-tauri/src/app/s3_sync.rs |
| 下载正常附件或文本 | 未打开的附件可更新。编辑器接收文本后保存，读取磁盘确认一致再记录基线 | src-tauri/src/app/s3_sync.rs、web/test/save-lifecycle.test.ts |
| 输入法与回车 | 组字 Enter 不拆段，同一按键的 beforeinput 不重复提交，独立的快速回车不能被固定时间窗吞掉 | web/test/browser/caret.html |

## 复测命令

在仓库根目录使用已安装的项目依赖运行。浏览器测试使用系统 Chrome 及独立的临时缓存，需空出 1420 和 1421 端口。

```sh
npm test
npm run build
CI=true npm run test:browser
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo rustc --manifest-path src-tauri/Cargo.toml --locked --lib -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo test --manifest-path src-tauri/Cargo.toml --locked --release --lib
npm run tauri build -- --bundles app
git diff --check
```

原生测试另用隔离 HOME、临时 Markdown 文档和本机调试二进制。通过 Vite 临时注入诊断入口，分别启动 `?selftest=1` 与 `?verify=1`。这两个入口会编辑示例文档，应使用临时副本。S3 测试使用本地 HTTP 模拟服务。输入法测试派发合成事件，不能覆盖实体键盘选词和第三方输入法候选窗。

## 自检判据变更

- 单独检查 IME 守卫对非组字 Enter 的处理。编辑器本身会接管正常换行，不能仅凭事件被 preventDefault 判定是 IME 拦截。
- 中文末字测量使用带源码区间的渲染节点。行内格式边界两侧可指向不同文本节点，需核对实际光标坐标。
- 对 20 次输入按实际合并帧撤销，比较撤销前后及重做后的全文，避免撤销到前一轮基准测试。
- 关闭自动保存时验证调度结果，同时要求草稿定时器仍在运行。

## 最终验证记录

| 项目 | 本机结果 |
| --- | --- |
| 前端单测 | 33 个脚本通过，含延迟保存、取消关闭、后台另存为、同步期间再编辑 |
| Chrome 三轮独立冷缓存 | 每轮 596 项通过，0 跳过。UI 54，光标及按键 206，虚拟滚动 29，表格 104，减少动效 3，导出 14，导出布局 184，离线渲染与打印 2 |
| Rust 调试版 | 连续三轮各 360 项通过，0 失败、0 忽略 |
| Rust 发布版 | 360 项通过，含增量编辑差分测试 |
| Rustfmt、严格编译、全目标 Clippy | 通过 |
| WebKit 小文档 | 核心 27/27，公式 8/8，图表 5/5，导出 2/2，模拟 S3 上传 3/3，整篇 PNG 生成成功 |
| WebKit 1,001 块文档 | 核心 27/27，滚动与滚动中输入的跳动均为 0 px。单次样本的按键上屏中位数 2 ms，P95 为 4 ms |
| 原生保存回读 | 临时文档写入中文、Markdown 标记与 emoji，正常保存，关闭标签后重开，全文严格相等 |
| 前端构建 | 类型检查通过。主入口从约 833 kB 降至约 484 kB，PNG 依赖按需加载。图表相关的两个按需加载文件仍超过 500 kB，保留构建警告 |

回归过程中曾有一次模拟 S3 请求失败。测试服务现已明确将接受的连接切回阻塞读取，再设置超时，防止尚无请求数据时提前返回。上述三轮调试版结果取自这次修正之后。

Windows、Linux 打包，macOS Developer ID 公证与下载后的首次安装，以及真实云端账号同步不属于本机已验证结果。

## macOS 应用包与补充复测

首个应用包只有链接器对可执行文件的签名，严格检查提示缺失资源清单。默认构建已改为对整个应用执行 ad hoc 签名，CI 与发布流程增加严格校验。带证书的发布分支显式传入 Apple 签名身份，并检查 Developer ID。两份工作流本地 YAML 解析成功，未触发远程发布。

重新执行 `npm run tauri build -- --bundles app` 得到 arm64 Mo.app 0.3.0（22.72 MiB）。`codesign --verify --deep --strict --verbose=2 src-tauri/target/release/bundle/macos/Mo.app` 通过。直接启动该包，在独立 HOME 下打开临时文档并从最近文件记录回读到相同路径。

变更签名配置后，额外一次调试版测试与发布构建并行时，极密定义重扫耗时 3463.19 ms，超过 3000 ms 上限。保留原阈值，待构建完成后独立重跑全部 360 项通过，真实密度 1096.63 ms、极密 1397.93 ms。高负载下仍有超时风险。
