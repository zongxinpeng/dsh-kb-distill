import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildRoutes,
  composeNote,
  DEFAULT_CONFIG,
  deriveTitle,
  describeVectorStore,
  expandPath,
  isTrustedRequest,
  normalizeConfig,
  resolveDshRoot,
  resolveKbPython,
  resolveKbRoot,
  resolveNotesDir,
  resolveWbRoot,
  sanitizeSegment,
} from '../lib/index.js'

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

function findPython() {
  const candidates = [
    process.env.KB_PYTHON,
    process.platform === 'win32' ? 'python' : 'python3',
    'python',
    'python3',

  ].filter(Boolean)
  for (const cand of candidates) {
    try {
      const res = spawnSync(cand, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true, timeout: 8000 })
      if (res.status === 0 && String(res.stdout).includes('1')) return cand
    } catch {
      // try next
    }
  }
  return ''
}

const PYTHON = findPython()

// A tiny stand-in for <kbRoot>/scripts/kb_ops.py: parses the same CLI,
// logs each invocation beside the fake hub, and answers the commands routes use.
const STUB = `import json, re, sys
from pathlib import Path

HUB = Path(__file__).resolve().parent.parent
args = sys.argv[1:]
cmd = args[0] if args else ""
opts = {}
flags = set()
i = 1
while i < len(args):
    a = args[i]
    if a.startswith("--"):
        key = a[2:]
        if key in ("append", "dry-run", "all", "reset", "pretty"):
            flags.add(key)
            i += 1
            continue
        if key == "hub":
            i += 2
            continue
        val = args[i + 1] if i + 1 < len(args) else ""
        opts[key] = val
        i += 2
    else:
        i += 1

with (HUB / "invocations.jsonl").open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({"cmd": cmd, "args": args}, ensure_ascii=False) + "\\n")

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")

if cmd == "mkcat":
    emit({"ok": True, "category": "18-测试分类", "created": True, "path": "kb/18-测试分类"})
elif cmd == "suggest":
    emit({"ok": True, "categories": [{"name": "10-技术笔记", "score": 0.82}], "docs": []})
elif cmd == "scan":
    src = opts.get("source", "")
    if src == "workbuddy":
        items = [{"key": "workbuddy:s1", "source": "workbuddy", "session_id": "s1", "title": "测试会话一", "cwd": "D:/proj", "date": "2026-12-01", "new_turns": 4, "chars_new": 800, "category_hint": "07-AI工具与Agent"}]
    elif src == "files":
        items = [{"key": "files:D:/x/a.md", "source": "files", "path": "D:/x/a.md", "title": "文件A", "chars_new": 12}]
    else:
        items = []
    emit({"ok": True, "source": src, "root": opts.get("root", ""), "items": items, "count": len(items)})
elif cmd == "fetch":
    src = opts.get("source", "")
    key = opts.get("key", "")
    if src == "files":
        emit({"ok": True, "source": "files", "path": opts.get("path", ""), "title": "文件A", "text": "# 文件A\\n\\n正文内容", "sha": "sha-file", "chars": 12})
    elif key.endswith(":missing"):
        emit({"ok": False, "error": "未找到会话"})
    else:
        emit({"ok": True, "source": src, "session_id": "s1", "key": key, "title": "测试会话一", "cwd": "D:/proj", "date": "2026-12-01", "turns_done": 0, "total_turns": 2, "turns": [{"role": "user", "text": "缓存策略怎么选？"}, {"role": "assistant", "text": "协商缓存用 ETag，强缓存用 Cache-Control。"}], "chars": 24, "tail_hash": "h1", "existing_doc_id": "", "category_hint": "07-AI工具与Agent"})
elif cmd == "ingest":
    md = Path(opts.get("file", "")).read_text(encoding="utf-8")
    m = re.search(r"^#\\s+(.+)$", md, re.M)
    title = (opts.get("title") or (m.group(1) if m else "未命名")).strip()
    doc_id = opts.get("doc-id") or "kb-net-abc123"
    category = opts.get("category") or "10-技术笔记"
    emit({"ok": True, "doc_id": doc_id, "path": "kb/%s/%s.md" % (category, doc_id), "category": category, "title": title, "cards_mode": "auto", "cards": 4, "vectorized": opts.get("vector") != "off", "vector": {"chroma": {"ok": True}}, "changed": True, "warnings": []})
elif cmd == "sync":
    emit({"ok": True, "dry_run": "dry-run" in flags, "added": [], "updated": [{"doc_id": "kb-net-abc123"}], "removed": [], "unchanged": 12, "vector_errors": [], "finished_at": 1})
elif cmd == "report":
    emit({"ok": True, "hub": str(HUB), "docs": {"manifest_docs": 12, "topics": 16, "cards": 34, "kb_md_files": 12}, "categories": [], "vector": {"default": "chroma", "targets": ["chroma"], "errors": [], "backends": [{"name": "chroma", "type": "chroma", "collection": "kb_main_v1", "in_targets": True, "health": {"ok": True}}]}, "sync": {"last_report": None, "tracked_docs": 12}, "import": {"workbuddy": {"tracked_sessions": 2}}})
else:
    emit({"ok": False, "error": "unknown cmd " + cmd})
`

function makeFakeLlm(options = {}) {
  const state = {
    prepareCount: 0,
    lastPrepare: null,
    lastOptions: null,
    chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '# HTTP 缓存策略对比\n\n' },
      { type: 'text-delta', index: 0, text: '> 优先使用协商缓存，未命中时回退到强缓存。' },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 20 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
    ...options,
  }
  const llm = {
    listProviders() {
      return [
        { id: 'deepseek', name: 'DeepSeek' },
        { id: 'local-embed', name: '本地向量' },
      ]
    },
    async listModels(provider) {
      if (provider === 'deepseek') {
        return [
          { provider: 'deepseek', id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
          { provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' },
        ]
      }
      if (provider === 'local-embed') throw new Error('provider offline')
      return []
    },
    async prepareCall(config, signal) {
      state.prepareCount += 1
      state.lastPrepare = config
      return {
        config: { ...config },
        stream: (opts) => {
          state.lastOptions = opts
          return (async function* () {
            for (const chunk of state.chunks) {
              if (opts.signal?.aborted) throw new Error('aborted')
              yield chunk
            }
          })()
        },
      }
    },
  }
  return { llm, state }
}

async function createHarness({ llmState } = {}) {
  const fake = llmState ?? makeFakeLlm()
  const home = mkdtempSync(join(tmpdir(), 'dkd-host-'))
  process.env.DSH_KB_DISTILL_HOME = home
  const hub = join(home, 'hub')
  mkdirSync(join(hub, 'scripts'), { recursive: true })
  mkdirSync(join(hub, 'kb'), { recursive: true })
  writeFileSync(join(hub, 'scripts', 'kb_ops.py'), STUB, 'utf8')
  const built = buildRoutes({ getLlm: () => fake.llm, log: () => {} })
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname
    const route = built.routes.find((r) => r.path === pathname)
    if (!route) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not found"}')
      return
    }
    route.handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  function request(method, path, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
      const req = http.request({
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          host: `127.0.0.1:${port}`,
          ...(payload !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      }, (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
      })
      req.on('error', reject)
      if (payload !== undefined) req.write(payload)
      req.end()
    })
  }

  function configure(patch) {
    return request('PUT', '/dsh-kb-distill/config', { body: { kbRoot: hub, pythonPath: PYTHON, ...patch } })
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve))
    try { rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
    delete process.env.DSH_KB_DISTILL_HOME
  }

  return { home, hub, port, fake, built, request, configure, close }
}

function parseSse(text) {
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.startsWith('data:'))
    .map((block) => JSON.parse(block.slice(5).trim()))
}

function invocations(hub) {
  const file = join(hub, 'invocations.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split(/\r?\n/u).filter((l) => l.trim() !== '').map((l) => JSON.parse(l))
}

function argAfter(args, flag) {
  const idx = args.indexOf(flag)
  return idx >= 0 ? args[idx + 1] : undefined
}

function requirePython(t) {
  if (!PYTHON) {
    t.skip('python is not available on this machine')
    return false
  }
  return true
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test('config: new shape, vectorize coercion, provider/model pairing', () => {
  const c = normalizeConfig({
    provider: ' deepseek ',
    model: ' deepseek-chat ',
    maxTokens: 999999,
    kbRoot: '  D:/kb  ',
    pythonPath: ' python ',
    outputDir: '  notes  ',
    workbuddyDataDir: ' D:/wbdata ',
    dshHome: ' D:/dshdata ',
    vectorize: 'false',
  })
  assert.deepEqual(c, {
    provider: 'deepseek',
    model: 'deepseek-chat',
    maxTokens: 8192,
    outputDir: 'notes',
    kbRoot: 'D:/kb',
    pythonPath: 'python',
    workbuddyDataDir: 'D:/wbdata',
    dshHome: 'D:/dshdata',
    vectorize: false,
  })
  assert.equal('mode' in c, false)
  const half = normalizeConfig({ provider: 'deepseek', model: '', maxTokens: 10 })
  assert.equal(half.provider, '')
  assert.equal(half.maxTokens, 512)
  assert.equal(normalizeConfig(null).maxTokens, 3000)
  assert.equal(normalizeConfig(null).vectorize, true)
  assert.equal(normalizeConfig({ vectorize: 0 }).vectorize, false)
  assert.equal(normalizeConfig({ vectorize: '0' }).vectorize, false)
  assert.equal(normalizeConfig({ vectorize: true }).vectorize, true)
  assert.deepEqual({ ...DEFAULT_CONFIG }, { ...normalizeConfig(null) })
})

test('paths: resolve helpers expand ~ / relative paths and detect bare commands', () => {
  assert.match(resolveNotesDir(''), /dsh-kb-notes$/u)
  assert.match(resolveNotesDir('~/kb'), /kb$/u)
  assert.ok(resolveNotesDir('C:/tmp/kb').replace(/\\/gu, '/').endsWith('C:/tmp/kb'))
  assert.ok(resolveNotesDir('notes').endsWith('notes'))
  assert.equal(expandPath('~'), homedir())
  assert.equal(resolveNotesDir('~'), homedir())
  assert.equal(resolveKbPython('python'), 'python')
  assert.ok(resolveKbPython('C:/x/python.exe').replace(/\\/gu, '/').endsWith('C:/x/python.exe'))
  const dir = mkdtempSync(join(tmpdir(), 'dkd-paths-'))
  try {
    mkdirSync(join(dir, 'scripts'))
    writeFileSync(join(dir, 'scripts', 'kb_ops.py'), 'print(1)', 'utf8')
    mkdirSync(join(dir, 'projects'))
    writeFileSync(join(dir, 'workbuddy.db'), '', 'utf8')
    mkdirSync(join(dir, 'sessions'))
    assert.equal(resolveKbRoot(dir), dir)
    assert.equal(resolveWbRoot(dir), dir)
    assert.equal(resolveDshRoot(dir), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('save helpers: sanitize segment blocks traversal and illegal chars', () => {
  assert.equal(sanitizeSegment('..'), '未命名')
  assert.equal(sanitizeSegment('10-技术笔记'), '10-技术笔记')
  assert.equal(sanitizeSegment('a/b\\c:d*e?f"g<h>i|j'), 'a b c d e f g h i j')
  assert.equal(sanitizeSegment('   '), '未命名')
  assert.equal(sanitizeSegment('x', '收件箱'), 'x')
})

test('save helpers: deriveTitle and composeNote add frontmatter', () => {
  assert.equal(deriveTitle('# 缓存策略\n\n正文'), '缓存策略')
  assert.equal(deriveTitle('没有标题的正文'), '没有标题的正文')
  const doc = composeNote({
    markdown: '# 测试标题\n\n正文 **加粗**',
    title: '测试标题',
    category: '10-技术笔记',
    meta: { source: 'DeepSeek 网页', date: '2026-06-14', sessionId: 'abc12345', tags: '缓存, HTTP' },
    date: new Date(2026, 11, 24),
  })
  assert.match(doc, /^---\n/u)
  assert.match(doc, /title: "测试标题"/)
  assert.match(doc, /category: "10-技术笔记"/)
  assert.match(doc, /as_of: 2026-12-24/)
  assert.match(doc, /tags: \["缓存", "HTTP"\]/)
  assert.match(doc, /source: "DeepSeek 网页"/)
  assert.match(doc, /session_id: "abc12345"/)
  assert.match(doc, /\n---\n\n# 测试标题/u)
  // Already-composed documents pass through untouched.
  const existing = '---\nid: x\n---\n\n# 已有\n'
  assert.equal(composeNote({ markdown: existing, title: 'ignored' }), existing)
})

test('describeVectorStore: resolves local chroma path and reports other backends', () => {
  const home = mkdtempSync(join(tmpdir(), 'dkd-vec-'))
  try {
    const hub = join(home, 'hub')
    mkdirSync(join(hub, 'config'), { recursive: true })
    const empty = describeVectorStore('')
    assert.deepEqual(empty.backends, [])
    const defaults = describeVectorStore(hub)
    assert.equal(defaults.configPath, join(hub, 'config', 'vector.json'))
    assert.equal(defaults.default, 'chroma')
    assert.equal(defaults.backends[0].path, join(hub, 'vector_db', 'chroma'))
    assert.equal(defaults.backends[0].exists, false)

    writeFileSync(join(hub, 'config', 'vector.json'), JSON.stringify({
      default: 'chroma',
      targets: ['chroma', 'qdrant'],
      backends: {
        chroma: { type: 'chroma', mode: 'local', path: 'custom/vec', collection: 'kb_test' },
        qdrant: { type: 'qdrant', url: 'http://127.0.0.1:6333', collection: 'kb_qdrant' },
        off: { type: 'chroma', mode: 'local', path: 'vector_db/off', collection: 'kb_off' },
      },
    }), 'utf8')
    mkdirSync(join(hub, 'custom', 'vec'), { recursive: true })
    const custom = describeVectorStore(hub)
    const byName = Object.fromEntries(custom.backends.map((b) => [b.name, b]))
    assert.equal(byName.chroma.path, join(hub, 'custom', 'vec'))
    assert.equal(byName.chroma.exists, true)
    assert.equal(byName.chroma.collection, 'kb_test')
    assert.equal(byName.chroma.inTargets, true)
    assert.equal(byName.qdrant.path, '')
    assert.equal(byName.qdrant.url, 'http://127.0.0.1:6333')
    assert.equal(byName.off.inTargets, false)
    assert.equal(byName.off.isDefault, false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('request fence: loopback host required, cross-site origin rejected', () => {
  assert.equal(isTrustedRequest({ headers: { host: '127.0.0.1:8000' } }), true)
  assert.equal(isTrustedRequest({ headers: { host: 'localhost:8000' } }), true)
  assert.equal(isTrustedRequest({ headers: { host: 'evil.example:8000' } }), false)
  assert.equal(isTrustedRequest({ headers: { host: '127.0.0.1:8000', origin: 'http://evil.example' } }), false)
  assert.equal(isTrustedRequest({ headers: { host: '127.0.0.1:8000', origin: 'http://127.0.0.1:8000' } }), true)
})

// ---------------------------------------------------------------------------
// HTTP routes
// ---------------------------------------------------------------------------

test('config + models: GET/PUT persist settings and expose effective route', async () => {
  const harness = await createHarness()
  try {
    const initial = await harness.request('GET', '/dsh-kb-distill/config')
    assert.equal(initial.status, 200)
    const parsed = JSON.parse(initial.text)
    assert.equal(parsed.config.maxTokens, 3000)
    assert.equal(parsed.config.vectorize, true)
    assert.equal('mode' in parsed.config, false)
    assert.equal(typeof parsed.effectiveKbRoot, 'string')
    assert.equal(typeof parsed.kbReady, 'boolean')
    assert.equal(typeof parsed.effectivePython, 'string')
    assert.equal(typeof parsed.effectiveWorkbuddyDir, 'string')
    assert.equal(typeof parsed.effectiveDshDir, 'string')
    assert.equal(typeof parsed.vector, 'object')
    assert.equal(Array.isArray(parsed.vector.backends), true)
    assert.equal(typeof parsed.homeDir, 'string')
    assert.equal(typeof parsed.effectiveWorkbuddyDirReal, 'string')

    const put = await harness.request('PUT', '/dsh-kb-distill/config', {
      body: {
        outputDir: join(harness.home, 'notes'),
        maxTokens: 3600,
        kbRoot: harness.hub,
        pythonPath: 'python',
        vectorize: false,
        workbuddyDataDir: 'D:/wb',
        dshHome: 'D:/dsh',
      },
    })
    assert.equal(put.status, 200)
    const saved = JSON.parse(put.text)
    assert.equal(saved.config.maxTokens, 3600)
    assert.equal(saved.config.kbRoot, harness.hub)
    assert.equal(saved.config.vectorize, false)
    assert.equal(saved.kbReady, true)
    assert.equal(saved.effectiveKbRoot, harness.hub)
    assert.equal(saved.effectivePython, 'python')
    assert.equal(saved.kbDocsDir, join(harness.hub, 'kb'))
    assert.equal(saved.kbCardsDir, join(harness.hub, 'cards'))
    assert.equal(saved.vector.configPath, join(harness.hub, 'config', 'vector.json'))
    assert.equal(saved.vector.default, 'chroma')
    assert.equal(saved.vector.backends[0].name, 'chroma')
    assert.equal(saved.vector.backends[0].collection, 'kb_main_v1')
    assert.equal(saved.vector.backends[0].inTargets, true)
    assert.equal(saved.vector.backends[0].path, join(harness.hub, 'vector_db', 'chroma'))
    assert.equal(saved.vector.backends[0].exists, false)

    const reloaded = await harness.request('GET', '/dsh-kb-distill/config')
    assert.equal(JSON.parse(reloaded.text).config.kbRoot, harness.hub)

    const bad = await harness.request('PUT', '/dsh-kb-distill/config', { body: { vectorize: 'yes' } })
    assert.equal(bad.status, 400)
    const badPath = await harness.request('PUT', '/dsh-kb-distill/config', { body: { kbRoot: 42 } })
    assert.equal(badPath.status, 400)

    const models = await harness.request('GET', '/dsh-kb-distill/models')
    assert.equal(models.status, 200)
    const cat = JSON.parse(models.text)
    assert.equal(cat.effective.provider, 'deepseek')
    assert.equal(cat.effective.model, 'deepseek-chat')
    assert.equal(cat.limits.answerChars, 60000)

    const forbidden = await harness.request('GET', '/dsh-kb-distill/config', { headers: { origin: 'http://evil.example' } })
    assert.equal(forbidden.status, 403)
  } finally {
    await harness.close()
  }
})

test('distill: streams SSE deltas with the single-document knowledge prompt', async () => {
  const harness = await createHarness()
  try {
    const res = await harness.request('POST', '/dsh-kb-distill/distill', {
      body: {
        question: '缓存策略怎么选？',
        answer: '协商缓存由 ETag 控制，强缓存由 Cache-Control 控制；私有缓存只服务单个用户。',
        mode: 'clean',
        meta: { category: '10-技术笔记', cwd: 'D:/proj' },
      },
    })
    assert.equal(res.status, 200)
    assert.match(res.headers['content-type'], /text\/event-stream/u)
    const events = parseSse(res.text)
    const meta = events.find((e) => e.type === 'meta')
    assert.equal(meta.provider, 'deepseek')
    assert.equal(meta.mode, 'note')
    assert.equal(meta.promptVersion, 2)
    const text = events.filter((e) => e.type === 'delta').map((e) => e.text).join('')
    assert.match(text, /^# HTTP 缓存策略对比/u)
    assert.ok(events.some((e) => e.type === 'done'))

    const state = harness.fake.state
    assert.equal(state.prepareCount, 1)
    assert.equal(state.lastPrepare.maxTokens, 3000)
    assert.match(state.lastOptions.system, /知识库编辑/u)
    assert.match(state.lastOptions.system, /单一知识文档/u)
    assert.match(state.lastOptions.system, /不替代医生面诊/u)
    assert.match(state.lastOptions.messages[0].content[0].text, /协商缓存由 ETag 控制/u)
    assert.match(state.lastOptions.messages[0].content[0].text, /工作目录：D:\/proj/)

    const short = await harness.request('POST', '/dsh-kb-distill/distill', { body: { answer: '太短' } })
    assert.equal(short.status, 400)
    const sse = parseSse(short.text)
    assert.match(short.text, /answer 至少 10 个字/u)
    assert.equal(sse.length, 0)
  } finally {
    await harness.close()
  }
})

test('save (legacy opt-out): writes frontmatter note into outputDir/category without overwriting', async () => {
  const harness = await createHarness()
  try {
    const notesDir = join(harness.home, 'notes')
    await harness.request('PUT', '/dsh-kb-distill/config', { body: { outputDir: notesDir } })

    const markdown = '# HTTP 缓存策略对比\n\n> 优先使用协商缓存，未命中时回退到强缓存。'
    const body = {
      ingest: false,
      title: 'HTTP 缓存策略对比',
      markdown,
      category: '10-技术笔记',
      meta: { source: 'DeepSeek 网页', date: '2026-06-14', sessionId: '7b78849a-4fa1', tags: '缓存,HTTP' },
    }
    const first = await harness.request('POST', '/dsh-kb-distill/save', { body })
    assert.equal(first.status, 200)
    const saved = JSON.parse(first.text)
    assert.equal(saved.ok, true)
    assert.equal(saved.ingest, false)
    assert.ok(existsSync(saved.path))
    const content = readFileSync(saved.path, 'utf8')
    assert.match(content, /^---\nid: "note-\d{8}-[0-9a-f]{6}"\ntitle: "HTTP 缓存策略对比"/)
    assert.match(content, /category: "10-技术笔记"/)
    assert.match(content, /source: "DeepSeek 网页"/)
    assert.match(content, /\n# HTTP 缓存策略对比\n\n> 优先使用协商缓存/u)

    const second = await harness.request('POST', '/dsh-kb-distill/save', { body })
    assert.equal(second.status, 200)
    assert.notEqual(JSON.parse(second.text).path, saved.path)
    assert.ok(JSON.parse(second.text).path.endsWith('-2.md'))

    const traversal = await harness.request('POST', '/dsh-kb-distill/save', { body: { ingest: false, markdown: '# x\n\n正文', category: '../../outside' } })
    assert.equal(traversal.status, 200)
    const safePath = JSON.parse(traversal.text).path
    assert.ok(safePath.startsWith(notesDir), `expected inside notes dir, got ${safePath}`)

    const empty = await harness.request('POST', '/dsh-kb-distill/save', { body: { markdown: '   ' } })
    assert.equal(empty.status, 400)
  } finally {
    await harness.close()
  }
})

test('save (default): ingests into the knowledge base through kb_ops and reports doc/cards/vector', async (t) => {
  if (!requirePython(t)) return
  const harness = await createHarness()
  try {
    const cfg = await harness.configure({ vectorize: true })
    assert.equal(cfg.status, 200)
    const res = await harness.request('POST', '/dsh-kb-distill/save', {
      body: {
        title: '缓存整理',
        markdown: '# HTTP 缓存策略对比\n\n## 一、三种策略的区别\n\n正文',
        category: '10-技术笔记',
        vectorize: false,
        meta: { source: 'DeepSeek 网页', date: '2026-06-14', sessionId: 'sess-1', cwd: 'D:/x', tags: '缓存,HTTP' },
      },
    })
    assert.equal(res.status, 200)
    const saved = JSON.parse(res.text)
    assert.equal(saved.ok, true)
    assert.equal(saved.ingest, true)
    assert.equal(saved.doc_id, 'kb-net-abc123')
    assert.equal(saved.category, '10-技术笔记')
    assert.equal(saved.cards, 4)
    assert.equal(saved.vectorized, false)
    assert.equal(saved.path, join(harness.hub, 'kb', '10-技术笔记', 'kb-net-abc123.md'))
    assert.equal(saved.filename, 'kb-net-abc123.md')

    const calls = invocations(harness.hub)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].cmd, 'ingest')
    const args = calls[0].args
    assert.equal(argAfter(args, '--hub'), harness.hub)
    assert.equal(argAfter(args, '--category'), '10-技术笔记')
    assert.equal(argAfter(args, '--title'), '缓存整理')
    assert.equal(argAfter(args, '--source'), 'DeepSeek 网页')
    assert.equal(argAfter(args, '--session-id'), 'sess-1')
    assert.equal(argAfter(args, '--cwd'), 'D:/x')
    assert.equal(argAfter(args, '--tags'), '缓存,HTTP')
    assert.equal(argAfter(args, '--vector'), 'off')
    assert.equal(args.includes('--append'), false)
    // The temp markdown file prepared for kb_ops is cleaned up afterwards.
    assert.equal(existsSync(argAfter(args, '--file')), false)

    // Append to an existing doc uses --doc-id + --append and inherits config.vectorize.
    await harness.configure({ vectorize: false })
    const appended = await harness.request('POST', '/dsh-kb-distill/save', {
      body: { markdown: '# 追加内容\n\n更多细节', category: '10-技术笔记', docId: 'kb-net-abc123', append: true },
    })
    assert.equal(appended.status, 200)
    const app = JSON.parse(appended.text)
    assert.equal(app.ok, true)
    assert.equal(app.doc_id, 'kb-net-abc123')
    const args2 = invocations(harness.hub).pop().args
    assert.equal(argAfter(args2, '--doc-id'), 'kb-net-abc123')
    assert.equal(args2.includes('--append'), true)
    assert.equal(args2.includes('--title'), false)
    assert.equal(argAfter(args2, '--vector'), 'off')
  } finally {
    await harness.close()
  }
})

test('save (default): falls back to a plain note when kb_ops ingest fails', async (t) => {
  if (!requirePython(t)) return
  const harness = await createHarness()
  try {
    const notesDir = join(harness.home, 'notes')
    const cfg = await harness.request('PUT', '/dsh-kb-distill/config', {
      body: { kbRoot: harness.hub, pythonPath: PYTHON, outputDir: notesDir },
    })
    assert.equal(cfg.status, 200)
    writeFileSync(join(harness.hub, 'scripts', 'kb_ops.py'), 'print("{\\"ok\\": false, \\"error\\": \\"mock kb failure\\"}")\n', 'utf8')
    const res = await harness.request('POST', '/dsh-kb-distill/save', {
      body: {
        title: '缓存整理',
        markdown: '# HTTP 缓存策略对比\n\n正文必须落盘',
        category: '10-技术笔记',
        vectorize: true,
      },
    })
    assert.equal(res.status, 200)
    const saved = JSON.parse(res.text)
    assert.equal(saved.ok, true)
    assert.equal(saved.ingest, false)
    assert.equal(saved.fallback, true)
    assert.match(saved.warning, /mock kb failure/u)
    assert.ok(saved.path.startsWith(notesDir))
    assert.equal(existsSync(saved.path), true)
    const content = readFileSync(saved.path, 'utf8')
    assert.match(content, /正文必须落盘/u)
    assert.match(content, /title: "缓存整理"/u)
  } finally {
    await harness.close()
  }
})

test('kb routes: tree, category creation, suggest, sync run/report', async (t) => {
  if (!requirePython(t)) return
  const harness = await createHarness()
  try {
    await harness.configure({})
    mkdirSync(join(harness.hub, 'kb', '10-技术笔记'), { recursive: true })
    mkdirSync(join(harness.hub, 'kb', '18-测试分类'), { recursive: true })
    writeFileSync(join(harness.hub, 'docs_manifest.json'), JSON.stringify({
      topics: [{ category: '10-技术笔记', docs: [{ doc_id: 'kb-net-abc123', title: '缓存', slug: '缓存' }] }],
    }), 'utf8')

    const tree = await harness.request('GET', '/dsh-kb-distill/kb/tree')
    assert.equal(tree.status, 200)
    const parsed = JSON.parse(tree.text)
    assert.equal(parsed.ok, true)
    const names = parsed.categories.map((c) => c.name)
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'zh')))
    const tcm = parsed.categories.find((c) => c.name === '10-技术笔记')
    assert.equal(tcm.docs[0].doc_id, 'kb-net-abc123')
    assert.equal(tcm.docs[0].path, 'kb/10-技术笔记/缓存.md')
    assert.ok(parsed.categories.some((c) => c.name === '18-测试分类' && c.docs.length === 0))

    const cat = await harness.request('POST', '/dsh-kb-distill/kb/category', { body: { name: '测试分类' } })
    assert.equal(cat.status, 200)
    assert.equal(JSON.parse(cat.text).category, '18-测试分类')
    const catArgs = invocations(harness.hub).pop()
    assert.equal(catArgs.cmd, 'mkcat')
    assert.equal(argAfter(catArgs.args, '--name'), '测试分类')
    const noName = await harness.request('POST', '/dsh-kb-distill/kb/category', { body: {} })
    assert.equal(noName.status, 400)

    const sug = await harness.request('POST', '/dsh-kb-distill/suggest', { body: { text: '缓存怎么选', top: 99 } })
    assert.equal(sug.status, 200)
    assert.equal(JSON.parse(sug.text).categories[0].name, '10-技术笔记')
    const sugArgs = invocations(harness.hub).pop()
    assert.equal(sugArgs.cmd, 'suggest')
    assert.equal(argAfter(sugArgs.args, '--top'), '10')
    const noText = await harness.request('POST', '/dsh-kb-distill/suggest', { body: {} })
    assert.equal(noText.status, 400)

    const dry = await harness.request('POST', '/dsh-kb-distill/sync/run', { body: { dryRun: true } })
    assert.equal(dry.status, 200)
    assert.equal(JSON.parse(dry.text).dry_run, true)
    let args = invocations(harness.hub).pop().args
    assert.equal(args[0], 'sync')
    assert.equal(args.includes('--dry-run'), true)

    const docRun = await harness.request('POST', '/dsh-kb-distill/sync/run', { body: { doc: 'kb-net-abc123' } })
    assert.equal(docRun.status, 200)
    args = invocations(harness.hub).pop().args
    assert.equal(argAfter(args, '--doc'), 'kb-net-abc123')
    assert.equal(args.includes('--dry-run'), false)

    const report = await harness.request('GET', '/dsh-kb-distill/sync/report')
    assert.equal(report.status, 200)
    const rep = JSON.parse(report.text)
    assert.equal(rep.docs.cards, 34)
    assert.equal(rep.vector.backends[0].health.ok, true)
    assert.equal(rep.vectorStore.backends[0].path, join(harness.hub, 'vector_db', 'chroma'))
  } finally {
    await harness.close()
  }
})

test('sources: scan detects sources/cwd and honours reset/all/since/limit filters; fetch returns delta', async (t) => {
  if (!requirePython(t)) return
  const harness = await createHarness()
  try {
    const wbDir = join(harness.home, 'wb-data')
    mkdirSync(join(wbDir, 'projects'), { recursive: true })
    writeFileSync(join(wbDir, 'workbuddy.db'), '', 'utf8')
    const dshDir = join(harness.home, 'dsh-data')
    mkdirSync(join(dshDir, 'sessions'), { recursive: true })
    await harness.configure({ workbuddyDataDir: wbDir, dshHome: dshDir })

    const scan = await harness.request('POST', '/dsh-kb-distill/sources/scan', {
      body: { source: 'workbuddy', reset: true, all: true, since: '2026-01-01', limit: 5 },
    })
    assert.equal(scan.status, 200)
    const scanBody = JSON.parse(scan.text)
    assert.equal(scanBody.ok, true)
    assert.equal(scanBody.items.length, 1)
    assert.equal(scanBody.items[0].key, 'workbuddy:s1')
    assert.equal(scanBody.items[0].cwd, 'D:/proj')
    let args = invocations(harness.hub).pop().args
    assert.equal(args[0], 'scan')
    assert.equal(argAfter(args, '--source'), 'workbuddy')
    assert.equal(argAfter(args, '--root'), wbDir)
    assert.equal(argAfter(args, '--since'), '2026-01-01')
    assert.equal(argAfter(args, '--limit'), '5')
    assert.equal(args.includes('--reset'), true)
    assert.equal(args.includes('--all'), true)

    const scanDsh = await harness.request('POST', '/dsh-kb-distill/sources/scan', { body: { source: 'dsh' } })
    assert.equal(scanDsh.status, 200)
    args = invocations(harness.hub).pop().args
    assert.equal(argAfter(args, '--source'), 'dsh')
    assert.equal(argAfter(args, '--root'), dshDir)

    const scanZip = await harness.request('POST', '/dsh-kb-distill/sources/scan', { body: { source: 'deepseek_web', root: 'D:/x/export.zip' } })
    assert.equal(scanZip.status, 200)
    args = invocations(harness.hub).pop().args
    assert.equal(argAfter(args, '--source'), 'deepseek_zip')
    assert.equal(argAfter(args, '--root'), 'D:/x/export.zip')

    const scanFiles = await harness.request('POST', '/dsh-kb-distill/sources/scan', { body: { source: 'files', root: 'D:/x' } })
    assert.equal(scanFiles.status, 200)
    assert.equal(JSON.parse(scanFiles.text).items[0].path, 'D:/x/a.md')
    const badSource = await harness.request('POST', '/dsh-kb-distill/sources/scan', { body: { source: 'nope' } })
    assert.equal(badSource.status, 400)

    const fetched = await harness.request('POST', '/dsh-kb-distill/sources/fetch', { body: { source: 'workbuddy', key: 'workbuddy:s1', root: wbDir } })
    assert.equal(fetched.status, 200)
    const fb = JSON.parse(fetched.text)
    assert.equal(fb.ok, true)
    assert.equal(fb.turns.length, 2)
    assert.equal(fb.turns[0].role, 'user')
    args = invocations(harness.hub).pop().args
    assert.equal(args[0], 'fetch')
    assert.equal(argAfter(args, '--source'), 'workbuddy')
    assert.equal(argAfter(args, '--key'), 'workbuddy:s1')
    assert.equal(argAfter(args, '--root'), wbDir)

    const fetchedFile = await harness.request('POST', '/dsh-kb-distill/sources/fetch', { body: { source: 'files', path: 'D:/x/a.md' } })
    assert.equal(fetchedFile.status, 200)
    assert.equal(JSON.parse(fetchedFile.text).sha, 'sha-file')
    args = invocations(harness.hub).pop().args
    assert.equal(argAfter(args, '--source'), 'files')
    assert.equal(argAfter(args, '--path'), 'D:/x/a.md')

    const missing = await harness.request('POST', '/dsh-kb-distill/sources/fetch', { body: { source: 'workbuddy', key: 'workbuddy:missing' } })
    assert.equal(missing.status, 200)
    assert.equal(JSON.parse(missing.text).ok, false)
    const noKey = await harness.request('POST', '/dsh-kb-distill/sources/fetch', { body: { source: 'workbuddy' } })
    assert.equal(noKey.status, 400)
  } finally {
    await harness.close()
  }
})

test('batch/run: streams progress, auto-archives by suggest, ingests and records checkpoints', async (t) => {
  if (!requirePython(t)) return
  const harness = await createHarness()
  try {
    await harness.configure({})
    const res = await harness.request('POST', '/dsh-kb-distill/batch/run', {
      body: { items: [{ key: 'workbuddy:s1', source: 'workbuddy' }], vectorize: false },
    })
    assert.equal(res.status, 200)
    assert.match(res.headers['content-type'], /text\/event-stream/u)
    const events = parseSse(res.text)
    assert.equal(events[0].type, 'meta')
    assert.equal(events[0].provider, 'deepseek')
    assert.ok(events.some((e) => e.type === 'progress' && e.stage === 'fetch'))
    const item = events.find((e) => e.type === 'item')
    assert.equal(item.ok, true)
    assert.equal(item.docId, 'kb-net-abc123')
    assert.equal(item.category, '10-技术笔记')
    assert.equal(item.cards, 4)
    assert.equal(item.chunks, 1)
    assert.equal(item.vectorized, false)
    const done = events.find((e) => e.type === 'done')
    assert.equal(done.succeeded, 1)
    assert.equal(done.failed, 0)

    const calls = invocations(harness.hub)
    assert.deepEqual(calls.map((c) => c.cmd), ['fetch', 'suggest', 'ingest'])
    const ingestArgs = calls[2].args
    assert.equal(argAfter(ingestArgs, '--category'), '10-技术笔记')
    assert.equal(argAfter(ingestArgs, '--source'), 'workbuddy')
    assert.equal(argAfter(ingestArgs, '--session-id'), 's1')
    assert.equal(argAfter(ingestArgs, '--cwd'), 'D:/proj')
    assert.equal(argAfter(ingestArgs, '--vector'), 'off')
    assert.equal(argAfter(ingestArgs, '--turns-done'), '2')
    assert.equal(argAfter(ingestArgs, '--tail-hash'), 'h1')
    assert.equal(ingestArgs.includes('--append'), false)
    const sessionJson = JSON.parse(argAfter(ingestArgs, '--session-json'))
    assert.equal(sessionJson.source, 'workbuddy')
    assert.equal(sessionJson.session_id, 's1')
    assert.equal(sessionJson.cwd, 'D:/proj')
    assert.equal(sessionJson.turns, 2)
  } finally {
    await harness.close()
  }
})

test('batch/run: fixed category skips suggest; local files pass path/sha; failures are reported per item', async (t) => {
  if (!requirePython(t)) return
  const harness = await createHarness()
  try {
    await harness.configure({})
    const files = await harness.request('POST', '/dsh-kb-distill/batch/run', {
      body: {
        items: [{ key: 'files:D:/x/a.md', source: 'files', path: 'D:/x/a.md', root: 'D:/x' }],
        category: '18-测试分类',
        vectorize: true,
      },
    })
    assert.equal(files.status, 200)
    const fEv = parseSse(files.text)
    const fItem = fEv.find((e) => e.type === 'item')
    assert.equal(fItem.ok, true)
    assert.equal(fItem.category, '18-测试分类')
    assert.equal(fItem.vectorized, true)
    let calls = invocations(harness.hub)
    assert.deepEqual(calls.map((c) => c.cmd), ['fetch', 'ingest'])
    const fetchArgs = calls[0].args
    assert.equal(argAfter(fetchArgs, '--source'), 'files')
    assert.equal(argAfter(fetchArgs, '--path'), 'D:/x/a.md')
    assert.equal(argAfter(fetchArgs, '--root'), 'D:/x')
    const ingestArgs = calls[1].args
    assert.equal(argAfter(ingestArgs, '--category'), '18-测试分类')
    assert.equal(argAfter(ingestArgs, '--source'), 'files')
    assert.equal(argAfter(ingestArgs, '--source-path'), 'D:/x/a.md')
    assert.equal(argAfter(ingestArgs, '--file-sha'), 'sha-file')
    assert.equal(argAfter(ingestArgs, '--vector'), 'on')
    assert.equal(ingestArgs.includes('--session-json'), false)

    const bad = await harness.request('POST', '/dsh-kb-distill/batch/run', {
      body: { items: [{ key: 'workbuddy:missing', source: 'workbuddy' }], vectorize: false },
    })
    assert.equal(bad.status, 200)
    const bEv = parseSse(bad.text)
    const bItem = bEv.find((e) => e.type === 'item')
    assert.equal(bItem.ok, false)
    assert.match(bItem.error, /未找到会话/u)
    const bDone = bEv.find((e) => e.type === 'done')
    assert.equal(bDone.succeeded, 0)
    assert.equal(bDone.failed, 1)

    const empty = await harness.request('POST', '/dsh-kb-distill/batch/run', { body: { items: [] } })
    assert.equal(empty.status, 400)
  } finally {
    await harness.close()
  }
})

test('state: config file is written atomically inside DSH_KB_DISTILL_HOME', async () => {
  const harness = await createHarness()
  try {
    await harness.request('PUT', '/dsh-kb-distill/config', { body: { kbRoot: harness.hub, vectorize: false } })
    const onDisk = JSON.parse(readFileSync(join(harness.home, 'config.json'), 'utf8'))
    assert.equal(onDisk.kbRoot, harness.hub)
    assert.equal(onDisk.vectorize, false)
    assert.equal(onDisk.maxTokens, 3000)
    assert.equal('mode' in onDisk, false)
  } finally {
    await harness.close()
  }
})

test('client bundle: registers tab/selection/settings and speaks v0.2 config', async () => {
  const { readFileSync: read } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname } = await import('node:path')
  const vm = await import('node:vm')
  const here = dirname(fileURLToPath(import.meta.url))
  const source = read(join(here, '..', 'lib', 'client.js'), 'utf8')
  assert.doesNotMatch(source, /净化版|详细版/u)
  assert.match(source, /批量整理为知识库/u)
  assert.match(source, /放入向量库/u)
  let loaded = null
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { loaded = entry } }, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
    document: undefined,
    console,
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(source, sandbox)
  assert.ok(loaded && loaded.id === 'dsh-kb-distill')
  const fakeRequire = (name) => {
    if (name === 'react') return { createElement() { return {} }, useState(v) { return [v, () => {}] }, useEffect() {}, useRef(v) { return { current: v } } }
    throw new Error(`unexpected require: ${name}`)
  }
  const exported = loaded.factory(fakeRequire)
  assert.equal(exported.name, 'dsh-kb-distill')
  assert.equal(typeof exported.apply, 'function')
  assert.match(exported.__testing.renderMarkdown('# 标题\n\n- **加粗**'), /<h1>标题<\/h1>/)
  assert.match(exported.__testing.renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |'), /<table>/)
  assert.equal(exported.__testing.deriveTitle('# 标题\n正文'), '标题')
  assert.equal(exported.__testing.normalizeConfigClient({ provider: 'x', model: '' }).provider, '')
  const cfg = exported.__testing.normalizeConfigClient({ vectorize: false, kbRoot: ' D:/kb ' })
  assert.equal(cfg.vectorize, false)
  assert.equal(cfg.kbRoot, 'D:/kb')
  assert.equal('mode' in cfg, false)
  assert.equal(exported.__testing.normalizeConfigClient(null).vectorize, true)
})
