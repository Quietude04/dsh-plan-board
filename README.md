# 规划台 · dsh-plan-board

**中文** | [English](README.en.md)

> [!IMPORTANT]
> **AI 生成归属**：本项目的全部代码与文档由 **DeepSeek Harness（DSH）中的 DeepSeek-V4.1-Flash（High）** 生成；用户提出需求、参与测试、验收并授权发布。引用或复用前请谨慎核对实现、测试范围与引用来源，详见 [AI 生成归属与引用说明](AI-ATTRIBUTION.md)。

把你在 DeepSeek Harness（DSH）里说过的目标、打算、已完成事项和下一步，整理成一份长期保存的规划。DSH 里有一个「规划台」页面；Windows 桌面上还有一个**独立运行、始终置顶**的挂件应用。

![规划台桌面挂件](docs/widget-preview.png)

> 这不是一个后台偷看所有聊天的机器人。日常整理由指定的**主规划对话**里的助手调用工具完成。遇到复杂、含糊或正在纠结的规划，助手会主动独立地分析，给出**实用的建议和可行的分阶段规划**，而不是只补充背景或把问题丢回给你；需要更多背景时，也会按需使用当前 DSH 已配置的跨对话记忆 / 历史检索能力。只有关键信息会明显改变路线时，它才会问你几个关键问题，并且通常会先给出一版可讨论的方案。你只想记下来时，直接说「只记录，不用建议」即可。

## 功能

- **分区标题更简洁**：短期、长期、已完成、已放弃、成就。
- **短期 / 长期目标**：标题、原因、期限（只记你明确说过的日期）、状态（进行中 / 暂停 / 已完成 / 放弃）、步骤和「现在该做」。
- **主动给出实用建议与可行规划**：助手会先独立判断优先级、步骤顺序、主要风险与取舍，给出 1–3 条具体建议和一条可讨论的分阶段路线；跨对话记忆只是补充背景，不是建议的前提。建议（`advice`）、普通备注（`note`）和已确认的决定（`decision`）分开保存；点开目标卡就能查看、编辑或删除。
- **在挂件里直接编辑**：新增 / 编辑目标、修改短期/长期分类、增删改步骤、勾选完成、指定「现在该做」、撤销上一步。修改立即写回同一份数据，DSH 页面和独立应用始终一致。
- **所有区块都能折叠并按 3 条展示**：短期、长期、已完成、已放弃、成就都能整段收起或展开；每组默认最多显示 3 条，其余用「展开其余 N 个」查看。
- **完成后自动清理，可收藏为成就**：普通已完成条目默认保留 90 天，可在「外观」或 DSH 页面选择 30 / 90 / 180 / 365 天或永不自动清理。清理前会写备份 `plan.cleanup-backup.json` 并加入撤销栈；收藏为成就的条目不会自动清理，单独显示在「成就」分组，可随时取消收藏回到普通已完成。
- **勾完最后一步会询问是否完成**：手动「标记完成」始终保留；勾选最后一个未完成步骤时会弹出「已完成 / 还没」确认。选「还没」后，同一组步骤不会反复询问，直到添加新步骤等步骤集合发生变化再提醒。
- **外观可调**：跟随系统 / 浅色 / 深色三种主题；6 种预设强调色和系统取色器。设置只保存在本机，立即生效。

| 目标详情与建议备注 | 外观设置 |
| --- | --- |
| ![目标详情与建议备注](docs/widget-details.png) | ![外观设置](docs/widget-appearance.png) |

- **DSH 启动时自动检查**：每次 DSH 启动并加载插件，插件检查本地数据、写入连接心跳，并向主规划对话排队发送一条启动同步请求。主对话随后核对有无漏记，用一两句话汇报，不会刷屏贴整份清单。
- **不依赖 DSH 运行**：独立桌面应用有自己的进程、运行时、数据目录和快捷方式。关闭 DSH 后仍可查看和编辑；再次打开 DSH 会自动重新连接并完成启动检查。
- **本地优先**：规划数据、外观和连接状态都在本机，没有遥测，挂件也不开放网络端口。

## 快速开始

### 环境要求

- 支持插件的 DeepSeek Harness Desktop 0.3 系列（在 0.3.0-rc.4 上开发并验证）。
- 仅独立桌面挂件需要 Windows 10/11；DSH 侧栏页面本身跨平台。
- 一个可供挂件复用的 stock Electron：默认查找 `~/.dsh/electron/electron.exe`（DSH 或 `dsh-pet` 安装过独立 Electron 的机器通常已有），也可以用环境变量 `DSH_PLAN_BOARD_ELECTRON` 指向一个同目录带 `resources/default_app.asar` 的 `electron.exe`。

### 安装

1. 克隆仓库：

   ```powershell
   git clone https://github.com/Quietude04/dsh-plan-board.git
   ```

2. 在 DSH 的插件管理中选择「从本地目录安装」并指向刚克隆的 `dsh-plan-board` 目录，安装后启用；或使用当前 DSH 版本提供的本地插件安装命令。源码改动后需要重新安装到 profile 才会生效。
3. 启用后 DSH 左侧会出现「规划台」。
4. 打开一次桌面挂件：桌面出现「DSH 规划台」快捷方式，并加入当前用户的 Windows 登录启动项。

### 开始你的主规划对话

新开一个专门聊规划的对话，对它说：

> 把这里设为我的主规划对话，以后都在这里整理我的规划。

然后像平时一样说最近想做什么、已经完成了什么、下一步准备做什么。例如：

- 「我最近想做一个个人网站，先整理页面清单，再重写首页，月底前上线。这个有点复杂，你先帮我梳理一下。」
- 「页面清单已经列完了。」
- 「接下来先改首页文案。」
- 「只记录，不用给我建议：这件事先暂停，下个月再说。」

打开桌面的「DSH 规划台」或 DSH 里的「规划台」即可查看。只有主规划对话里的**助手工具**受写入约束；你在挂件或 DSH 页面上的直接编辑属于用户本人操作，始终可以保存。其他对话默认只读，除非你在那个对话里明确要求改绑。

## 工作方式

### 主规划对话如何整理

- 助手通过 `plan_get` 读取最新目标、步骤和绑定状态；写入前先读最新 `version`，避免重复或覆盖。
- 复杂、含糊或正在纠结的规划，不会被机械地塞进一条目标：助手会先查当前可用的跨对话记忆 / 历史记录，再给出有依据的建议，或者先问你 1–3 个关键问题。
- 你说「只记录」「先记下来就行」「不用规划 / 不用建议」时，助手只记录你已经说出的内容，不追问、不扩写、不附建议。
- AI 的建议和你确认的决定分成不同 `kind` 保存，不把推测写成事实。
- 只有你表达目标、完成、改变或明确要求整理时才写入，不会擅自改绑其他对话。

### 启动同步

DSH 启动后，插件做一次本地检查，然后把下面这条请求排进主规划对话：

> 先 `plan_get`；检查进行中目标是否有下一步、当前重点是否失效、最近对话里有没有明确说过但尚未记录的完成或新计划；有依据才补录，不确定就问一句，没有变化就回复「已检查，无需修改」。

- 每次 DSH 进程只自动发一次，避免重复打扰。
- 启动检查会同时清理超过保留期的普通已完成条目；收藏的成就不会被清理，清理结果会在同步回复中用一句话说明。
- 没有绑定主规划对话、主对话尚未就绪或 DSH 重启时会显示原因；数据仍可正常读取和编辑。
- 同步请求只发给已绑定的主对话，不是后台扫描全部历史。
- DSH 进程每 5 秒更新 `bridge.json` 的心跳；挂件据此显示「DSH 已连接」或「独立运行」。DSH 关掉后挂件仍然运行，重新打开后会自动恢复连接。

## 独立桌面应用

- **数据目录**：`%APPDATA%\DSH PlanBoard\data\`
  - `plan.json`、`settings.json`、`widget-state.json`、`bridge.json`、`widget.log`、`launch-widget.log`
- **应用目录**：`%LOCALAPPDATA%\DSH PlanBoard\app\`
  - `PlanBoard.exe`、它自己的 `resources\app`、`user-data` 和日志
- **桌面快捷方式**：`桌面\DSH 规划台.lnk`
- **Windows 登录启动**：当前用户启动文件夹里的 `DSH-PlanBoard.vbs`

启动链是 `wscript.exe → WMI Win32_Process.Create → PlanBoard.exe`。`wscript.exe` 是 GUI 程序，WMI 直接启动隐藏的独立 Electron 进程，所以不会弹出 PowerShell / 控制台窗口；挂件不在 DSH 的 Windows Job 里，关闭 DSH 不会结束它。挂件只允许一个实例。

首次启动时插件复制一份应用私有的 Electron 运行时（按内容哈希增量更新）到应用目录，并生成 `PlanBoard.exe`。旧版数据在第一次加载 0.3+ 时复制一次到新数据目录：只复制，不覆盖已有新文件，旧目录保留作备份；从旧版迁移时会打开 Windows 登录自启。

> 在 DSH 的集成终端里手工启动 `PlanBoard.exe` 时，如果环境变量里有 `ELECTRON_RUN_AS_NODE=1`（工具 shell 可能自带），Electron 会按 Node 运行并立即退出。桌面快捷方式、登录启动和插件自己的启动链不受影响。

## 助手工具

| 工具 | 用途 |
| --- | --- |
| `plan_get` | 读取目标、步骤、建议/备注、当前重点与绑定状态；写入前先读 |
| `plan_bind_here` | 把当前对话设为主规划对话（仅在用户明确要求时） |
| `plan_goal_add` | 新建短期/长期目标，可带初始步骤 |
| `plan_goal_update` | 修改标题、原因、期限、分类或状态，或收藏 / 取消收藏成就 |
| `plan_step_add` | 增加一步 |
| `plan_step_update` | 修改步骤标题/备注/顺序，或标记完成/未完成 |
| `plan_step_remove` | 删除被取消或误加的步骤 |
| `plan_focus_set` | 指定或清除「现在该做」 |
| `plan_note_add` | 给目标卡添加建议 / 备注 / 已确认决定 |
| `plan_note_update` | 修改一条建议或备注 |
| `plan_note_remove` | 删除一条建议或备注 |
| `plan_undo` | 撤销最近一次规划修改 |
| `plan_retention_set` | 设置普通已完成条目的保留天数：`0` 表示永不清理，或 `7–3650` 天（默认 90 天） |

建议 / 备注在数据里表示为 `goal.notes: [{ id, kind: 'advice' | 'note' | 'decision', text, createdAt, updatedAt }]`；每个目标最多 30 条、每条最多 2000 字。旧的规划文件没有 `notes` 字段也能直接加载。

- `goal.completedAt` 记录完成时间；`goal.favorite` / `goal.favoritedAt` 记录成就收藏。只有已完成目标可以收藏，恢复为进行中 / 暂停 / 放弃时自动取消收藏。
- `settings.completedRetentionDays` 保存保留天数（默认 90，0 为永不清理）。清理在 DSH 启动、挂件启动、挂件每 6 小时检查以及修改保留期限时执行；结果写入 `cleanup` 字段并记入历史。
- `goal.completionPromptDismissedFor` 保存用户选择「还没」时的步骤集合签名；新增步骤或目标状态变化后签名失效，下次勾完全部步骤会再次询问。用户也可以随时点「标记完成」。

## 数据与接口

- DSH 页面路由前缀：`/api/plugins/dsh-plan-board`
  - `GET /state`：规划、挂件状态和启动连接信息。
  - `POST /action`：页面里的新增 / 编辑 / 完成 / 撤销 / 建议备注操作。
  - `POST /widget`：`open`、`close`、`setAutoWithDSH`、`setAutostart`。
- 挂件通过 Electron `preload` 暴露的 `window.planBoard` 在自己的子进程里读写同一份数据，不开放网络端口。
- 每次写入都有目标 `version` 校验、文件锁、原子替换、撤销栈（最多 20 步）和历史记录（最多 80 条）；旧版本请求会收到冲突提示，不会静默覆盖别处的新修改。
- `bridge.json` 保存 DSH 进程 PID、会话 ID、心跳、启动检查时间、检查结果和通知结果；挂件超过 45 秒收不到心跳就显示独立运行。

## 项目结构

```text
dsh-plan-board/
├─ src/
│  ├─ index.js            # DSH 插件入口：工具、路由、系统提示、启动同步
│  ├─ store.js            # 规划存储、版本校验、锁、撤销与历史
│  ├─ view.js             # 下一步推荐、进度与视图投影
│  ├─ paths.js            # 数据目录、旧数据迁移、自启与快捷方式路径
│  └─ widget-manager.js   # 独立 Electron 运行时、启动、关闭、快捷方式
├─ widget/                # Electron 挂件：主进程、preload、界面与样式
├─ assets/                # WMI 启动器和快捷方式脚本
├─ client.js              # DSH 左侧「规划台」页面
├─ tests/                 # 25 项 Node 单元测试
├─ tools/                 # 真实挂件 smoke test 与 UI 交互检查
├─ docs/                  # 截图
├─ CHANGELOG.md
├─ AI-ATTRIBUTION.md      # 模型归属与引用说明
└─ README.md / README.en.md
```

## 开发与验证

需要 Node.js 22+。

```powershell
node --test tests\store.test.js tests\bridge.test.js tests\paths.test.js tests\client.test.js
npm run check
node tools\smoke-widget.mjs
Get-Process -Name PlanBoard -ErrorAction SilentlyContinue | Stop-Process -Force
node tools\ui-check.mjs
```

- **单元测试 25 项**：存储、撤销 / 冲突、主对话约束、建议与备注、完成询问、自动清理与成就、启动通知与心跳、旧数据迁移、桌面快捷方式与客户端入口。
- **`tools/smoke-widget.mjs`**：使用 `.smoke-data` 隔离数据、运行时和快捷方式，启动一次真实独立挂件并通过 Electron 抓图。
- **`tools/ui-check.mjs`**：通过 DevTools 协议驱动真实挂件，验证新建 / 编辑目标（包括下拉框和日期控件）、步骤完成询问与「还没」去重、手动完成、3 条折叠与全部完成历史、收藏成就、保留期设置、全部区块折叠、建议与备注、外观、撤销、连接状态和旧数据迁移。
- 修改源码后要把新的插件包重新安装进 DSH profile，否则 DSH 仍运行上一次安装的快照。

## 版本管理

仓库使用语义化版本和 `vX.Y.Z` 标签；每个版本的变化记录在 [CHANGELOG.md](CHANGELOG.md)。当前版本为 `0.4.0`，对应标签 `v0.4.0`。`main` 分支保持可运行，发布前需通过单元测试与 `npm run check`；GitHub Actions 会在 Windows runner 上重复执行这些检查。

发现问题时欢迎提交 Issue；贡献代码前请先开 Issue 讨论范围，并在 PR 中说明测试结果。

## 当前边界

- 独立桌面挂件仅支持 Windows；DSH 侧栏页面本身跨平台。
- 自动整理和建议仍需要主规划对话里的助手参与；挂件离线时可以编辑和查看，但不会自己生成建议。
- 启动同步只发一次轻量请求，不做全量自动扫描，也不会替用户凭空补全对话里没说过的事实。
- 自动清理只删除超过保留期的普通已完成目标；收藏的成就不会被清理，清理前有备份且可撤销。到期清理发生在 DSH / 挂件启动、挂件定时检查或修改保留期时，不是精确到秒的后台任务。
- 已经打开的挂件不会因为关闭 DSH 而退出；要完全退出，点挂件右上角 ×。
- 彻底卸载：退出挂件，在 DSH 中移除插件，再按需删除 `%APPDATA%\DSH PlanBoard`、`%LOCALAPPDATA%\DSH PlanBoard`、桌面 `DSH 规划台.lnk` 和启动文件夹里的 `DSH-PlanBoard.vbs`。

## 许可证

[MIT](LICENSE) © 2026 Quietude04。模型归属与引用注意见 [AI-ATTRIBUTION.md](AI-ATTRIBUTION.md)。
