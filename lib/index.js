/**
 * dsh-kb-distill — host half.
 *
 * Turns one AI conversation answer into a reusable knowledge-base note.
 * Owns the small loopback HTTP surface the browser half talks to:
 *   GET  /dsh-kb-distill/config    current persisted settings
 *   PUT  /dsh-kb-distill/config    merge + persist settings
 *   GET  /dsh-kb-distill/models    model catalog (same directory the main picker uses)
 *   POST /dsh-kb-distill/distill   SSE stream of one structured note
 *   POST /dsh-kb-distill/save      write a note (frontmatter + Markdown) into outputDir
 *
 * Imports no @deepseek-ai packages: everything arrives through the Cordis
 * context (`ctx.llm`, `ctx.webServer`), keeping the plugin working across
 * harness releases without version pinning.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { buildDistillPrompt, LIMITS, normalizeAnswer, normalizeMeta, normalizeQuestion, PROMPT_VERSION } from './prompts.js'

const execFileAsync = promisify(execFile)

export const name = 'dsh-kb-distill'

/** `llm` is core on every profile that can distill; `webServer` is injected optionally below. */
export const inject = ['llm']

export const DEFAULT_CONFIG = Object.freeze({
  provider: '',
  model: '',
  maxTokens: 3000,
  outputDir: '',
  kbRoot: '',
  pythonPath: '',
  workbuddyDataDir: '',
  dshHome: '',
  vectorize: true,
})

const ROUTE_REFUSAL = 'request refused: this route answers same-origin loopback only'
const MAX_BODY_BYTES = 512 * 1024
const SAVE_BODY_BYTES = 4 * 1024 * 1024
const DISTILL_TIMEOUT_MS = 240_000
const MODELS_TTL_MS = 60_000

// ---------------------------------------------------------------------------
// Paths & persisted config
// ---------------------------------------------------------------------------

/** Root directory holding the persisted settings (overridable for tests). */
export function stateDir() {
  const custom = process.env.DSH_KB_DISTILL_HOME
  if (typeof custom === 'string' && custom.trim() !== '') return custom
  return join(homedir(), '.dsh-kb-distill')
}

export function configFile() {
  return join(stateDir(), 'config.json')
}

/** Default notes directory when `outputDir` is empty. */
export function defaultNotesDir() {
  return join(homedir(), 'dsh-kb-notes')
}

/** Expand `~` / relative paths and return an absolute notes directory. */
export function resolveNotesDir(outputDir) {
  const raw = typeof outputDir === 'string' ? outputDir.trim() : ''
  if (raw === '') return defaultNotesDir()
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return resolve(homedir(), raw.slice(2))
  return isAbsolute(raw) ? resolve(raw) : resolve(homedir(), raw)
}

/** Expand `~` / relative paths into an absolute path. */
export function expandPath(raw, fallback = '') {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return fallback
  if (text === '~') return homedir()
  if (text.startsWith('~/') || text.startsWith('~\\')) return resolve(homedir(), text.slice(2))
  return isAbsolute(text) ? resolve(text) : resolve(homedir(), text)
}

/** Resolve junction/symlink targets so the UI can show where data really lives. */
export function realPathOf(target) {
  if (!target) return ''
  try {
    return realpathSync.native(target)
  } catch {
    return ''
  }
}

/** Resolve the knowledge base root (contains kb/ and scripts/kb_ops.py). */
export function resolveKbRoot(kbRoot) {
  const explicit = expandPath(kbRoot)
  if (explicit !== '') return explicit
  const cands = []
  if (process.env.KB_HUB) cands.push(process.env.KB_HUB)
  cands.push(join(homedir(), 'KnowledgeHub'), join(homedir(), 'kb'))
  for (const cand of cands) {
    try {
      const dir = expandPath(cand)
      if (existsSync(join(dir, 'scripts', 'kb_ops.py')) || existsSync(join(dir, 'kb'))) return dir
    } catch {
      // ignore
    }
  }
  // Windows users often keep the hub on another drive; probe drive roots for
  // a real hub (must contain scripts/kb_ops.py to avoid false positives).
  if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const drive = `${letter}:\\`
      try {
        if (!existsSync(drive)) continue
      } catch {
        continue
      }
      for (const name of ['KnowledgeHub', 'knowledge-hub', 'kb']) {
        const dir = join(drive, name)
        try {
          if (existsSync(join(dir, 'scripts', 'kb_ops.py'))) return dir
        } catch {
          // ignore
        }
      }
    }
  }
  return ''
}

const FALLBACK_VECTOR_CONFIG = Object.freeze({
  default: 'chroma',
  targets: ['chroma'],
  backends: {
    chroma: { type: 'chroma', mode: 'local', path: 'vector_db/chroma', collection: 'kb_main_v1' },
  },
})

/**
 * Describe where the vector store actually lives, for display in the settings
 * page and status cards. Reads `<kbRoot>/config/vector.json` (same contract as
 * kb_ops) and resolves local paths against the knowledge-base root. Never throws.
 */
export function describeVectorStore(kbRoot) {
  const out = {
    configPath: '',
    default: '',
    targets: [],
    backends: [],
    errors: [],
  }
  if (!kbRoot) return out
  out.configPath = join(kbRoot, 'config', 'vector.json')
  let raw = null
  try {
    if (existsSync(out.configPath)) raw = JSON.parse(readFileSync(out.configPath, 'utf8'))
  } catch (error) {
    out.errors.push(`无法读取 vector.json：${error?.message ?? error}`)
  }
  const cfg = {
    default: FALLBACK_VECTOR_CONFIG.default,
    targets: [...FALLBACK_VECTOR_CONFIG.targets],
    backends: { ...FALLBACK_VECTOR_CONFIG.backends },
  }
  if (raw && typeof raw === 'object') {
    if (typeof raw.default === 'string' && raw.default.trim() !== '') cfg.default = raw.default.trim()
    if (Array.isArray(raw.targets) && raw.targets.length > 0) cfg.targets = raw.targets.filter((t) => typeof t === 'string')
    if (raw.backends && typeof raw.backends === 'object' && !Array.isArray(raw.backends)) {
      const clean = {}
      for (const [name, b] of Object.entries(raw.backends)) {
        if (b && typeof b === 'object' && !Array.isArray(b)) clean[name] = b
      }
      if (Object.keys(clean).length > 0) cfg.backends = clean
    }
  }
  out.default = cfg.default
  out.targets = cfg.targets
  for (const [name, b] of Object.entries(cfg.backends)) {
    const type = String(b.type || '')
    const entry = {
      name,
      type,
      mode: type === 'chroma' ? String(b.mode || 'local') : '',
      collection: typeof b.collection === 'string' ? b.collection : '',
      inTargets: cfg.targets.includes(name),
      isDefault: cfg.default === name,
      path: '',
      url: '',
      exists: false,
    }
    if (type === 'chroma' && entry.mode !== 'http') {
      const rawPath = typeof b.path === 'string' && b.path.trim() !== '' ? b.path.trim() : 'vector_db/chroma'
      entry.path = isAbsolute(rawPath) ? resolve(rawPath) : resolve(kbRoot, rawPath)
      try {
        entry.exists = existsSync(entry.path)
      } catch {
        entry.exists = false
      }
    } else if (type === 'chroma') {
      entry.url = typeof b.url === 'string' ? b.url : ''
    } else if (type === 'qdrant') {
      entry.url = typeof b.url === 'string' ? b.url : ''
    }
    out.backends.push(entry)
  }
  return out
}

/** Resolve the Python executable used to run kb_ops.py. */
export function resolveKbPython(pythonPath) {
  const raw = typeof pythonPath === 'string' ? pythonPath.trim() : ''
  if (raw !== '') {
    // Bare command names (e.g. "python", "py -3" is not supported) are left for PATH lookup.
    if (!/[\\/~]/u.test(raw) && !/^[A-Za-z]:/u.test(raw)) return raw
    const explicit = expandPath(raw)
    if (explicit !== '') return explicit
  }
  const cands = []
  if (process.env.KB_PYTHON) cands.push(process.env.KB_PYTHON)
  cands.push(join(homedir(), 'miniconda3', 'python.exe'), join(homedir(), 'anaconda3', 'python.exe'), join(homedir(), 'miniforge3', 'python.exe'))
  for (const cand of cands) {
    try {
      if (existsSync(cand)) return cand
    } catch {
      // ignore
    }
  }
  // Conda installs often live outside the user home (e.g. another drive) and
  // kb_ops needs an env that actually has chromadb. Probe drive roots.
  if (process.platform === 'win32') {
    const names = ['Anaconda3', 'anaconda3', 'Miniconda3', 'miniconda3', 'miniforge3', 'mambaforge']
    let fallback = ''
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const drive = `${letter}:\\`
      try {
        if (!existsSync(drive)) continue
      } catch {
        continue
      }
      for (const base of names) {
        const baseDir = join(drive, base)
        const baseExe = join(baseDir, 'python.exe')
        try {
          if (existsSync(baseExe)) {
            if (existsSync(join(baseDir, 'Lib', 'site-packages', 'chromadb'))) return baseExe
            if (fallback === '') fallback = baseExe
          }
        } catch {
          // ignore
        }
        const envRoot = join(baseDir, 'envs')
        let entries = []
        try {
          entries = readdirSync(envRoot, { withFileTypes: true })
        } catch {
          continue
        }
        const envs = []
        for (const entry of entries) {
          if (!entry.isDirectory()) continue
          const dir = join(envRoot, entry.name)
          const exe = join(dir, 'python.exe')
          try {
            if (!existsSync(exe)) continue
            envs.push({ exe, hasChroma: existsSync(join(dir, 'Lib', 'site-packages', 'chromadb')) })
          } catch {
            // ignore
          }
        }
        envs.sort((a, b) => Number(b.hasChroma) - Number(a.hasChroma))
        if (envs.length > 0 && envs[0].hasChroma) return envs[0].exe
        if (fallback === '' && envs.length > 0) fallback = envs[0].exe
      }
    }
    if (fallback !== '') return fallback
  }
  return 'python'
}

/** WorkBuddy data root hint (contains workbuddy.db and projects/). */
export function resolveWbRoot(dir) {
  const cands = []
  const explicit = expandPath(dir)
  if (explicit !== '') cands.push(explicit)
  if (process.env.WORKBUDDY_DATA) cands.push(expandPath(process.env.WORKBUDDY_DATA))
  cands.push(join(homedir(), '.workbuddy'))
  for (const cand of cands) {
    try {
      if (existsSync(join(cand, 'workbuddy.db'))) return cand
    } catch {
      // ignore
    }
  }
  return ''
}

/** DSH data root hint (contains sessions/). */
export function resolveDshRoot(dir) {
  const cands = []
  const explicit = expandPath(dir)
  if (explicit !== '') cands.push(explicit)
  if (process.env.DSH_HOME) cands.push(expandPath(process.env.DSH_HOME))
  cands.push(join(homedir(), '.dsh'))
  for (const cand of cands) {
    try {
      if (existsSync(join(cand, 'sessions'))) return cand
    } catch {
      // ignore
    }
  }
  return ''
}

/**
 * Coerce arbitrary input into a complete, valid config object.
 * @param {unknown} input
 * @param {typeof DEFAULT_CONFIG} [base]
 */
export function normalizeConfig(input, base = DEFAULT_CONFIG) {
  const source = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const pick = (key) => (Object.prototype.hasOwnProperty.call(source, key) ? source[key] : base[key])
  const provider = typeof pick('provider') === 'string' ? pick('provider').trim().slice(0, 200) : ''
  const model = typeof pick('model') === 'string' ? pick('model').trim().slice(0, 200) : ''
  const route = provider !== '' && model !== '' ? { provider, model } : { provider: '', model: '' }
  const rawTokens = Number(pick('maxTokens'))
  const maxTokens = Number.isFinite(rawTokens) ? Math.min(8192, Math.max(512, Math.round(rawTokens))) : DEFAULT_CONFIG.maxTokens
  const str = (key, max = 500) => (typeof pick(key) === 'string' ? pick(key).trim().slice(0, max) : '')
  const rawVec = pick('vectorize')
  const vectorize = !(rawVec === false || rawVec === 'false' || rawVec === 0 || rawVec === '0')
  return {
    ...route,
    maxTokens,
    outputDir: str('outputDir'),
    kbRoot: str('kbRoot'),
    pythonPath: str('pythonPath'),
    workbuddyDataDir: str('workbuddyDataDir'),
    dshHome: str('dshHome'),
    vectorize,
  }
}

export function loadConfig() {
  try {
    const raw = readFileSync(configFile(), 'utf8')
    return normalizeConfig(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

export function saveConfig(config) {
  const normalized = normalizeConfig(config)
  const file = configFile()
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
    renameSync(tmp, file)
  } catch (error) {
    console.error(`[dsh-kb-distill] failed to persist config: ${error?.message ?? error}`)
    throw error
  }
  return normalized
}

// ---------------------------------------------------------------------------
// Request fences & small HTTP helpers
// ---------------------------------------------------------------------------

function isLoopbackHost(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]' || hostname === '::1') return true
  const parts = String(hostname).split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/u.test(part) && Number(part) <= 255)
}

/**
 * Same fence dsh puts in front of its own /api: Host must name a loopback
 * authority, and a cross-site page on the machine is rejected by Origin.
 */
export function isTrustedRequest(req) {
  const host = req.headers?.host
  if (typeof host !== 'string' || host === '') return false
  let hostUrl
  try {
    hostUrl = new URL(`http://${host}`)
  } catch {
    return false
  }
  if (!isLoopbackHost(hostUrl.hostname)) return false
  const origin = req.headers?.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

function sendJson(res, status, body) {
  if (res.writableEnded || res.destroyed) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function methodNotAllowed(res, allow) {
  res.writeHead(405, { allow, 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ error: `method not allowed (use ${allow})` }))
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) {
      const error = new Error('请求内容过大')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    const parsed = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const error = new Error('请求体必须是 JSON 对象')
      error.status = 400
      throw error
    }
    return parsed
  } catch (error) {
    if (error.status === 400) throw error
    const invalid = new Error('请求体不是合法的 JSON')
    invalid.status = 400
    throw invalid
  }
}

// ---------------------------------------------------------------------------
// Model catalog & route resolution
// ---------------------------------------------------------------------------

function providerScore(id) {
  const lower = String(id).toLowerCase()
  if (lower.includes('deepseek')) return 3
  if (lower.includes('diy') || lower.includes('openai') || lower.includes('anthropic')) return 2
  if (lower.includes('knowledge') || lower.includes('rag') || lower.includes('embed')) return 0
  return 1
}

function modelScore(id) {
  const lower = String(id).toLowerCase()
  if (lower.includes('chat') && !lower.includes('reason')) return 4
  if (lower.includes('flash') || lower.includes('lite') || lower.includes('mini')) return 3
  if (lower.includes('reason')) return 2
  return 1
}

export async function listAllModels(llm) {
  const providers = typeof llm?.listProviders === 'function' ? llm.listProviders() : []
  const groups = []
  const errors = []
  for (const provider of providers) {
    try {
      const models = await llm.listModels(provider.id)
      groups.push({
        provider: provider.id,
        name: provider.name || provider.id,
        models: models.map((model) => ({
          id: model.id,
          name: model.name || model.id,
          ...(typeof model.description === 'string' && model.description !== '' ? { description: model.description } : {}),
        })),
      })
    } catch (error) {
      errors.push({ provider: provider.id, message: String(error?.message ?? error) })
    }
  }
  return {
    providers: providers.map((provider) => ({ id: provider.id, name: provider.name || provider.id })),
    groups,
    errors,
  }
}

export function pickDefaultRoute(catalog) {
  const groups = [...(catalog?.groups ?? [])]
    .filter((group) => Array.isArray(group.models) && group.models.length > 0)
    .sort((a, b) => providerScore(b.provider) - providerScore(a.provider))
  if (groups.length === 0) return null
  const group = groups[0]
  const models = [...group.models].sort((a, b) => modelScore(b.id) - modelScore(a.id))
  const model = models[0]
  return { provider: group.provider, model: model.id, modelName: model.name || model.id }
}

export async function resolveRoute(llm, config, catalog) {
  if (config.provider !== '' && config.model !== '') {
    let modelName = config.model
    try {
      const cat = catalog ?? (await listAllModels(llm))
      const group = cat.groups.find((g) => g.provider === config.provider)
      const model = group?.models.find((m) => m.id === config.model)
      if (model !== undefined) modelName = model.name
    } catch {
      // Metadata is optional; prepareCall below still validates the route.
    }
    return { provider: config.provider, model: config.model, modelName, auto: false }
  }
  const cat = catalog ?? (await listAllModels(llm))
  const picked = pickDefaultRoute(cat)
  if (picked === null) {
    const error = new Error('没有找到可用的模型。请先在 DeepSeek Harness 中配置模型提供方，或在插件设置里选择整理模型。')
    error.status = 503
    throw error
  }
  return { ...picked, auto: true }
}

function describeModelError(error, route) {
  const raw = String(error?.message ?? error ?? '').trim()
  const code = String(error?.code ?? '')
  const routeLabel = `${route?.provider ?? '?'} / ${route?.model ?? '?'}`
  if (/no adapter registered/iu.test(raw) || code === 'NO_ADAPTER') {
    return `整理模型不可用：找不到提供方「${route?.provider ?? '?'}」。请打开插件设置重新选择整理模型。`
  }
  if (/INVALID_MODEL|unknown model|model .* not found|does not support/iu.test(`${code} ${raw}`)) {
    return `整理模型不可用（${routeLabel}）：${raw}。请打开插件设置更换模型。`
  }
  if (/401|403|api key|unauthorized|authentication/iu.test(raw)) {
    return `模型服务鉴权失败（${routeLabel}）：${raw}。请检查该模型提供方的 API Key 配置。`
  }
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|socket hang up/iu.test(raw)) {
    return `连接模型服务失败（${routeLabel}）：${raw}。请确认模型服务正在运行。`
  }
  return raw === '' ? `整理失败（${routeLabel}）` : raw
}

// ---------------------------------------------------------------------------
// Saving notes
// ---------------------------------------------------------------------------

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/** Make one path segment safe on Windows / macOS / Linux. */
export function sanitizeSegment(raw, fallback = '未命名') {
  let text = String(raw ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/gu, '')
  if (text === '' || text === '.' || text === '..') return fallback
  return text.slice(0, 80).trim() || fallback
}

/** Derive a readable title from the first Markdown H1, or fall back. */
export function deriveTitle(markdown) {
  const src = String(markdown ?? '')
  const m = src.match(/^\s*#\s+(.+?)\s*#*\s*$/mu)
  if (m && m[1].trim() !== '') return m[1].trim().slice(0, 120)
  const firstLine = src.split(/\r?\n/gu).map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('---') && !l.startsWith('>'))
  return firstLine ? firstLine.replace(/^#+\s*/u, '').slice(0, 60) : '未命名知识条目'
}

function yamlQuote(value) {
  return `"${String(value ?? '').replace(/\\/gu, '\\\\').replace(/"/gu, '\\"').replace(/\r?\n/gu, ' ').trim()}"`
}

function localDateStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Build the Markdown document to write (adds frontmatter unless already present). */
export function composeNote({ markdown, title, meta, category, date = new Date() }) {
  const body = String(markdown ?? '').replace(/\r\n?/gu, '\n').trim()
  if (body.startsWith('---\n') || body.startsWith('---\r\n')) return `${body}\n`
  const safeTitle = String(title ?? '').trim() !== '' ? String(title).trim().slice(0, 200) : deriveTitle(body)
  const info = normalizeMeta(meta)
  const cat = sanitizeSegment(category || info.category || '收件箱', '收件箱')
  const stamp = date.getTime()
  const shortHash = createHash('sha1').update(`${safeTitle}:${stamp}`).digest('hex').slice(0, 6)
  const id = `note-${localDateStamp(date).replace(/-/gu, '')}-${shortHash}`
  const tags = info.tags !== ''
    ? `[${info.tags.split(/[,，]/u).map((t) => yamlQuote(t.trim())).filter((t) => t !== '""').join(', ')}]`
    : '[]'
  const lines = [
    '---',
    `id: ${yamlQuote(id)}`,
    `title: ${yamlQuote(safeTitle)}`,
    `category: ${yamlQuote(cat)}`,
    'kind: note',
    'status: likely',
    'confidence: medium',
    `as_of: ${localDateStamp(date)}`,
    `verified_at: ${localDateStamp(date)}`,
    `tags: ${tags}`,
  ]
  if (info.source) lines.push(`source: ${yamlQuote(info.source)}`)
  if (info.sessionId) lines.push(`session_id: ${yamlQuote(info.sessionId)}`)
  if (info.date && info.date !== localDateStamp(date)) lines.push(`source_date: ${yamlQuote(info.date)}`)
  lines.push('---', '')
  return `${lines.join('\n')}\n${body}\n`
}

/** Pick a non-colliding file path inside `dir`. */
function uniqueNotePath(dir, baseName) {
  let attempt = 1
  let candidate = join(dir, `${baseName}.md`)
  while (existsSync(candidate)) {
    attempt += 1
    candidate = join(dir, `${baseName}-${attempt}.md`)
  }
  return candidate
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/**
 * Build every route this plugin serves.
 * @param {{ getLlm: () => any, log?: (...args: any[]) => void }} options
 */
export function buildRoutes({ getLlm, log = console.error }) {
  let config = loadConfig()
  let catalogCache = { at: 0, data: null }

  async function catalog(force = false) {
    const now = Date.now()
    if (!force && catalogCache.data !== null && now - catalogCache.at < MODELS_TTL_MS) return catalogCache.data
    const llm = getLlm()
    if (!llm) {
      const error = new Error('模型服务尚未就绪，请稍后再试')
      error.status = 503
      throw error
    }
    const data = await listAllModels(llm)
    catalogCache = { at: now, data }
    return data
  }

  function publicConfig() {
    const kbRoot = resolveKbRoot(config.kbRoot)
    const wbDir = resolveWbRoot(config.workbuddyDataDir)
    const wbReal = realPathOf(wbDir)
    return {
      config,
      path: configFile(),
      homeDir: homedir(),
      effectiveOutputDir: resolveNotesDir(config.outputDir),
      defaultOutputDir: defaultNotesDir(),
      effectiveKbRoot: kbRoot,
      kbReady: kbRoot !== '' && existsSync(join(kbRoot, 'scripts', 'kb_ops.py')),
      kbDocsDir: kbRoot !== '' ? join(kbRoot, 'kb') : '',
      kbCardsDir: kbRoot !== '' ? join(kbRoot, 'cards') : '',
      vector: describeVectorStore(kbRoot),
      effectivePython: resolveKbPython(config.pythonPath),
      effectiveWorkbuddyDir: wbDir,
      effectiveWorkbuddyDirReal: wbReal && wbReal !== wbDir ? wbReal : '',
      effectiveDshDir: resolveDshRoot(config.dshHome),
    }
  }

  /** Run the Python kb_ops core; returns parsed JSON (never throws on ok:false). */
  async function runKb(args, { timeout = 240000 } = {}) {
    const kbRoot = resolveKbRoot(config.kbRoot)
    if (kbRoot === '') throw new Error('未找到知识库根目录：请在设置里填写包含 kb/ 与 scripts/kb_ops.py 的目录')
    const script = join(kbRoot, 'scripts', 'kb_ops.py')
    if (!existsSync(script)) throw new Error(`知识库内核脚本不存在：${script}`)
    const python = resolveKbPython(config.pythonPath)
    const fullArgs = [
      script,
      ...args.filter((a) => a !== undefined && a !== null && a !== ''),
      '--hub',
      kbRoot,
    ]
    const wbDir = resolveWbRoot(config.workbuddyDataDir)
    const dshDir = resolveDshRoot(config.dshHome)
    const env = {
      ...process.env,
      KB_HUB: kbRoot,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      KB_NOPAUSE: '1',
    }
    if (wbDir !== '') env.WORKBUDDY_DATA = wbDir
    if (dshDir !== '') env.DSH_HOME = dshDir
    try {
      const { stdout } = await execFileAsync(python, fullArgs, {
        timeout,
        maxBuffer: 128 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
        env,
      })
      return parseKbOutput(stdout)
    } catch (error) {
      const parsed = parseKbOutput(String(error?.stdout ?? ''))
      if (parsed !== null) return parsed
      const detail = String(error?.stderr || error?.message || error).trim().slice(-800)
      throw new Error(`调用知识库内核失败：${detail}`)
    }
  }

  function parseKbOutput(stdout) {
    const lines = String(stdout ?? '').trim().split(/\r?\n/gu).filter((l) => l.trim() !== '')
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim()
      if (!line.startsWith('{')) continue
      try {
        return JSON.parse(line)
      } catch {
        // keep scanning upward
      }
    }
    return null
  }

  // --- GET/PUT /config ------------------------------------------------------
  const configRoute = {
    name: 'dsh-kb-distill-config',
    kind: 'exact',
    path: '/dsh-kb-distill/config',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method === 'GET') return sendJson(res, 200, publicConfig())
        if (req.method !== 'PUT' && req.method !== 'POST') return methodNotAllowed(res, 'GET, PUT')
        let body
        try {
          body = await readJsonBody(req)
        } catch (error) {
          return sendJson(res, error.status ?? 400, { error: String(error.message) })
        }
        const patch = {}
        for (const key of Object.keys(DEFAULT_CONFIG)) {
          if (Object.prototype.hasOwnProperty.call(body, key)) patch[key] = body[key]
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'provider') && typeof patch.provider !== 'string') {
          return sendJson(res, 400, { error: 'provider 必须是字符串' })
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'model') && typeof patch.model !== 'string') {
          return sendJson(res, 400, { error: 'model 必须是字符串' })
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'maxTokens') && !Number.isFinite(Number(patch.maxTokens))) {
          return sendJson(res, 400, { error: 'maxTokens 必须是数字' })
        }
        for (const key of ['outputDir', 'kbRoot', 'pythonPath', 'workbuddyDataDir', 'dshHome']) {
          if (Object.prototype.hasOwnProperty.call(patch, key) && typeof patch[key] !== 'string') {
            return sendJson(res, 400, { error: `${key} 必须是字符串` })
          }
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'vectorize') && typeof patch.vectorize !== 'boolean') {
          return sendJson(res, 400, { error: 'vectorize 必须是布尔值 true / false' })
        }
        const next = normalizeConfig({ ...config, ...patch }, config)
        try {
          config = saveConfig(next)
        } catch (error) {
          return sendJson(res, 500, { error: `无法保存配置：${error?.message ?? error}` })
        }
        return sendJson(res, 200, publicConfig())
      } catch (error) {
        log('[dsh-kb-distill] config route failed', error)
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  // --- GET /models ----------------------------------------------------------
  const modelsRoute = {
    name: 'dsh-kb-distill-models',
    kind: 'exact',
    path: '/dsh-kb-distill/models',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        const force = new URL(req.url ?? '/', 'http://localhost').searchParams.has('refresh')
        let data
        try {
          data = await catalog(force)
        } catch (error) {
          return sendJson(res, error?.status ?? 503, { error: String(error?.message ?? error) })
        }
        let effective = null
        if (config.provider !== '' && config.model !== '') {
          const group = data.groups.find((g) => g.provider === config.provider)
          const model = group?.models.find((m) => m.id === config.model)
          effective = {
            provider: config.provider,
            model: config.model,
            modelName: model?.name ?? config.model,
            configured: true,
            available: model !== undefined,
          }
        } else {
          const picked = pickDefaultRoute(data)
          effective = picked === null ? null : { ...picked, configured: false, available: true }
        }
        return sendJson(res, 200, {
          groups: data.groups,
          providers: data.providers,
          errors: data.errors,
          effective,
          limits: { maxTokens: { min: 512, max: 8192 }, answerChars: LIMITS.answerChars, questionChars: LIMITS.questionChars },
        })
      } catch (error) {
        log('[dsh-kb-distill] models route failed', error)
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  // --- POST /distill --------------------------------------------------------
  const distillRoute = {
    name: 'dsh-kb-distill-distill',
    kind: 'exact',
    path: '/dsh-kb-distill/distill',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        let body
        try {
          body = await readJsonBody(req)
        } catch (error) {
          return sendJson(res, error.status ?? 400, { error: String(error.message) })
        }
        const rawAnswer = normalizeAnswer(body.answer)
        if (rawAnswer.length < 10) return sendJson(res, 400, { error: '缺少 AI 原始回答（answer 至少 10 个字）' })
        const question = normalizeQuestion(body.question)
        const meta = normalizeMeta(body.meta)

        const llm = getLlm()
        if (!llm) return sendJson(res, 503, { error: '模型服务尚未就绪，请稍后再试' })

        let cat = null
        try {
          cat = await catalog(false)
        } catch (error) {
          return sendJson(res, error?.status ?? 503, { error: String(error?.message ?? error) })
        }

        let route
        try {
          route = await resolveRoute(llm, config, cat)
        } catch (error) {
          return sendJson(res, error?.status ?? 400, { error: String(error?.message ?? error) })
        }

        const prompt = buildDistillPrompt({ question, answer: rawAnswer, meta })
        const activeConfig = config

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        if (typeof res.flushHeaders === 'function') res.flushHeaders()

        let finished = false
        const frame = (payload) => {
          if (finished || res.writableEnded || res.destroyed) return
          res.write(`data: ${JSON.stringify(payload)}\n\n`)
        }
        frame({
          type: 'meta',
          provider: route.provider,
          model: route.model,
          modelName: route.modelName,
          auto: route.auto === true,
          mode: prompt.mode,
          promptVersion: PROMPT_VERSION,
        })

        const controller = new AbortController()
        let timedOut = false
        const timer = setTimeout(() => {
          timedOut = true
          try {
            controller.abort(new Error('timeout'))
          } catch {
            // ignore
          }
        }, DISTILL_TIMEOUT_MS)
        const onClose = () => {
          if (!finished) {
            try {
              controller.abort(new Error('client closed'))
            } catch {
              // ignore
            }
          }
        }
        res.on('close', onClose)

        let text = ''
        let usage = null
        let finishReason = null
        try {
          if (typeof llm.prepareCall !== 'function') {
            throw new Error('当前 DeepSeek Harness 版本不支持模型调用接口（缺少 llm.prepareCall）')
          }
          let call
          try {
            call = await llm.prepareCall(
              { provider: route.provider, model: route.model, maxTokens: activeConfig.maxTokens },
              controller.signal,
            )
          } catch (error) {
            throw new Error(describeModelError(error, route))
          }
          const options = {
            ...call.config,
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }] }],
            system: prompt.system,
            signal: controller.signal,
          }
          if (typeof call.stream !== 'function') {
            throw new Error('当前 DeepSeek Harness 的模型适配器不支持流式调用')
          }
          for await (const chunk of call.stream(options)) {
            if (chunk === null || typeof chunk !== 'object') continue
            if (chunk.type === 'text-delta') {
              if (typeof chunk.text === 'string' && chunk.text !== '') {
                text += chunk.text
                frame({ type: 'delta', text: chunk.text })
              }
            } else if (chunk.type === 'usage') {
              usage = chunk.usage ?? null
            } else if (chunk.type === 'finish') {
              finishReason = chunk.reason ?? null
            }
          }
        } catch (error) {
          clearTimeout(timer)
          res.removeListener('close', onClose)
          if (finished || res.writableEnded || res.destroyed) {
            finished = true
            return
          }
          let message
          if (timedOut) message = `整理超时（超过 ${Math.round(DISTILL_TIMEOUT_MS / 1000)} 秒），请重试或换一个更快的模型，或缩短回答内容。`
          else if (controller.signal.aborted) return
          else if (error?.message && /整理模型不可用|模型服务鉴权失败|连接模型服务失败|不支持模型调用接口|不支持流式调用/u.test(error.message)) message = error.message
          else message = `整理失败：${describeModelError(error, route)}`
          frame({ type: 'error', message, text: text === '' ? undefined : text })
          finished = true
          try {
            res.end()
          } catch {
            // ignore
          }
          return
        }
        clearTimeout(timer)
        res.removeListener('close', onClose)

        if (finished || res.writableEnded || res.destroyed) {
          finished = true
          return
        }
        const kind = finishReason?.kind ?? 'stop'
        if (kind === 'error' || kind === 'aborted') {
          const failure = finishReason?.failure?.message ?? `模型调用中断（${kind}）`
          if (!timedOut && !controller.signal.aborted) {
            frame({ type: 'error', message: describeModelError(new Error(failure), route), text: text === '' ? undefined : text })
          }
          finished = true
          try {
            res.end()
          } catch {
            // ignore
          }
          return
        }
        if (text.trim() === '') {
          const emptyReason = kind === 'max-tokens' ? '输出被截断且没有可显示的文字，请在插件设置里调大「最大输出长度」后重试。' : '模型没有返回任何文字，请重试或更换整理模型。'
          frame({ type: 'error', message: emptyReason })
          finished = true
          try {
            res.end()
          } catch {
            // ignore
          }
          return
        }
        frame({ type: 'done', finish: kind, usage: usage ?? undefined, text })
        finished = true
        res.end()
      } catch (error) {
        log('[dsh-kb-distill] distill route failed', error)
        if (!res.headersSent) sendJson(res, 500, { error: String(error?.message ?? error) })
        else if (!res.writableEnded) {
          try {
            res.end()
          } catch {
            // ignore
          }
        }
      }
    },
  }

  // --- Shared helpers for KB ingest / batch import ---------------------------

  /** Turn one generated Markdown note into a KB doc via kb_ops ingest. */
  async function ingestMarkdown({ markdown, title, category, docId, meta, vectorize, append, sourcePath, extraArgs = [] }) {
    const kbRoot = resolveKbRoot(config.kbRoot)
    if (kbRoot === '') return { ok: false, error: '未配置知识库根目录（kbRoot）' }
    const info = normalizeMeta(meta)
    const tmp = join(tmpdir(), `dkd-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.md`)
    writeFileSync(tmp, String(markdown ?? ''), 'utf8')
    try {
      const args = ['ingest', '--file', tmp]
      const cat = typeof category === 'string' ? category.trim() : ''
      const hasDocId = typeof docId === 'string' && docId.trim() !== ''
      if (cat !== '') args.push('--category', cat)
      if (hasDocId) args.push('--doc-id', docId.trim())
      if (!hasDocId && typeof title === 'string' && title.trim() !== '') args.push('--title', title.trim())
      if (info.source) args.push('--source', info.source)
      if (info.sessionId) args.push('--session-id', info.sessionId)
      if (info.cwd) args.push('--cwd', info.cwd)
      if (info.tags) args.push('--tags', info.tags)
      if (append) args.push('--append')
      if (typeof sourcePath === 'string' && sourcePath.trim() !== '') args.push('--source-path', sourcePath.trim())
      if (vectorize === false) args.push('--vector', 'off')
      else if (vectorize === true) args.push('--vector', 'on')
      args.push(...extraArgs)
      return await runKb(args, { timeout: 300000 })
    } finally {
      try {
        unlinkSync(tmp)
      } catch {
        // ignore
      }
    }
  }

  /**
   * Bottom-line fallback: write the distilled Markdown as a plain note into the
   * configured save directory. Never depends on Python, kb_ops or any vector DB.
   */
  function writePlainNote({ markdown, title, category, meta }) {
    const info = normalizeMeta(meta)
    const cat = sanitizeSegment(category || info.category || '收件箱', '收件箱')
    const noteTitle = typeof title === 'string' && title.trim() !== '' ? title.trim() : deriveTitle(markdown)
    const baseDir = resolveNotesDir(config.outputDir)
    const targetDir = join(baseDir, cat)
    const rel = relative(baseDir, targetDir)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('非法的分类目录')
    const doc = composeNote({ markdown, title: noteTitle, meta: info, category: cat })
    const baseName = sanitizeSegment(noteTitle, '未命名知识条目').replace(/\s+/gu, '-').slice(0, 60).replace(/[. ]+$/gu, '') || '未命名知识条目'
    mkdirSync(targetDir, { recursive: true })
    const filePath = uniqueNotePath(targetDir, baseName)
    const tmp = `${filePath}.${process.pid}.tmp`
    writeFileSync(tmp, doc, 'utf8')
    renameSync(tmp, filePath)
    return { path: filePath, dir: targetDir, filename: filePath.split(/[\\/]/u).pop(), bytes: Buffer.byteLength(doc), category: cat, title: noteTitle }
  }

  /** One non-streaming model completion, collecting the text stream. */
  async function completeText(llm, route, system, user, maxTokens, signal) {
    if (typeof llm?.prepareCall !== 'function') throw new Error('当前 DeepSeek Harness 不支持模型调用接口')
    const call = await llm.prepareCall({ provider: route.provider, model: route.model, maxTokens }, signal)
    if (typeof call.stream !== 'function') throw new Error('当前模型适配器不支持流式调用')
    let text = ''
    let finishReason = null
    for await (const chunk of call.stream({
      ...call.config,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      system,
      signal,
    })) {
      if (chunk === null || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      else if (chunk.type === 'finish') finishReason = chunk.reason ?? null
    }
    const kind = finishReason?.kind ?? 'stop'
    if (kind === 'error' || kind === 'aborted') {
      throw new Error(finishReason?.failure?.message ?? `模型调用中断（${kind}）`)
    }
    if (text.trim() === '') throw new Error('模型没有返回任何文字')
    return text
  }

  function sessionTurnsToInputs(turns) {
    const pairs = []
    let q = []
    let a = []
    for (const turn of Array.isArray(turns) ? turns : []) {
      const role = turn?.role
      const text = String(turn?.text ?? '').trim()
      if (text === '') continue
      if (role === 'user') {
        if (a.length > 0) {
          pairs.push({ q: q.join('\n\n'), a: a.join('\n\n') })
          q = []
          a = []
        }
        q.push(text)
      } else if (role === 'assistant') {
        a.push(text)
      }
    }
    if (a.length > 0) pairs.push({ q: q.join('\n\n'), a: a.join('\n\n') })
    if (pairs.length === 0) return []
    const MAX = 42000
    const groups = []
    let cur = []
    let size = 0
    for (const pair of pairs) {
      const len = pair.q.length + pair.a.length + 30
      if (cur.length > 0 && size + len > MAX) {
        groups.push(cur)
        cur = []
        size = 0
      }
      cur.push(pair)
      size += len
    }
    if (cur.length > 0) groups.push(cur)
    return groups.map((grp) => {
      if (grp.length === 1) return { question: grp[0].q, answer: grp[0].a }
      const body = grp
        .map((p, i) => `【用户 ${i + 1}】\n${p.q}\n\n【AI 回答 ${i + 1}】\n${p.a}`)
        .join('\n\n')
      return { question: `（多轮对话，共 ${grp.length} 轮；每轮的问题见原始内容中的【用户 N】标记）`, answer: body }
    })
  }

  function fileTextToInputs(text, title) {
    const src = String(text ?? '').trim()
    if (src === '') return []
    const MAX = 36000
    if (src.length <= MAX) return [{ question: '', answer: src }]
    const out = []
    let cur = ''
    for (const para of src.split(/\n\s*\n/gu)) {
      if (cur.length + para.length + 2 > MAX && cur.trim() !== '') {
        out.push({ question: '', answer: cur.trim() })
        cur = ''
      }
      cur = cur === '' ? para : `${cur}\n\n${para}`
    }
    if (cur.trim() !== '') out.push({ question: '', answer: cur.trim() })
    return out
  }

  const SOURCE_LABELS = Object.freeze({
    workbuddy: 'WorkBuddy 会话',
    dsh: 'DeepSeek Harness 会话',
    deepseek_web: 'DeepSeek 网页导出',
    deepseek_zip: 'DeepSeek 网页导出',
    files: '本地文件',
  })

  function cliSource(source) {
    if (source === 'deepseek_web' || source === 'deepseek_zip') return 'deepseek_zip'
    return source
  }

  // --- POST /save -----------------------------------------------------------
  // Default: write into the knowledge base via kb_ops ingest (doc → cards → vector sync).
  // `ingest: false` keeps the legacy behavior: plain note under outputDir/category.
  const saveRoute = {
    name: 'dsh-kb-distill-save',
    kind: 'exact',
    path: '/dsh-kb-distill/save',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        let body
        try {
          body = await readJsonBody(req, SAVE_BODY_BYTES)
        } catch (error) {
          return sendJson(res, error.status ?? 400, { error: String(error.message) })
        }
        const markdown = typeof body.markdown === 'string' ? body.markdown.trim() : ''
        if (markdown === '') return sendJson(res, 400, { error: '缺少要保存的内容（markdown）' })
        if (markdown.length > 1_500_000) return sendJson(res, 400, { error: '内容过长，无法保存' })

        const info = normalizeMeta(body.meta)
        const kbRoot = resolveKbRoot(config.kbRoot)
        const wantIngest = body.ingest !== false && kbRoot !== ''
        const title = typeof body.title === 'string' && body.title.trim() !== '' ? body.title.trim() : deriveTitle(markdown)
        const category = (typeof body.category === 'string' ? body.category.trim() : '') || info.category
        const vectorize = typeof body.vectorize === 'boolean' ? body.vectorize : config.vectorize
        let ingestError = ''

        if (wantIngest) {
          let result = null
          try {
            result = await ingestMarkdown({
              markdown,
              title,
              category,
              docId: body.docId,
              meta: info,
              vectorize,
              append: body.append === true,
            })
          } catch (error) {
            ingestError = String(error?.message ?? error)
          }
          if (result && result.ok !== false) {
            const abs = join(kbRoot, result.path || '')
            const warnings = Array.isArray(result.warnings) ? [...result.warnings] : []
            if (result.vector && typeof result.vector === 'object') {
              for (const [target, vecInfo] of Object.entries(result.vector)) {
                if (vecInfo && vecInfo.ok === false) {
                  warnings.push(`向量后端 ${target} 未同步（不影响文档已保存）：${vecInfo.error || '未知错误'}`)
                }
              }
            }
            return sendJson(res, 200, {
              ok: true,
              ingest: true,
              path: abs,
              relPath: result.path,
              filename: abs.split(/[\\/]/u).pop(),
              dir: dirname(abs),
              doc_id: result.doc_id,
              docId: result.doc_id,
              title: result.title,
              category: result.category,
              cards: result.cards,
              cards_mode: result.cards_mode,
              vectorized: result.vectorized,
              vector: result.vector,
              warnings,
              bytes: Buffer.byteLength(markdown),
            })
          }
          if (result && result.error && ingestError === '') ingestError = String(result.error)
          if (ingestError === '') ingestError = '入库失败'
        }

        // Bottom line: the distilled knowledge must always land on disk. If the
        // knowledge-base ingest is unavailable or fails for any reason (Python
        // missing, kb_ops error, corrupt vector config...), save a plain note
        // into the configured save directory instead of losing the content.
        try {
          const plain = writePlainNote({ markdown, title, category, meta: info })
          const warning = wantIngest
            ? `未能写入知识库（${ingestError}），已改为保存纯文本笔记；问题修复后可重新保存或手工移入知识库`
            : '未配置知识库或已关闭入库，已保存为纯文本笔记'
          return sendJson(res, 200, {
            ok: true,
            ingest: false,
            fallback: wantIngest,
            path: plain.path,
            filename: plain.filename,
            dir: plain.dir,
            bytes: plain.bytes,
            title: plain.title,
            category: plain.category,
            warning,
            warnings: wantIngest ? [warning] : [],
          })
        } catch (error) {
          log('[dsh-kb-distill] save fallback failed', error)
          return sendJson(res, 500, { error: `保存失败：${error?.message ?? error}`, detail: ingestError || undefined })
        }
      } catch (error) {
        log('[dsh-kb-distill] save route failed', error)
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  // --- GET /kb/tree ---------------------------------------------------------
  const kbTreeRoute = {
    name: 'dsh-kb-distill-kb-tree',
    kind: 'exact',
    path: '/dsh-kb-distill/kb/tree',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        const kbRoot = resolveKbRoot(config.kbRoot)
        if (kbRoot === '') return sendJson(res, 200, { ok: false, error: '未找到知识库根目录', categories: [] })
        let man = { topics: [] }
        try {
          man = JSON.parse(readFileSync(join(kbRoot, 'docs_manifest.json'), 'utf8'))
        } catch {
          // ignore: fall back to directory scan
        }
        const categories = []
        const seen = new Set()
        for (const topic of man.topics || []) {
          const cat = topic.category
          if (!cat) continue
          seen.add(cat)
          categories.push({
            name: cat,
            docs: (topic.docs || []).map((d) => ({ doc_id: d.doc_id, title: d.title, slug: d.slug, path: `kb/${cat}/${d.slug}.md` })),
          })
        }
        try {
          const { readdirSync } = await import('node:fs')
          for (const name of readdirSync(join(kbRoot, 'kb'), { withFileTypes: true })) {
            if (name.isDirectory() && !seen.has(name.name)) {
              categories.push({ name: name.name, docs: [] })
            }
          }
        } catch {
          // ignore
        }
        categories.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
        return sendJson(res, 200, { ok: true, kbRoot, categories })
      } catch (error) {
        log('[dsh-kb-distill] kb tree failed', error)
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  // --- POST /kb/category ----------------------------------------------------
  const kbCategoryRoute = {
    name: 'dsh-kb-distill-kb-category',
    kind: 'exact',
    path: '/dsh-kb-distill/kb/category',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        const body = await readJsonBody(req).catch(() => ({}))
        if (typeof body.name !== 'string' || body.name.trim() === '') return sendJson(res, 400, { error: '缺少分类名称 name' })
        const result = await runKb(['mkcat', '--name', body.name.trim()], { timeout: 60000 })
        return sendJson(res, result?.ok === false ? 400 : 200, result || { ok: false, error: '创建分类失败' })
      } catch (error) {
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  // --- POST /suggest --------------------------------------------------------
  const suggestRoute = {
    name: 'dsh-kb-distill-suggest',
    kind: 'exact',
    path: '/dsh-kb-distill/suggest',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        const body = await readJsonBody(req).catch(() => ({}))
        const text = typeof body.text === 'string' ? body.text.trim().slice(0, 3000) : ''
        if (text === '') return sendJson(res, 400, { error: '缺少 text' })
        const result = await runKb(['suggest', '--text', text, '--top', String(Math.min(10, Math.max(1, Number(body.top) || 3)))], { timeout: 120000 })
        return sendJson(res, 200, result || { ok: false, error: '分类推荐失败' })
      } catch (error) {
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  // --- POST /sync/run & GET /sync/report ------------------------------------
  const syncRunRoute = {
    name: 'dsh-kb-distill-sync-run',
    kind: 'exact',
    path: '/dsh-kb-distill/sync/run',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        const body = await readJsonBody(req).catch(() => ({}))
        const args = ['sync']
        if (body.dryRun === true) args.push('--dry-run')
        if (typeof body.doc === 'string' && body.doc.trim() !== '') args.push('--doc', body.doc.trim())
        const result = await runKb(args, { timeout: 300000 })
        return sendJson(res, 200, result || { ok: false, error: '同步失败' })
      } catch (error) {
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  const syncReportRoute = {
    name: 'dsh-kb-distill-sync-report',
    kind: 'exact',
    path: '/dsh-kb-distill/sync/report',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        const result = await runKb(['report'], { timeout: 60000 })
        if (result && typeof result === 'object') {
          result.vectorStore = describeVectorStore(resolveKbRoot(config.kbRoot))
          result.homeDir = homedir()
        }
        return sendJson(res, 200, result || { ok: false, error: '读取状态失败' })
      } catch (error) {
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  // --- POST /sources/scan ---------------------------------------------------
  const sourceScanRoute = {
    name: 'dsh-kb-distill-sources-scan',
    kind: 'exact',
    path: '/dsh-kb-distill/sources/scan',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        const body = await readJsonBody(req).catch(() => ({}))
        const source = String(body.source || '')
        if (!['workbuddy', 'dsh', 'deepseek_zip', 'deepseek_web', 'files'].includes(source)) {
          return sendJson(res, 400, { error: 'source 只能是 workbuddy / dsh / deepseek_zip / files' })
        }
        const args = ['scan', '--source', cliSource(source)]
        let root = typeof body.root === 'string' ? body.root.trim() : ''
        if (root === '' && source === 'workbuddy') root = resolveWbRoot(config.workbuddyDataDir)
        if (root === '' && source === 'dsh') root = resolveDshRoot(config.dshHome)
        if (root !== '') args.push('--root', root)
        if (typeof body.cwd === 'string' && body.cwd.trim() !== '') args.push('--cwd', body.cwd.trim())
        if (typeof body.since === 'string' && body.since.trim() !== '') args.push('--since', body.since.trim())
        if (body.reset === true) args.push('--reset')
        if (body.all === true) args.push('--all')
        if (Number(body.limit) > 0) args.push('--limit', String(Math.round(Number(body.limit))))
        const result = await runKb(args, { timeout: 180000 })
        return sendJson(res, 200, result || { ok: false, error: '扫描失败', items: [], count: 0 })
      } catch (error) {
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  // --- POST /sources/fetch --------------------------------------------------
  const sourceFetchRoute = {
    name: 'dsh-kb-distill-sources-fetch',
    kind: 'exact',
    path: '/dsh-kb-distill/sources/fetch',
    handler: async (req, res) => {
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        const body = await readJsonBody(req).catch(() => ({}))
        const source = String(body.source || '')
        if (!['workbuddy', 'dsh', 'deepseek_zip', 'deepseek_web', 'files'].includes(source)) {
          return sendJson(res, 400, { error: '不支持的 source' })
        }
        const args = ['fetch', '--source', cliSource(source)]
        if (source === 'files') {
          const p = typeof body.path === 'string' && body.path.trim() !== '' ? body.path.trim() : String(body.key || '').replace(/^files:/u, '')
          if (p === '') return sendJson(res, 400, { error: '缺少 path' })
          args.push('--path', p)
        } else {
          const key = typeof body.key === 'string' && body.key.trim() !== '' ? body.key.trim() : String(body.sessionId || '')
          if (key === '') return sendJson(res, 400, { error: '缺少 key' })
          args.push('--key', key)
        }
        const root = typeof body.root === 'string' ? body.root.trim() : ''
        if (root !== '') args.push('--root', root)
        if (body.all === true) args.push('--all')
        const result = await runKb(args, { timeout: 120000 })
        return sendJson(res, 200, result || { ok: false, error: '读取失败' })
      } catch (error) {
        return sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  }

  // --- POST /batch/run (SSE) ------------------------------------------------
  // items: [{key, source, root?, path?, all?}] ; streams progress + per-item results.
  const batchRunRoute = {
    name: 'dsh-kb-distill-batch-run',
    kind: 'exact',
    path: '/dsh-kb-distill/batch/run',
    handler: async (req, res) => {
      let finished = false
      const controller = new AbortController()
      const frame = (payload) => {
        if (finished || res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      try {
        if (!isTrustedRequest(req)) return sendJson(res, 403, { error: ROUTE_REFUSAL })
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        let body
        try {
          body = await readJsonBody(req, SAVE_BODY_BYTES)
        } catch (error) {
          return sendJson(res, error.status ?? 400, { error: String(error.message) })
        }
        const items = Array.isArray(body.items) ? body.items : []
        if (items.length === 0) return sendJson(res, 400, { error: '没有选中要整理的条目（items 为空）' })
        const kbRoot = resolveKbRoot(config.kbRoot)
        if (kbRoot === '') return sendJson(res, 503, { error: '未配置知识库根目录（kbRoot）' })
        const llm = getLlm()
        if (!llm) return sendJson(res, 503, { error: '模型服务尚未就绪，请稍后再试' })

        const batchConfig = {
          ...config,
          ...(typeof body.provider === 'string' && body.provider.trim() !== '' && typeof body.model === 'string' && body.model.trim() !== ''
            ? { provider: body.provider.trim(), model: body.model.trim() }
            : {}),
        }
        let cat
        try {
          cat = await catalog(false)
        } catch (error) {
          return sendJson(res, error?.status ?? 503, { error: String(error?.message ?? error) })
        }
        let route
        try {
          route = await resolveRoute(llm, batchConfig, cat)
        } catch (error) {
          return sendJson(res, error?.status ?? 400, { error: String(error?.message ?? error) })
        }

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        if (typeof res.flushHeaders === 'function') res.flushHeaders()
        res.on('close', () => {
          if (!finished) {
            try {
              controller.abort(new Error('client closed'))
            } catch {
              // ignore
            }
          }
        })
        frame({ type: 'meta', provider: route.provider, model: route.model, modelName: route.modelName, auto: route.auto === true, total: items.length })

        const fixedCat = typeof body.category === 'string' ? body.category.trim() : ''
        const fallbackCat = typeof body.fallbackCategory === 'string' && body.fallbackCategory.trim() !== '' ? body.fallbackCategory.trim() : '00-待分类'
        const threshold = Number.isFinite(Number(body.autoThreshold)) ? Number(body.autoThreshold) : 0.35
        const vectorize = typeof body.vectorize === 'boolean' ? body.vectorize : config.vectorize
        const maxTokens = Number.isFinite(Number(body.maxTokens)) ? clamp(Math.round(Number(body.maxTokens)), 512, 8192) : config.maxTokens
        const results = []
        let succeeded = 0
        let failed = 0

        for (let i = 0; i < items.length; i += 1) {
          if (controller.signal.aborted) break
          const it = items[i] && typeof items[i] === 'object' ? items[i] : {}
          const key = String(it.key || '')
          const src = String(it.source || key.split(':')[0] || '')
          if (it.source === 'files' && !it.path) it.path = key.replace(/^files:/u, '')
          frame({ type: 'progress', index: i, total: items.length, key, stage: 'fetch', message: '读取待整理内容…' })
          try {
            const fetchArgs = ['fetch', '--source', cliSource(src)]
            if (cliSource(src) === 'files') fetchArgs.push('--path', String(it.path || key.replace(/^files:/u, '')))
            else fetchArgs.push('--key', key)
            if (typeof it.root === 'string' && it.root !== '') fetchArgs.push('--root', it.root)
            if (it.all === true) fetchArgs.push('--all')
            const fetched = await runKb(fetchArgs, { timeout: 120000 })
            if (!fetched || fetched.ok === false) throw new Error(fetched?.error || '读取待整理内容失败')

            let inputs
            if (src === 'files') inputs = fileTextToInputs(fetched.text, fetched.title)
            else inputs = sessionTurnsToInputs(fetched.turns)
            if (inputs.length === 0) throw new Error('没有可整理的新内容（可能尚未产生 AI 回答）')

            let docId = typeof fetched.existing_doc_id === 'string' ? fetched.existing_doc_id : ''
            let category = fixedCat
            let totalCards = 0
            let lastRes = null
            let title = fetched.title || ''
            let path = ''
            const plainPaths = []
            for (let k = 0; k < inputs.length; k += 1) {
              if (controller.signal.aborted) break
              frame({
                type: 'progress', index: i, total: items.length, key, stage: 'distill',
                message: inputs.length > 1 ? `模型整理（${k + 1}/${inputs.length}）…` : '模型整理中…',
              })
              const prompt = buildDistillPrompt({
                question: inputs[k].question,
                answer: inputs[k].answer,
                meta: {
                  category: category || fetched.category_hint || '',
                  source: SOURCE_LABELS[src] || src,
                  date: fetched.date || '',
                  sessionId: fetched.session_id || '',
                  cwd: fetched.cwd || '',
                },
              })
              const md = await completeText(llm, route, prompt.system, prompt.user, maxTokens, controller.signal)
              const append = docId !== ''
              if (!append && category === '' && fixedCat === '') {
                try {
                  const sug = await runKb(['suggest', '--text', md.slice(0, 1500), '--top', '1'], { timeout: 90000 })
                  const top = sug?.ok && Array.isArray(sug.categories) ? sug.categories[0] : null
                  category = top && Number(top.score) >= threshold ? String(top.name) : fallbackCat
                } catch {
                  category = fallbackCat
                }
              }
              frame({ type: 'progress', index: i, total: items.length, key, stage: 'save', message: '写入知识库并入库…' })
              const extraArgs = []
              if (src !== 'files') {
                if (fetched.session_id) {
                  extraArgs.push('--session-json', JSON.stringify({
                    source: src,
                    session_id: fetched.session_id,
                    date: fetched.date || '',
                    title: fetched.title || '',
                    turns: fetched.total_turns || 0,
                    chars: fetched.chars || 0,
                    cwd: fetched.cwd || '',
                  }))
                }
                if (typeof fetched.turns_done === 'number') {
                  extraArgs.push('--turns-done', String((fetched.turns_done || 0) + (Array.isArray(fetched.turns) ? fetched.turns.length : 0)))
                  if (fetched.tail_hash) extraArgs.push('--tail-hash', String(fetched.tail_hash))
                }
              } else if (fetched.sha) {
                extraArgs.push('--file-sha', String(fetched.sha))
              }
              let resIngest = null
              let ingestErr = ''
              try {
                resIngest = await ingestMarkdown({
                  markdown: md,
                  title: undefined,
                  category: category || undefined,
                  docId: docId || undefined,
                  meta: {
                    source: src,
                    sessionId: fetched.session_id || '',
                    cwd: fetched.cwd || '',
                    category: category || '',
                  },
                  vectorize,
                  append,
                  sourcePath: src === 'files' ? (it.path || fetched.path || '') : undefined,
                  extraArgs,
                })
              } catch (error) {
                ingestErr = String(error?.message ?? error)
              }
              if (!resIngest || resIngest.ok === false) {
                // Never lose the distilled text: keep it as a plain note in the save directory.
                ingestErr = ingestErr || String(resIngest?.error || '入库失败')
                const plainCat = category || fetched.category_hint || fallbackCat
                const plain = writePlainNote({
                  markdown: md,
                  title: undefined,
                  category: plainCat,
                  meta: {
                    source: SOURCE_LABELS[src] || src,
                    date: fetched.date || '',
                    sessionId: fetched.session_id || '',
                    cwd: fetched.cwd || '',
                    category: plainCat,
                  },
                })
                plainPaths.push(plain.path)
                lastRes = { ok: true, fallback: true, cards: 0, doc_id: docId || '', title: title || plain.title, category: plainCat, vectorized: false }
                title = title || plain.title
                category = plainCat
                path = plain.path
                continue
              }
              lastRes = resIngest
              docId = resIngest.doc_id
              category = resIngest.category
              title = resIngest.title || title
              path = resIngest.path || path
              totalCards += Number(resIngest.cards) || 0
            }
            if (lastRes === null) throw new Error('未完成任何整理')
            succeeded += 1
            const itemResult = {
              type: 'item', index: i, total: items.length, ok: true, key,
              docId, title, category, path, cards: totalCards, chunks: inputs.length, vectorized: lastRes.vectorized === true,
              ...(plainPaths.length > 0 ? { fallback: true, plainPaths, warning: '部分内容未能入库，已另存为纯文本笔记' } : {}),
            }
            results.push(itemResult)
            frame(itemResult)
          } catch (error) {
            if (controller.signal.aborted) break
            failed += 1
            const itemResult = { type: 'item', index: i, total: items.length, ok: false, key, error: String(error?.message ?? error) }
            results.push(itemResult)
            frame(itemResult)
          }
        }
        if (!res.writableEnded && !res.destroyed) {
          frame({ type: 'done', ok: true, total: items.length, succeeded, failed, results })
          finished = true
          res.end()
        } else {
          finished = true
        }
      } catch (error) {
        log('[dsh-kb-distill] batch route failed', error)
        if (!res.headersSent) sendJson(res, 500, { error: String(error?.message ?? error) })
        else if (!res.writableEnded) {
          try {
            frame({ type: 'error', message: String(error?.message ?? error) })
            finished = true
            res.end()
          } catch {
            // ignore
          }
        }
      }
    },
  }

  return {
    routes: [configRoute, modelsRoute, distillRoute, saveRoute, kbTreeRoute, kbCategoryRoute, suggestRoute, syncRunRoute, syncReportRoute, sourceScanRoute, sourceFetchRoute, batchRunRoute],
    __internal: {
      getConfig: () => config,
      invalidateCatalog: () => {
        catalogCache = { at: 0, data: null }
      },
      runKb,
      ingestMarkdown,
      sessionTurnsToInputs,
      fileTextToInputs,
    },
  }
}

/**
 * Cordis plugin entry.
 */
export function apply(ctx, config = {}) {
  void config
  const getLlm = () => {
    try {
      return ctx.llm
    } catch {
      return undefined
    }
  }
  const { routes } = buildRoutes({ getLlm })
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scope) => {
      for (const route of routes) {
        try {
          scope.effect(() => scope.webServer.register(route), `dsh-kb-distill: ${route.name}`)
        } catch (error) {
          console.error(`[dsh-kb-distill] route ${route.name} skipped: ${error?.message ?? error}`)
        }
      }
    })
  }
}

export const __testing = {
  ROUTE_REFUSAL,
  normalizeConfig,
  loadConfig,
  saveConfig,
  defaultNotesDir,
  resolveNotesDir,
  sanitizeSegment,
  deriveTitle,
  composeNote,
  listAllModels,
  pickDefaultRoute,
  describeVectorStore,
  isTrustedRequest,
  LIMITS,
}
