# 上架指南：GitHub 与 DSH 插件市场

本文记录 `dsh-kb-distill` 发布到 GitHub、npm 与 DeepSeek Harness 插件市场的步骤。当前仓库尚未推送远端，按顺序执行即可。

## 0. 发布前检查

```bash
cd <插件仓库目录>
npm test                         # 18 项单测应全部通过
npm pack --dry-run               # 确认打包文件清单，无多余文件
node --check lib/index.js && node --check lib/client.js && node --check lib/prompts.js
```

检查清单：

- [ ] `package.json` 无 `"private": true`，版本号 `0.2.0`，`repository` / `homepage` / `bugs` 指向真实仓库。
- [ ] `package.json` 含 `dsh.bundle.patch: "./cordis.patch.yml"`，且 `cordis.patch.yml` 在包内。
- [ ] `engines.dsh` 为 `>=0.3.0-rc.1 <0.4.0-0`，`engines.node` 为 `>=22`。
- [ ] README、LICENSE、icon.svg、assets/icon-180.png 齐全。
- [ ] 无 `.env`、API Key、个人路径等敏感信息（输出默认目录为 `~/dsh-kb-notes`，不含个人路径）。
- [ ] 用 `DSH_KB_DISTILL_HOME` 指向临时目录跑一遍手动验证，确认配置与笔记写入正常。

## 1. 发布到 GitHub

DeepSeek Harness 的插件生态**没有官方集中审核入口**，市场发现插件的核心约定是：仓库公开 + 根目录有 `package.json`（声明 `dsh.bundle.patch`）+ GitHub 仓库添加 **`dsh-plugin`** topic。

```bash
cd <插件仓库目录>
git init -b main
git add .
git commit -m "feat: dsh-kb-distill plugin v0.2.0"

# 在 GitHub 新建空仓库 zongxinpeng/dsh-kb-distill 后：
git remote add origin https://github.com/zongxinpeng/dsh-kb-distill.git
git push -u origin main
```

> 如果 GitHub 用户名不是 `zongxinpeng`，请同步修改 `package.json` 的 `repository` / `homepage` / `bugs` 与 README 里的链接。

推送后在仓库页面：

1. 点 **About** 旁的齿轮 → **Description** 填：`DeepSeek Harness 知识沉淀插件：把 AI 问答整理成单一知识文档并写入个人知识库（自动切卡、向量同步、批量整理历史会话）`。
2. **Topics** 添加：`dsh-plugin`、`deepseek-harness`、`dsh`、`knowledge-base`、`markdown`、`notes`、`rag`、`chroma`。
3. 确认默认分支根目录可看到 `package.json` 与 `cordis.patch.yml`。
4. （可选）在 Release 页面创建 `v0.2.0` tag 与发布说明。

自动收录服务会定期抓取带 `dsh-plugin` topic 的仓库；静态校验通过后即可在社区市场（如 1024 Store、dsh 社区商店等）被搜索到。

## 2. 发布到 npm（解锁一键安装）

市场的一键安装通常读取 npm 包；只发 GitHub 可能只能浏览，不能直接一键装。

```bash
npm login                        # 确认已登录正确账号
npm publish --access public      # 首次发布
npm view dsh-kb-distill version  # 应为 0.2.0
npm view dsh-kb-distill dist.tarball
```

后续发版：

```bash
# 修改 package.json 版本（遵循 semver）
npm version patch                # 或 minor / major，会生成 git tag
git push --follow-tags
npm publish --access public
```

确认 npm 页面包含 README、LICENSE、`lib/*`、`skills/chat-to-kb/*`、`cordis.patch.yml`、`icon.svg`、`assets/icon-180.png`。

## 3. 提交到 DSH 插件市场 / 社区索引

### 3.1 自动发现（首选）

- GitHub 仓库已带 `dsh-plugin` topic 且 `package.json` 合规时，社区索引会定期抓取；无需手动提交。
- 在 DSH 的「插件 → 发现」里搜索 `dsh-kb-distill` 或「知识沉淀」即可。

### 3.2 手动提交到社区清单（可选）

如果社区维护了 awesome / 索引仓库（例如 `awesome-dsh-plugin`、社区商店的提交 Issue / PR），按对方 README 提交一条记录即可，参考条目：

```json
{
  "id": "dsh-kb-distill",
  "name": "知识沉淀",
  "version": "0.2.0",
  "description": "把 AI 问答整理成单一知识文档并写入个人知识库（自动切卡、向量同步、批量整理）",
  "repository": "https://github.com/zongxinpeng/dsh-kb-distill",
  "npm": "dsh-kb-distill",
  "icon": "https://raw.githubusercontent.com/zongxinpeng/dsh-kb-distill/main/assets/icon-180.png",
  "keywords": ["knowledge-base", "markdown", "notes", "知识库"]
}
```

> 字段名以市场实际 schema 为准；提交前先看该索引仓库的模板或 Issue 表单。

### 3.3 自托管索引（团队内部 / 私有市场）

若使用自托管源（静态 JSON 索引），把条目加入索引文件（常见名 `index.json` / `plugins.json`），并确保 `dsh-kb-distill` 的 tarball 可被访问：

```json
{
  "plugins": [
    {
      "id": "dsh-kb-distill",
      "name": "dsh-kb-distill",
      "version": "0.2.0",
      "description": "DeepSeek Harness 知识沉淀插件",
      "repository": "https://github.com/zongxinpeng/dsh-kb-distill",
      "npm": "dsh-kb-distill",
      "icon": "https://raw.githubusercontent.com/zongxinpeng/dsh-kb-distill/main/assets/icon-180.png"
    }
  ]
}
```

在 DSH「设置 → 插件 → 发现」添加该索引 URL；旧版没有发现页时，索引 URL 可写在 profile 的 `cordis.patch.yml` / `package.json` 的 `indexes` 字段中（以 `dsh plugin --help` 与当前版本为准）。

## 4. 发布后验证

1. **npm 安装**：`dsh plugin --profile web add dsh-kb-distill`（或界面里输入包名安装），**完全退出并重启 DSH**（桌面端含托盘进程，Web 端重启 `dsh web`）后右侧边栏出现「知识沉淀」。
2. **GitHub 安装**：`dsh plugin --profile web add https://github.com/zongxinpeng/dsh-kb-distill`。
3. **功能验收**：
   - 划选一段 AI 回答 → 浮条出现「沉淀为知识」→ 点击后右侧面板填入回答；
   - 填问题与回答 → 生成单一知识文档，流式输出正常；
   - 展开「保存位置、分类与元数据」→ 选分类 / 新建分类 → 「保存入库」后在知识库 `kb/<分类>/` 下看到带 frontmatter 的 `.md`，面板显示 doc_id / 卡片数 / 向量状态；
   - 批量整理页签扫描 WorkBuddy / DSH / DeepSeek 导出 / 本地文件，勾选后流式显示进度与每条结果；
   - 设置页的「知识库同步与向量状态」可查看报告、检查差异与立即同步；切换模型与各路径设置保存后重启仍生效。
4. **市场验收**：在 DSH「发现」页确认能搜索到并安装。

## 5. 备注

- 桌面端 `desktop` profile 由 Electron 独占，不能在终端用 `dsh plugin --profile desktop add` 安装，请在界面插件页操作。
- 插件不保存 API Key，模型调用统一走宿主 `ctx.llm`；知识库读写通过配置的 Python 运行 `<kbRoot>/scripts/kb_ops.py`。
- 如果后续更改了包名（`dsh-kb-distill`），需同步更新 `cordis.patch.yml`、`lib/index.js` 的 `name`、`lib/client.js` 的 `PKG_NAME`/`TAB_ID`/`ROUTE` 与 README。
