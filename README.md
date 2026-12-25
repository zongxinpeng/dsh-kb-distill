# dsh-kb-distill · 知识沉淀

DeepSeek Harness 插件：把 AI 对话整理成**单一知识文档**并直接写入个人知识库——不是压缩摘要，而是保留分类对比、原因机制、具体数值、条件分支与安全警告的完整 Markdown；保存即入库、自动切分检索卡片并按需同步向量库。还可以批量整理 WorkBuddy / DSH / DeepSeek 导出会话，从上次整理的位置继续增量整理。

> v0.2 起不再拆分「详细版 / 净化版」：每篇文档就是一份完整、可直接阅读与检索的知识稿；整理原则与校验脚本随包提供，见 `skills/chat-to-kb/` 与 `skills/chat-to-kb/references/example-note.md`。

适合谁：经常用 AI 查技术操作、健康医疗、理财等各类知识，想把有价值的回答沉淀成可检索个人知识库，而不是留在聊天记录里翻不到的人。

## 功能特性

- **划词即沉淀**：在 AI 回复中选中一段回答，浮条上点「沉淀为知识」，自动填入侧栏面板。
- **单一知识文档**：按 `# 标题 → > 一句话核心结论 → ## 一、… → ### 1. …` 结构整理，允许比原回答长，绝不为了短丢信息；流式输出、可停止、可重新整理。
- **保存即入库**：点「保存入库」直接写入知识库 `kb/<分类>/<slug>.md`（自动补 frontmatter、分配 `doc_id`、切分卡片、更新 `docs_manifest.json` / `catalog.jsonl` / `kb/INDEX.md`、同步向量），返回 doc_id、卡片数与向量化状态。
- **自由选择归档位置**：分类下拉来自当前知识库 `/kb/tree`；可一键新建分类目录；可把结果追加到已有文档（`## 追加 YYYY-MM-DD` 小节并重切卡片）；分类不确定时「按内容推荐分类」调用本地向量 `suggest`。
- **放入向量库开关**：设置页默认开关 + 面板/批量单次开关；`vectorize: false` 的文档会删除卡片与向量。默认 Chroma 后端，也可在知识库 `config/vector.json` 配置 Qdrant 等其他后端。
- **批量整理历史会话**：来源页签 WorkBuddy / DSH / DeepSeek 导出 zip / 本地文件；自动识别会话工作目录（cwd）并按 cwd 给出分类建议；默认按检查点从上次整理位置继续，可勾选「忽略检查点」重扫；多选条目后流式显示每条进度与结果（成功/失败原因可逐条查看，可随时停止）。
- **长会话自动分段**：超过模型单次容量时按轮次切段整理，后续段落以 `--append` 追加到同一文档，最终仍是一篇完整文档。
- **自动归档**：批量整理时用 `suggest` 的 top1 分类（相似度 ≥ 0.35），否则落入 `00-待分类`，也可在界面固定指定分类。
- **知识库同步面板**：显示文档/卡片/后端健康/检查点状态，支持「检查差异（dry-run）」与「立即同步」；手工放进 `kb/` 的 Markdown、直接改动的文档都会自动补 frontmatter、登记 manifest、重切卡片并差量同步向量；删除文档会清理卡片、manifest 与向量。
- **独立模型**：整理用哪个模型可以单独选，不必和主会话一致；默认自动挑 DeepSeek 对话模型。
- **本地优先**：只注册本机回环路由（Host 校验 + 同源校验）；配置、生成内容、知识库全部留在本机，不向第三方上报。

## 环境要求

- DeepSeek Harness：`>= 0.3.0-rc.1 < 0.4.0`（已在 `0.3.0-rc` 系列 Web 运行时中验证）
- Node.js `>= 22`
- 本机 Python（含 `chromadb` 等知识库依赖）与知识库根目录（含 `scripts/kb_ops.py`、`kb/`、`config/vector.json`，路径可自行指定，默认自动探测 `~/KnowledgeHub`、`~/kb`）
- 已在「Web 界面」（桌面端与 `dsh web` 共用同一套前端）中生效

## 安装

### 方式一：在 DSH 界面中安装（推荐）

1. 打开 DeepSeek Harness，进入左侧 **插件** 页；
2. 点击右上角 **添加插件 → 安装第三方插件**；
3. 在「包名或地址」中填入以下任意一种：
   - 本地目录的绝对路径（例如 `~/dsh-kb-distill`）
   - npm 包名（发布后）：`dsh-kb-distill`
   - Git 仓库地址（发布后）：`https://github.com/zongxinpeng/dsh-kb-distill`
4. 点击 **安装**，安装完成后 **完全退出 DeepSeek Harness（含系统托盘/后台进程）并重新打开**；
5. 在任意对话的右侧边栏打开 **知识沉淀** 标签。

> **必须重启应用**：插件的宿主部分只在应用启动时加载，安装或更新后仅刷新页面不会生效，侧栏/设置页会提示「无法连接插件服务（HTTP 404）」或「读取配置失败」。请从托盘菜单退出应用（或在任务管理器确认没有残留的 `DeepSeek Harness` 进程）后再启动。
>
> 桌面端的 `desktop` profile 由 Electron 应用独占管理，不能通过 `dsh plugin --profile desktop ...` 命令行安装，请在应用内的插件页操作。

### 方式二：命令行安装到 Web profile

```bash
dsh plugin --profile web add "file:<本地插件目录>"
# 或（发布后）
dsh plugin --profile web add https://github.com/zongxinpeng/dsh-kb-distill
dsh plugin --profile web add dsh-kb-distill
```

## 首次配置

打开插件设置卡片，顶部「知识保存位置」会直接显示当前生效的知识库目录、文档目录、卡片目录与向量库目录；其余设置按需填写（全部可留空自动探测）：

| 设置项 | 说明 | 默认 |
| --- | --- | --- |
| 整理模型 | 可选范围与主会话一致，允许与主会话不同 | 自动（优先 DeepSeek 对话模型） |
| 最大输出长度 `maxTokens` | 单次整理 token 上限（512–8192） | `3000` |
| 知识库根目录 `kbRoot` | 含 `kb/` 与 `scripts/kb_ops.py` 的目录；支持 `~` | 自动探测 `KB_HUB`、`~/KnowledgeHub`、`~/kb`，Windows 下还会探测各盘根目录的 `X:\KnowledgeHub` |
| 放入向量数据库 `vectorize` | 保存/追加后是否推卡片到向量后端 | `true`（Chroma） |
| Python 路径 `pythonPath` | 运行 `kb_ops.py` 的解释器；可填绝对路径或命令名 | 自动探测常见 conda 路径与 Windows 各盘 `Anaconda3`/`Miniconda3` 环境（优先含 `chromadb` 的环境），或环境变量 `KB_PYTHON` |
| WorkBuddy 数据目录 | 含 `workbuddy.db` 与 `projects/` | 自动探测 `~/.workbuddy`（或环境变量 `WORKBUDDY_DATA`） |
| DSH 数据目录 | 含 `sessions/`（`~/.dsh` 或实际目录） | 自动探测 `~/.dsh`（或环境变量 `DSH_HOME`） |
| 纯保存目录 `outputDir` | 仅作旧模式 / 关闭入库时的 Markdown 落盘目录 | `~/dsh-kb-notes` |

设置保存在 `~/.dsh-kb-distill/config.json`（可用环境变量 `DSH_KB_DISTILL_HOME` 指向其他目录），采用「临时文件 + 重命名」原子写入；不保存任何 API Key。

## 使用

### 单条沉淀（保存即入库）

1. 在 AI 回复里划选一段回答，点浮条 **沉淀为知识**；或打开右侧 **知识沉淀** 标签手动粘贴问题与回答。
2. 展开 **保存位置、分类与元数据**：
   - 选择知识库分类（或「自动（按内容推荐分类）」「＋ 新建分类…」）；
   - 如需追加到已有文档，选择「目标文档」；留「新建文档」则新建；
   - 可填标题（默认取整理结果 H1）、来源、会话日期、会话 ID、工作目录、标签；
   - 点「按内容推荐分类」可查看本地向量给出的候选分类与相似度。
3. 点 **整理成知识条目** 流式生成；可停止、复制、重新整理。
4. 点 **保存入库**（或「追加到文档」），面板显示：分类、doc_id、卡片张数、是否已写入向量库、文件路径。设置项 `vectorize` 关闭时该篇 frontmatter 写入 `vectorize: false`，不入向量库。

### 批量整理历史会话

1. 在侧栏「批量整理为知识库」选择来源页签：WorkBuddy / DSH / DeepSeek 导出 / 本地文件。
   - 来源根目录可留空按设置自动探测；DeepSeek 导出留空会自动在 `Downloads` 找最新的 `deepseek_data-*.zip`；本地文件需填文件或文件夹路径（`.md` / `.txt`）。
2. 点 **扫描待整理**：列表显示每条会话的标题、工作目录 cwd、日期、新增轮数/字数、已有归属文档与建议分类。
3. 勾选要整理的条目（≤20 条默认全选，更多时请手动勾选或点「全选」）；可选「忽略检查点」（从头整理）；选择固定归档分类或「自动推荐分类」。
4. 点 **开始整理所选**：流式显示进度（读取 → 模型整理 → 写入知识库）与逐条结果；可点 **停止**（已完成的条目已入库）。
   - 每条会话只整理自上次检查点之后的新增轮次；WorkBuddy / DSH 会识别会话 cwd 并写入文档与 `docs_sessions.json`，下次继续归入同一文档。
   - 长会话会按约 42000 字分段整理，第一段新建文档，后续段用 `--doc-id + --append` 追加到同一文档。

### 同步手工文档与召回状态

设置卡片下方的 **知识库同步与向量状态** 显示文档/卡片数、后端健康、导入检查点数；「检查差异」等价于 `kb_ops.py sync --dry-run`，「立即同步」等价于 `kb_ops.py sync`。

- 手工把 `.md` 放进 `kb/<分类>/` 或直接编辑文档后，点「立即同步」即可：缺 frontmatter 会自动备份并补齐，随后重切卡片、重建目录、按 hash 增量同步非 Chroma 向量后端（Chroma 由卡片文件驱动重建）。
- 在 `kb/` 中删除文档后同步：卡片归档、manifest 移除、对应向量删除。
- 向量配置在知识库 `config/vector.json`：默认 `chroma`（本地模式，`vector_db/chroma`，集合 `kb_main_v1`，卡片文件驱动）；可添加 `qdrant` 等后端并加入 `targets`，由 `ingest/sync` 按卡片 hash 差量 upsert/delete。

## 提示词原则（内置）

插件 `lib/prompts.js` 与 WorkBuddy 技能 `chat-to-kb`（已随包放在 `skills/chat-to-kb/`）共用同一套单一文档口径：

1. **先列知识点再写**：输出前在内部列全原文知识点，逐项核对，不得用“等/略”跳过。
2. **保留实质信息**：分类对比、原因机制、具体数字/数值/阈值/参数、适用与不适用、禁忌、调整/停止/求助条件、后续建议。
3. **只删无信息内容**：寒暄、夸奖、重复、纯情绪安慰。
4. **人称中性化**：把“你/我”改成中性表述，但可执行原话（如“执行命令时加上 `--dry-run`”）保留。
5. **禁止脑补**：不改数字，不补原文没有的结论，不把“可能/建议”升级成“一定/必须”；缺失处写“原文未说明/待确认”。
6. **保留被否定的旧方案**：标注“已不再采用（原因：…）”。
7. **安全边界**：健康 / 医疗类保留“不替代医生面诊/处方”及原文中的剂量调整、停药、观察指标；金融 / 税务 / 法律类保留“以官方与当期政策为准、待核实”。
8. **输出结构**：只输出 Markdown 正文，第一行 `# 标题`，随后 `> 一句话核心结论`、带序号的 `##` 大节、逐项 `### 1. …` 与对比表格；不输出 frontmatter。

## 本地 HTTP 路由

宿主端只监听本机回环地址，并校验 `Host` 为 `localhost` / `127.x.x.x` / `[::1]`；带 `Origin` 时必须同源，否则返回 `403`。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` / `PUT` | `/dsh-kb-distill/config` | 读取 / 修改设置（含生效路径与内核就绪状态） |
| `GET` | `/dsh-kb-distill/models` | 模型目录与当前生效模型 |
| `POST` | `/dsh-kb-distill/distill` | SSE 流式整理（`question`、`answer`、`meta`） |
| `POST` | `/dsh-kb-distill/save` | 保存入库（`title`、`markdown`、`category`、`docId`、`append`、`vectorize`、`meta`；`ingest:false` 走旧的纯保存） |
| `GET` | `/dsh-kb-distill/kb/tree` | 知识库分类与文档列表（来自 `docs_manifest.json` 与 `kb/` 目录） |
| `POST` | `/dsh-kb-distill/kb/category` | 新建分类目录（`kb_ops.py mkcat`） |
| `POST` | `/dsh-kb-distill/suggest` | 按文本推荐分类/文档（`kb_ops.py suggest`） |
| `POST` | `/dsh-kb-distill/sync/run` | 执行同步（`dryRun`、`doc` 可选） |
| `GET` | `/dsh-kb-distill/sync/report` | 同步/向量/检查点状态报告 |
| `POST` | `/dsh-kb-distill/sources/scan` | 扫描来源待整理项（`source`、`root`、`cwd`、`since`、`reset`、`all`、`limit`） |
| `POST` | `/dsh-kb-distill/sources/fetch` | 取某条来源的新增内容（`key` / `path`、`root`、`all`） |
| `POST` | `/dsh-kb-distill/batch/run` | SSE 批量整理（`items`、`category`、`vectorize`、`provider`、`model`、`autoThreshold`） |

请求体限制：`distill` 512 KB（回答最长 60,000 字），`save` / `batch` 4 MB；单次整理超时 240 秒，单条批量入库超时 300 秒。所有子命令通过 `execFile` 调用配置的解释器运行 `<kbRoot>/scripts/kb_ops.py`，并把 `KB_HUB`、`WORKBUDDY_DATA`、`DSH_HOME` 以环境变量传给子进程。

### 知识库内核 `kb_ops.py`（插件依赖）

`<kbRoot>/scripts/kb_ops.py` 是纯数据内核（不调用 LLM、不保存 Key），全部子命令输出 JSON：

```bash
kb_ops.py ingest --file <md> [--category NN-名称] [--doc-id <id>] [--append] [--title ...] [--source ...] [--session-id ...] [--cwd ...] [--tags ...] [--vector on|off] [--session-json <json>] [--turns-done N] [--tail-hash H] [--file-sha S] [--source-path P]
kb_ops.py scan --source workbuddy|dsh|deepseek_zip|files [--root ...] [--cwd ...] [--since YYYY-MM-DD] [--reset] [--all] [--limit N]
kb_ops.py fetch --source <...> (--key <scan key> | --path <file>) [--root ...] [--all]
kb_ops.py suggest --text <...> [--top N]
kb_ops.py mkcat --name <分类名>
kb_ops.py sync [--dry-run] [--doc <doc_id>]
kb_ops.py report
```

状态文件：`runs/kb_sync/state.json`（文档 sha、卡片 hash、向量同步 hash）、`runs/import/state.json`（会话 `turns_done/tail_hash/doc_id/cwd`、文件 `sha`）。

## 隐私与数据

- 回答内容只发送给你在 DSH 中配置的模型提供方（沿用宿主 `ctx.llm` 的接口与凭据）；插件本身不向任何第三方上报数据。
- **保存优先**：整理好的知识一定会落盘。写入知识库（`kb_ops ingest`）因任何原因失败时（Python 缺失、内核报错、向量配置异常等），插件会自动把这份 Markdown 另存为带 frontmatter 的纯文本笔记到「保存目录」（默认 `~/dsh-kb-notes/<分类>/`，可在设置里改），并在界面标明实际保存路径与失败原因；向量后端同步失败只会产生提示，不会影响文档与卡片保存。
- 本地数据位置：
  - 配置：`~/.dsh-kb-distill/config.json`
  - 入库文档：`<kbRoot>/kb/<分类>/<slug>.md`
  - 卡片与索引：`<kbRoot>/cards/`、`docs_manifest.json`、`catalog.jsonl`、`kb/INDEX.md`
  - 向量库目录：`<kbRoot>/vector_db/chroma`（默认 Chroma 本地模式；路径与集合可在 `<kbRoot>/config/vector.json` 修改，也支持 qdrant 或远程 HTTP Chroma）
  - 向量配置：`<kbRoot>/config/vector.json`
  - 旧模式笔记：`~/dsh-kb-notes/<分类>/<标题>.md`
- 插件不存储 API Key，不读取 `~/.dsh/.credentials.yaml`。
- 界面中形如 `~\dsh-kb-notes`、`~\.workbuddy` 的路径，是插件在**当前这台电脑上**按系统用户目录（Windows 为 `C:\Users\<用户名>`）运行时解析后缩略展示的；换一台电脑会显示那台电脑自己的用户目录。仓库和插件代码里不包含任何个人用户名、本机路径或私人知识内容，设置页面里的路径也只在你本机可见。

## 开发与测试

```bash
cd <插件仓库目录>
node --test tests/*.test.mjs     # 或 npm test（18 项单测，使用临时假知识库 + Python stub）
npm pack --dry-run               # 查看发布包内容
```

目录结构：

```
dsh-kb-distill/
├── lib/index.js        宿主半部：配置、模型路由、distill/save、kb 路由、批量 SSE、同步
├── lib/prompts.js      单一知识文档提示词与输入归一化（纯函数）
├── lib/client.js       浏览器半部：侧栏面板、批量整理、划词动作、设置卡片、同步面板
├── skills/chat-to-kb/  随包分发的 WorkBuddy 技能（单一文档口径）
├── cordis.patch.yml    bundle 挂载声明
├── docs/DESIGN-v0.2.md 架构与设计说明
├── docs/PUBLISHING.md  GitHub 与插件市场上架步骤
├── tests/              node:test 单测
└── README.md
```

## 与 WorkBuddy 技能 `chat-to-kb` 的关系

- 两者共用同一套单一文档提示词与校验原则；技能包已随插件收进 `skills/chat-to-kb/`，可复制到 WorkBuddy 的技能目录使用。
- WorkBuddy 里做手工整理、批量会话、校验（`scripts/check_note.py`）与知识库维护：用技能 `chat-to-kb`。
- DeepSeek Harness 里划词整理、保存入库、批量导入与同步：用本插件 `dsh-kb-distill`。

## 常见问题

**安装/更新后界面提示 404 或「无法连接插件服务」「读取配置失败」？**
插件宿主只在 DeepSeek Harness 启动时加载。请 **完全退出应用（包含系统托盘中的后台进程）再重新打开**，仅刷新页面无效；`dsh web` 用户需重启 `dsh web` 进程。重启后设置页顶部也会显示同样的重启提示，便于日后升级时对照。

**选中文字后没看到「沉淀为知识」？**
确认插件已启用并刷新页面；选区需在 AI 的回复正文中。也可以直接打开右侧「知识沉淀」标签手动粘贴。

**保存时报「未配置知识库根目录」或「内核不存在」？**
打开插件设置确认「知识库根目录」下存在 `scripts/kb_ops.py` 与 `kb/`，并填好可用的 Python 路径（含 `chromadb` 等依赖）。

**批量扫描不到会话？**
确认设置里的 WorkBuddy / DSH 数据目录正确（WorkBuddy 目录含 `workbuddy.db` 与 `projects/`；DSH 目录含 `sessions/`），或在本地面板手填路径；已被整理过的会话默认按检查点跳过，可勾选「忽略检查点」重扫。

**回答很长、生成被截断？**
在设置里调大「最大输出长度」（最高 8192），或换更快的模型；批量整理长会话会自动分段后追加到同一文档。

**向量同步失败？**
在同步面板查看后端健康与错误；确认 `config/vector.json` 配置正确且后端可达。Chroma 由知识库检索服务的 `CardStore` 按卡片文件重建，其他后端失败会在 `runs/kb_sync/state.json` 保留旧 hash，下次 `sync` 重试。

## License

MIT
