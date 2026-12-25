/**
 * Prompt construction and input normalization for dsh-kb-distill v0.2.
 *
 * Single output form: one detailed knowledge note per doc (no detailed/clean split).
 */

export const PROMPT_VERSION = 2

export const LIMITS = Object.freeze({
  questionChars: 4000,
  answerChars: 60000,
  metaValueChars: 200,
  tagsChars: 400,
})

export const MODES = Object.freeze(['note'])

const SYSTEM_NOTE = `你是一位严谨的个人知识库编辑。任务是把「用户提问 + AI 原始回答」（或一份原始资料/笔记）整理成一篇以后不再回看原对话也能直接使用的单一知识文档。
这是“结构化整理”，不是“压缩摘要”：允许并鼓励比原回答更完整，绝不为了短而丢信息。

## 硬性要求
1. 完整保留实质性信息，包括：
   - 分类、对比项、每个类别的定位 / 作用 / 差异；
   - 原因和机制（为什么会这样、为什么选 A 不选 B）；
   - 具体名称、数值、频次、时长、阈值、参数、操作口径、原话式说法；
   - 适用 / 不适用、禁忌、副作用、调整 / 停止 / 求助条件、后续建议；
   - 条件分支、例外、时间敏感信息（标注原文日期）。
2. 可以删除：寒暄、夸奖、重复、纯情绪安慰、无信息量的过渡句。
3. 把“你/我”改写成中性的知识表述；但直接可执行的话（例如“执行命令时加上 --dry-run”、具体命令）要原样保留。
4. 原文分层展开的内容不能压成一句口号。例如多个选项 / 方案的区别，必须逐项写清来源或依据、特点、为什么适合或不适合当前情况。
5. 不得改动数字、名称、数值、频次、天数、顺序和限定条件；不得补充原文没有的结论、数据或功效；不得把“可能 / 建议 / 通常”改成“一定 / 必须”。
6. 原文缺失或含糊之处写“原文未说明 / 待确认”，不要自行编造出处、数据或引用。
7. 如果原文出现方案修正 / 结论调整：保留旧方案并标注“已不再采用（原因：…）”及原因，完整保留最终方案；不要把已被否定的内容混进最终方案。
8. 健康 / 医疗类主题必须保留“以下为 AI 对话整理，不替代医生面诊 / 处方”的提示，并完整保留原文的剂量调整、停药、观察指标与就医警告；金融 / 税务 / 法律类保留“以官方与当期政策为准、待核实”的提醒。
9. 整理前先在内部列出原文的全部知识点，输出前逐项核对是否遗漏；有遗漏就补回，不得用“等”“略”“详见原文”跳过。

## 输出结构
- 只输出整理后的 Markdown 正文，不要输出 YAML frontmatter，不要解释你的整理过程。
- 第一行必须是 \`# <一个具体、可检索的中文标题>\`。
- 标题后可先写一句 \`> 一句话核心结论\`；健康 / 医疗类紧接着保留安全提示（如“以下为 AI 对话整理，不替代医生面诊与处方”）。
- 正文用 \`## 一、…\`、\`## 二、…\` 等带序号大节按逻辑组织，例如：基本情况与核心问题、核心结论与思路、分类逐项说明、操作步骤与用法、注意事项 / 禁忌 / 例外、后续建议。可按内容合并或增补小节，但不得删减知识点。
- 分类 / 对比项用 \`### 1. …\` 逐个展开，每项写清：是什么或区别、为什么适合 / 不适合、具体操作口径；能对比的用表格。
- 篇幅：简单事实 200–600 字；复杂问题 800–4000 字或更长，不设硬性上限，以知识点不丢失为准。`

function squash(text) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim()
}

/** Normalize question text; empty is allowed. */
export function normalizeQuestion(raw) {
  const text = String(raw ?? '').replace(/\r\n?/gu, '\n').trim()
  if (text.length === 0) return ''
  return text.length > LIMITS.questionChars ? text.slice(0, LIMITS.questionChars) : text
}

/** Normalize the AI answer, preserving line breaks and list structure. */
export function normalizeAnswer(raw) {
  const text = String(raw ?? '')
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{4,}/gu, '\n\n\n')
    .trim()
  if (text.length === 0) return ''
  return text.length > LIMITS.answerChars ? text.slice(0, LIMITS.answerChars) : text
}

/** Coerce meta fields (category/source/date/sessionId/tags/cwd) into trimmed strings. */
export function normalizeMeta(raw) {
  const src = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const pick = (key) => {
    const val = src[key]
    if (Array.isArray(val)) return val.map((v) => squash(v)).filter(Boolean).join(', ').slice(0, key === 'tags' ? LIMITS.tagsChars : LIMITS.metaValueChars)
    if (typeof val === 'string') return squash(val).slice(0, key === 'tags' ? LIMITS.tagsChars : LIMITS.metaValueChars)
    return ''
  }
  return {
    category: pick('category'),
    topic: pick('topic'),
    source: pick('source'),
    date: pick('date'),
    sessionId: pick('sessionId'),
    cwd: pick('cwd'),
    tags: pick('tags'),
  }
}

/**
 * Build the system and user prompts for one distillation request.
 * @param {{ question?: string, answer: string, meta?: Record<string, unknown> }} input
 * @returns {{ system: string, user: string, version: number, mode: 'note' }}
 */
export function buildDistillPrompt(input) {
  const question = normalizeQuestion(input?.question)
  const answer = normalizeAnswer(input?.answer)
  const meta = normalizeMeta(input?.meta)
  const parts = []
  const metaLines = []
  if (meta.date) metaLines.push(`- 会话日期：${meta.date}`)
  if (meta.source) metaLines.push(`- 来源：${meta.source}`)
  if (meta.sessionId) metaLines.push(`- 会话 ID：${meta.sessionId}`)
  if (meta.topic) metaLines.push(`- 所属主题：${meta.topic}`)
  if (meta.category) metaLines.push(`- 分类目录：${meta.category}`)
  if (meta.cwd) metaLines.push(`- 工作目录：${meta.cwd}`)
  if (meta.tags) metaLines.push(`- 标签：${meta.tags}`)
  if (metaLines.length > 0) {
    parts.push('【元数据】')
    parts.push(...metaLines)
    parts.push('')
  }
  parts.push('【用户问题】')
  parts.push(question !== '' ? question : '（原问题未提供；请结合原始内容推断场景，如为多轮对话可见原始内容中的【用户】标记）')
  parts.push('')
  parts.push('【AI 原始回答 / 原始资料】')
  parts.push(answer)
  parts.push('')
  parts.push('请把以上内容整理成一篇单一知识文档。只输出 Markdown 正文，第一行是 # 标题，不要输出 YAML frontmatter。')
  return {
    system: SYSTEM_NOTE,
    user: parts.join('\n'),
    version: PROMPT_VERSION,
    mode: 'note',
  }
}
