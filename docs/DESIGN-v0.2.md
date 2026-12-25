# dsh-kb-distill v0.2 设计：自动入库、增量会话导入与向量同步

> 目标：整理完不只是一份 Markdown，而是**进了知识库、能被检索到**；WorkBuddy / DeepSeek Harness 的会话和本地资料能按工作目录与检查点**批量/增量**整理；**手工放进 `kb/` 的文档也会自动向量化，文档变化时向量库自动跟着变**。

## 0. 现状与差距

| 能力 | 现在（v0.1） | 要的（v0.2） |
|---|---|---|
| 整理结果去向 | 只写 Markdown 到 `保存目录/分类/标题.md` | 保存即入库：文档 → 卡片 → 向量 → catalog/INDEX |
| 分类选择 | 设置里填「保存目录」字符串 | 选/建知识库分类、选/建文档，可自动推荐；允许新建分类目录 |
| 模型 | 可配置 provider/model | 保留，默认「跟随当前会话模型」，批量任务可覆盖 |
| 素材来源 | 单条问答（划词/粘贴） | + 选目录/多选文件；+ WorkBuddy 会话；+ DSH 会话；+ DeepSeek 网页导出 zip |
| 会话识别 | 无 | 自动识别**工作目录 cwd**，按 cwd 展示/筛选，防跨项目串档 |
| 增量 | 每次手动 | 检查点记录整理进度；下次只整理新增对话，追加到同一文档 |
| 向量化范围 | 只有预先做好的卡片 | 任何进 `kb/` 的文档自动切卡片入向量；可按文档/全局关闭 |
| 文档变化 | 需手动重建 | 检测到增/改/删 → 自动差量更新向量库 |
| 向量后端 | 固定 Chroma | 默认 Chroma，可配置自定义后端，支持同时写多个目标 |

## 1. 总体架构：一个 Python 内核 + 两个外壳

```
┌─ 外壳（负责 UI、调模型） ─────────────────────────────────────────┐
│  WorkBuddy 技能 chat-to-kb          DSH 插件 dsh-kb-distill        │
│  （agent 驱动，Bash 调内核）         （侧栏 UI + 宿主路由 + ctx.llm） │
└───────────────────────────┬───────────────────────────────────────┘
                            │ 统一 JSON 输出 / 子命令
┌───────────────────────────▼───────────────────────────────────────┐
│ 内核 <kbRoot>/scripts/kb_ops.py（纯数据，不调 LLM、不存 key）│
│  scan     扫描来源 → 待整理清单（含 cwd、增量片段）                 │
│  suggest  本地向量近邻 → 推荐分类 / 目标文档                        │
│  ingest   文档 → 卡片 → catalog / INDEX / manifest / 来源表         │
│  sync     kb/ 差异扫描 → 卡片差量 → 向量后端差量（新增）            │
│  state    检查点、同步状态读写                                      │
└───────────────────────────┬───────────────────────────────────────┘
                            ▼
   kb/<中文分类>/*.md  →  cards/<中文分类>/*.cards.jsonl  →  向量后端
   （唯一真源）            （派生缓存，可重建）               Chroma 默认 / 自定义
```

**边界原则**：LLM 调用只在外壳里发生（DSH 插件走 `ctx.llm`，WorkBuddy 走 agent 自身），所以「模型可续、跟随当前会话」天然成立；Python 内核只做文件/向量/元数据，两个外壳行为一致。

## 2. 流程设计

### 2.1 单条沉淀 → 保存即入库
1. 划词/粘贴 → 整理（单一文档提示词，流式）。
2. 保存区新增：**目标分类/文档**（默认 `suggest` 给 Top3，可改、可新建分类）、**放入向量数据库**开关（默认继承全局，通常开）。
3. 点保存：写 md → `kb_ops.py ingest`：登记 `docs_manifest.json`（新文档自动建条目）、写 `docs_sessions.json`、切卡片、更新 `catalog.jsonl` 与 `kb/INDEX.md`；开关打开时再触发 `sync --doc <id>` 推向量。
4. 结果提示：写入路径、生成卡片数、已同步到哪些向量后端、是否已可被检索服务查到。

### 2.2 选目录 / 多选文档整理为知识库
- 「批量整理 · 文件」来源：选文件夹（递归）或多选文件，支持 `.md/.txt`（`.docx` 二期）。
- 默认一文件一文档；长文件按 H2 拆组；扫描后先出清单（路径、字数、建议分类），勾选后逐条整理、入库。
- **批量默认归档**：自动落到推荐分类并新建文档；低于阈值落 `00-待分类`（可配兜底分类）；每条都可在清单里改分类。
- 新分类：允许在知识库根目录下新建 `NN-中文名` 目录（编号自动顺延，名称只允许中文/字母/数字/`-_`），manifest 同步登记。

### 2.3 自动整理 WorkBuddy / DSH 会话（cwd 识别 + 增量）
**数据源自动发现**（按优先级探测，存在即用，可手动覆盖）：

| 来源 | 根目录候选 | 会话结构 | 工作目录来源 |
|---|---|---|---|
| WorkBuddy | `%WORKBUDDY_DATA%` → `~/.workbuddy` | `workbuddy.db` 的 `sessions` 表（cwd/title/status/updated_at）+ `projects/<编码cwd>/<sid>.jsonl` | **DB `sessions.cwd` 为准**；退回目录名解码、jsonl 首条 `cwd` |
| DSH | `$DSH_HOME` → `~/.dsh`，`realpath` 去重 | `sessions/<编码cwd>/session-*/session.v4.jsonl.zstd` | `session` 事件 `cwd` 为准；退回目录名解码；`storages/workspace.json` 补 workspace 标题 |
| DeepSeek 网页 zip | 手动选导出 zip（历史少量） | `chat_sessions/*.json` | 无 cwd，仅日期，单独标注 |

- 会话列表显示 cwd 并可筛选，防止把别的工作目录的会话整理进当前项目文档。
- 工作目录→默认分类映射可配置（如 `~/projects/demo → 07-AI工具与Agent`），仅作默认值。
- 跳过 `deleted`、空会话、以及「只有提问、AI 尚未回答完」的尾片段。

**增量检查点** `runs/import/state.json`：
```json
{"workbuddy:default": {"last_scan_at": 1798123490748,
  "sessions": {"6d480580...": {"cwd": "~/projects/demo", "turns_done": 138,
    "tail_hash": "ab12…", "doc_id": "kb-ai-…", "distilled_at": 1798123500000}}}}
```
- 新 = 不在 state / `updated_at > last_scan_at` / turn 数 > `turns_done`。
- 只取 `turns[turns_done:]`，带最近一轮上下文，整理成「追加 yyyy-mm-dd」小节**追加进同一文档**，再重切该文档卡片并同步向量；`tail_hash` 去重，重复运行幂等。
- DeepSeek zip 用 `session_id` 判断新旧，纳入同一检查点；界面可改起始日期或重置检查点。

### 2.4 自动推荐分类 / 新文档
- `suggest` 用本地 bge-small 向量算相似度，返回 Top3 分类 + 候选文档 + 最近似标题。
- 无合适文档时由所选 LLM 生成标题、摘要、tags 和新 `doc_id`（`kb-<topic code>-<短哈希>`）；分类按 2.2 规则自动落。

## 3. 向量同步与多后端（新增）

### 3.1 单一真源，其余全部派生
```
kb/**/*.md   ──切分──▶  cards/**/*.cards.jsonl  ──embedding──▶  向量后端
（唯一真源）              （派生缓存，可按文档重建）               Chroma / 自定义
```
- **任何方式进入 `kb/` 的 md 对等对待**：手工拖入、插件保存、技能写入，都会在下次同步被登记、切卡片、入向量——不依赖是否经过插件。
- 同一 `doc_id` 若存在多个版本（如旧版拆分遗留的详细版 / 净化版）时：**向量只用净化版**；只有详细版或只有单篇时用该篇。详细版只作人读与追溯来源。
- 卡片生成两种模式：`auto`（按标题结构切分，默认，手工文档走这条）与 `curated`（人工 / LLM 精选卡片，保留作种子）。每文档一份 `cards/<分类>/<doc_id>.meta.json`：`generator`、`source_sha`、`built_at`、`stale`。
- 手动放入的文档若没写 frontmatter：自动补 `id`（按文件名/标题生成稳定哈希）、`title`、`category`（所在目录名）、`kind: note`，不破坏原文。

### 3.2 文档变化 → 向量差量（自动调整）

| 文档侧变化 | 处理 | 向量侧动作 |
|---|---|---|
| 新增 md（手工放入/保存/导入） | 登记 manifest → 切卡片 | 新增卡片 upsert |
| 修改「向量源文档」（净化版或唯一形态） | `auto`：重切该文档，按 `card_id` + 文本哈希 diff；`curated`：默认也重切（原卡片先备份到 `archive/cards/`），可配置为「仅标记 stale」或「LLM 重切」 | 变更/新增 upsert，消失的按 id delete |
| 只改详细版（净化版未变） | 不重切 | 无 |
| 仅改 frontmatter tags/keywords/title | 重建该文档卡片 metadata | upsert（正文未变则复用已有向量） |
| 删除 md / 移出 kb | 卡片文件归档、manifest 下线 | 按 `doc_id` 删除该文档全部向量 |
| 重命名/移动分类目录 | 按 `id` 保持同一文档 | 仅更新 metadata 中路径/分类，向量不变 |
| `vectorize: false` 或开关关闭 | 正常保存与登记 catalog，不生成有效卡片 | 删除该文档已有向量；重新打开即补建 |
| 批量同步中途失败 | 状态与游标落盘 | 下次只补未完成部分，幂等 |

- 幂等判断：`state.json` 记每个文档的 `source_sha`、每个后端已同步的 `card_id → text_hash`；sha 未变则跳过，只推差量。
- 删除操作只作用于 `doc_id` 名下的卡片 id，不清空整库；不会误删其他文档。

### 3.3 是否放入向量数据库：三级开关
1. **全局**：设置里「启用向量同步」（默认开）+ 选择后端/集合。
2. **文档级**：frontmatter `vectorize: true|false`（缺省继承全局）。
3. **单次操作**：插件保存区、批量导入任务的「放入向量数据库」勾选（默认继承，本次可关）。

关闭时 Markdown 与 catalog 照常可用，只是不能向量检索；任何时候重新打开，`sync` 会按当前文档补建，无需手工重建。

### 3.4 多向量后端适配层
配置 `<kbRoot>/config/vector.json`：
```json
{
  "default": "chroma",
  "targets": ["chroma"],
  "embedding": {"model": "bge-small-zh-v1.5", "dim": 512},
  "backends": {
    "chroma": {"type": "chroma", "mode": "local", "path": "<kbRoot>/vector_db/chroma", "collection": "kb_main_v1"},
    "qdrant": {"type": "qdrant", "url": "http://127.0.0.1:6333", "collection": "kb_main_v1", "api_key_env": "QDRANT_API_KEY"}
  }
}
```
- 统一适配接口 `VectorBackend`：`ensure_collection(dim)` / `upsert(records)` / `delete(ids)` / `delete_by_doc(doc_id)` / `list_doc_ids(doc_id)` / `count()` / `health()`。
- **Chroma 为内置默认**，兼容现有检索服务的 `kb_main_v1`；Qdrant / Milvus / pgvector 按同一接口接入，v0.2 交付 Chroma + 接口与配置校验，其余后端按需实现，不做空壳。
- 同一套 Embedder（bge-small-zh ONNX，512 维）保证各后端语义一致；换 embedding 模型必须整库重建，维度记入 state，禁止同集合混维度。
- `targets` 可多选：默认只写 `chroma`；可加第二个库做镜像/给其他系统用。
- **与检索服务的协作**：检索服务只读 Chroma 的 `kb_main_v1`。为保持其现有的「卡片指纹变化自动重建」机制，Chroma 目标仍由卡片文件驱动（sync 负责把卡片差量写对，不直接双写 Chroma）；其他后端由 sync 经 adapter 直接 upsert/delete。若某天真要让 sync 独占写 Chroma，再给检索服务加 reload 接口，属于后续演进。若 `targets` 不含 `chroma`，界面要明确提示「检索助手将检索不到新内容」。

### 3.5 同步触发与状态
- **触发点**：① 插件保存/技能入库后立即 `sync --doc <id>`；② 手工放进 `kb/` 的文档：插件打开时自动扫一次、之后每 N 分钟扫一次或点「立即同步」；③ 命令行走廊：`kb_ops.py sync --scan` 随时可跑。
- `runs/kb_sync/state.json`：文件 sha 表、文档→卡片映射、各后端已同步的卡片哈希、最近同步报告（新增/更新/删除/失败数）。
- 全局文件锁防并发；卡片与状态先原子写临时文件再改名；旧卡片与覆盖前文档备份到 `archive/`。

## 4. 数据模型改动

- 文档 frontmatter 增补：`source: workbuddy|dsh|files|deepseek_web|manual`、`session_id`、`cwd`、`source_turns: [起,止]`、`ingested_at`、`vectorize`。
- 卡片文件：新文档一文档一文件 `cards/<分类>/<doc_id>.cards.jsonl`，旁挂 `<doc_id>.meta.json`；现有按分类合并的旧文件继续只读兼容。
- `card_id = <doc_id>#<小标题短哈希>`，稳定可复现；删改小节只动对应卡片。
- `docs_manifest.json` 由 ingest/sync 自动 upsert；`docs_sessions.json` 同步追加；`catalog.jsonl`、`kb/INDEX.md` 每次入库后重建。
- 检查点/任务/状态：`runs/import/state.json`、`runs/import/jobs/*.json`、`runs/kb_sync/state.json`。

## 5. 外壳具体设计

### 5.1 DSH 插件 `dsh-kb-distill`
- 保留路由：`/config`、`/models`、`/distill`、`/save`；新增 `/kb/tree`、`/suggest`、`/sources/scan`、`/import/run`（SSE 进度）、`/import/state`、`/sync/run`、`/sync/report`。
- 宿主用 `child_process.execFile(python, [kb_ops.py, ...])` 调内核；`pythonPath`、`kbRoot` 进配置（默认自动探测）。
- 界面：
  1. **知识沉淀**：分类/文档选择器、放入向量数据库开关、自动建议标签、保存后入库结果（卡片数、同步状态）。
  2. **批量整理**：来源页签（WorkBuddy / DSH / DeepSeek 导出 zip / 文件夹与文件）→ 清单（cwd、新增段数、建议分类）→ 勾选 → 模型（默认跟随当前会话）/形态 → 进度与重试。
  3. **知识库同步**：显示手工放入的新文档、待重切/待删项，一键「立即同步」、向量后端状态与计数、最近报告。
  4. **设置**：知识库根目录、模型、默认形态、向量开关、后端与集合（读 `vector.json`）、新建分类、cwd→分类映射、检查点管理。

### 5.2 WorkBuddy 技能 `chat-to-kb`
- `SKILL.md` 增补分支：单条入库、批量/目录整理、会话增量导入、向量同步检查；其余规则（10 条铁律、正例、校验脚本）不变。
- 与插件共用同一内核与检查点，两边不会重复整理。

## 6. 安全与健壮性
- 分类/文件名白名单并校验路径，禁止越出知识库根目录（手动放文档只读扫描，不移动原文件）。
- 写入加锁、临时文件原子替换；覆盖前备份到 `archive/`；删除向量的操作只按 `doc_id` 或明确卡片 id。
- 会话只读，不把会话原文发给外部服务（只用当前会话/用户选的模型）。
- 批量/同步逐条落盘，中断可续；Markdown 保存成功不受向量失败影响，失败进入重试队列。

## 7. 实施顺序

| 阶段 | 内容 | 验收 |
|---|---|---|
| M1 | `kb_ops.py`（suggest/ingest/state）+ 单条保存即入库 + 分类/文档选择/新建分类 + 向量开关 | 保存一条 → 卡片出现 → 检索服务可查到；关闭开关后不再可检索 |
| M2 | 文件夹/多选文件整理 + 自动归档建文档 + 作业重试 | 5 文件目录批量入库成功 |
| M3 | WorkBuddy/DSH/zip 扫描 + cwd 识别 + 增量检查点 + 追加同文档 | 二次扫描 0 新增；新对话只整理增量 |
| M4 | `sync`：手工文档自动切卡入向量、doc 变化差量同步、删除清理、`vector.json` 与后端适配接口（Chroma 默认） | 手工放 md → 自动可搜；改/删 md 后向量条数正确；切 `vectorize:false` 即移除 |
| M5 | 界面打磨、测试、README/PUBLISHING 更新、发布 0.2.0 | `npm test` 通过、打包正常 |

## 8. 已确认的决策（2026-12-24）

1. 增量内容**追加到同一文档**（「追加 yyyy-mm-dd」小节），不另建续篇。
2. 批量任务**自动归档**：落到推荐分类并新建文档，人工可在清单里改。
3. 允许插件在知识库根目录**新建分类目录**。
4. DeepSeek 网页导出 zip（历史少量）**纳入**同一套检查点与导入流程。
5. 新增：向量化开关（全局/文档/单次）；默认 Chroma，可自定义后端；手工放入的文档自动向量化，文档变化自动差量同步。

待定小项（可实施时再定）：自定义后端先做 Qdrant 还是 pgvector；`curated` 文档变化时默认「本地重切」是否需要增加「LLM 重切」按钮。

---

## 9. 实现状态（v0.2 已完成）

- **知识库内核**（位于知识库根目录 `<kbRoot>/scripts/kb_ops.py` 与 `scripts/vector_backends.py`）：实现 `suggest / ingest / sync / mkcat / scan / fetch / report`；`vector_backends.py` 实现 Chroma（卡片文件驱动）与 Qdrant REST 适配器；`config/vector.json` 默认 Chroma，`config/categories.json` 保存分类编号。
- **插件宿主** `lib/index.js`：`/kb/tree`、`/kb/category`、`/suggest`、`/sync/run`、`/sync/report`、`/sources/scan`、`/sources/fetch`、`/batch/run`（SSE）；`/save` 默认走 `ingest` 入库（`ingest:false` 保留旧纯保存）；`runKb` 以配置的 Python 执行知识库根目录的 `kb_ops.py`，并把 `KB_HUB / WORKBUDDY_DATA / DSH_HOME` 传入子进程。
- **插件前端** `lib/client.js`：单一文档口径；侧栏支持分类 / 目标文档选择、新建分类、推荐分类、向量开关、保存入库结果；批量整理（WorkBuddy / DSH / DeepSeek 导出 / 本地文件，流式进度与逐条结果）与设置页同步面板。
- **提示词** `lib/prompts.js`：v2 单一文档提示词（`PROMPT_VERSION=2`），无 `mode` 参数；`skills/chat-to-kb/` 同步为同一口径。
- **验证**：`npm test` 18 项通过（临时假知识库 + Python stub，不依赖真实环境）；真实环境只读冒烟 `/config`、`/kb/tree`、`/sync/report`、`/sync/run --dry-run`、`/suggest`、`/sources/scan`、`/sources/fetch` 通过。
- **未做 / 后续**：`curated` 文档被修改时仍默认本地重切（未加「LLM 重切」按钮）；自定义向量后端当前内置 Chroma + Qdrant REST，其他后端（pgvector 等）留待后续。
