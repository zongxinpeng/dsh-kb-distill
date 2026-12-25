import test from 'node:test'
import assert from 'node:assert/strict'

import { buildDistillPrompt, LIMITS, normalizeAnswer, normalizeMeta, normalizeQuestion, PROMPT_VERSION } from '../lib/prompts.js'

test('prompt: single-document prompt carries question, answer and meta', () => {
  const p = buildDistillPrompt({
    question: '  缓存策略怎么选？  ',
    answer: '协商缓存由 ETag 控制，强缓存由 Cache-Control 控制。\n私有缓存只服务单个用户。',
    meta: { category: '10-技术笔记', source: 'DeepSeek 网页', date: '2026-06-14', sessionId: '7b78849a', cwd: 'D:/proj', tags: ['缓存', 'HTTP'] },
  })
  assert.equal(p.version, PROMPT_VERSION)
  assert.equal(p.mode, 'note')
  assert.match(p.user, /【用户问题】\n缓存策略怎么选？\n/)
  assert.match(p.user, /【AI 原始回答 \/ 原始资料】\n协商缓存由 ETag 控制/)
  assert.match(p.user, /分类目录：10-技术笔记/)
  assert.match(p.user, /会话 ID：7b78849a/)
  assert.match(p.user, /工作目录：D:\/proj/)
  assert.match(p.user, /标签：缓存, HTTP/)
  assert.match(p.user, /单一知识文档/)
  assert.match(p.user, /第一行是 # 标题/)

  assert.match(p.system, /结构化整理/)
  assert.match(p.system, /不是“压缩摘要”/)
  assert.match(p.system, /不替代医生面诊/)
  assert.match(p.system, /不要输出 YAML frontmatter/)
  assert.match(p.system, /内部列出原文的全部知识点/)
  // Single form: no detailed/clean split remains in the prompt.
  assert.doesNotMatch(p.system, /净化版|详细版/u)
})

test('prompt: legacy mode input is ignored; empty question and answer tolerated', () => {
  const p = buildDistillPrompt({ answer: '   ', mode: 'clean' })
  assert.equal(p.mode, 'note')
  assert.equal(p.version, PROMPT_VERSION)
  assert.doesNotMatch(p.system, /净化 = 去掉口语/u)
  assert.match(p.user, /原问题未提供/)
  assert.match(p.user, /【AI 原始回答 \/ 原始资料】\n\s*请把以上内容整理成一篇单一知识文档/)
})

test('normalization: limits, whitespace cleanup and meta coercion', () => {
  const longQ = '问'.repeat(LIMITS.questionChars + 50)
  assert.equal(normalizeQuestion(longQ).length, LIMITS.questionChars)
  const longA = '答'.repeat(LIMITS.answerChars + 50)
  assert.equal(normalizeAnswer(longA).length, LIMITS.answerChars)
  assert.equal(normalizeAnswer(' a  \r\n\r\n\r\n\r\n b '), 'a\n\n\n b')
  const meta = normalizeMeta({ category: '  示例分类  ', tags: ['a', ' b ', ''], date: 123, cwd: ' D:/x ' })
  assert.equal(meta.category, '示例分类')
  assert.equal(meta.tags, 'a, b')
  assert.equal(meta.date, '')
  assert.equal(meta.cwd, 'D:/x')
})
