// dsh-kb-distill — browser half (v0.2).
//
// Hand-written in the lazy-CJS bundle protocol (window.__ModuleLoader__.load
// with a factory returning cordis-plugin exports), so there is no build step.
// Only `react` is required (for the sidebar panel and the settings card).
window.__ModuleLoader__.load({
  id: 'dsh-kb-distill',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    // ======================================================================
    // Constants
    // ======================================================================
    var PKG_NAME = 'dsh-kb-distill'
    var TAB_ID = 'dsh-kb-distill'
    var ROUTE = '/dsh-kb-distill'
    var STYLE_ID = 'dsh-kb-distill-style'
    var PREFILL_EVENT = 'dkd-prefill'
    var CONFIG_EVENT = 'dkd-config-changed'
    var CAT_AUTO = '__auto__'
    var CAT_NEW = '__new__'
    var DEFAULT_CONFIG = {
      provider: '',
      model: '',
      maxTokens: 3000,
      outputDir: '',
      kbRoot: '',
      pythonPath: '',
      workbuddyDataDir: '',
      dshHome: '',
      vectorize: true,
    }

    var React = null
    try {
      React = require('react')
    } catch (error) {
      React = null
    }
    var h = React ? React.createElement : null
    var sidebarOpener = null

    // ======================================================================
    // Tiny utilities
    // ======================================================================
    function errorText(error) {
      if (error == null) return '未知错误'
      if (typeof error === 'string') return error
      return error.message ? String(error.message) : String(error)
    }

    function escapeHtml(text) {
      return String(text == null ? '' : text).replace(/[&<>"']/g, function (ch) {
        if (ch === '&') return '&amp;'
        if (ch === '<') return '&lt;'
        if (ch === '>') return '&gt;'
        if (ch === '"') return '&quot;'
        return '&#39;'
      })
    }

    function todayStr() {
      try {
        var d = new Date()
        var pad = function (n) { return (n < 10 ? '0' : '') + n }
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
      } catch (error) {
        return ''
      }
    }

    function copyText(text) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          void navigator.clipboard.writeText(text)
          return true
        }
      } catch (error) {
        // fall through
      }
      try {
        var area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.left = '-9999px'
        area.style.top = '0'
        document.body.appendChild(area)
        area.select()
        var ok = document.execCommand('copy')
        document.body.removeChild(area)
        return ok
      } catch (error) {
        return false
      }
    }

    function clamp(n, lo, hi) {
      return Math.max(lo, Math.min(hi, n))
    }

    function normalizeConfigClient(input, base) {
      var src = input && typeof input === 'object' ? input : {}
      var prev = base || DEFAULT_CONFIG
      var pick = function (key) {
        return Object.prototype.hasOwnProperty.call(src, key) ? src[key] : prev[key]
      }
      var provider = typeof pick('provider') === 'string' ? pick('provider') : ''
      var model = typeof pick('model') === 'string' ? pick('model') : ''
      if (provider === '' || model === '') {
        provider = ''
        model = ''
      }
      var tokens = Number(pick('maxTokens'))
      if (!isFinite(tokens)) tokens = DEFAULT_CONFIG.maxTokens
      var rawVec = pick('vectorize')
      var vectorize = !(rawVec === false || rawVec === 'false' || rawVec === 0 || rawVec === '0')
      var str = function (key) {
        var v = pick(key)
        return typeof v === 'string' ? v.trim() : ''
      }
      return {
        provider: provider,
        model: model,
        maxTokens: clamp(Math.round(tokens), 512, 8192),
        outputDir: str('outputDir'),
        kbRoot: str('kbRoot'),
        pythonPath: str('pythonPath'),
        workbuddyDataDir: str('workbuddyDataDir'),
        dshHome: str('dshHome'),
        vectorize: vectorize,
      }
    }

    // ======================================================================
    // Markdown (safe, dependency-free)
    // ======================================================================
    function inlineMd(text) {
      var s = escapeHtml(text)
      s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>')
      return s
    }

    function splitTableRow(line) {
      var t = line.trim()
      if (t.charAt(0) === '|') t = t.slice(1)
      if (t.charAt(t.length - 1) === '|') t = t.slice(0, -1)
      return t.split('|').map(function (c) { return c.trim() })
    }

    function renderMarkdown(md) {
      var lines = String(md == null ? '' : md).replace(/\r\n?/g, '\n').split('\n')
      var out = []
      var i = 0
      while (i < lines.length) {
        var line = lines[i]
        if (/^\s*$/.test(line)) { i++; continue }
        if (/^\s*```/.test(line)) {
          var code = []
          i++
          while (i < lines.length && !/^\s*```/.test(lines[i])) { code.push(lines[i]); i++ }
          i++
          out.push('<pre class="dkd-pre"><code>' + escapeHtml(code.join('\n')) + '</code></pre>')
          continue
        }
        var hm = line.match(/^\s*(#{1,4})\s+(.*)$/)
        if (hm) {
          var lvl = hm[1].length
          out.push('<h' + lvl + '>' + inlineMd(hm[2].replace(/\s+#+\s*$/, '')) + '</h' + lvl + '>')
          i++
          continue
        }
        if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) { out.push('<hr/>'); i++; continue }
        if (/^\s*>\s?/.test(line)) {
          var quote = []
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, '')); i++ }
          out.push('<blockquote>' + quote.map(inlineMd).join('<br/>') + '</blockquote>')
          continue
        }
        if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1]) && /-/.test(lines[i + 1])) {
          var headers = splitTableRow(line)
          i += 2
          var rows = []
          while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(splitTableRow(lines[i])); i++ }
          var html = '<table><thead><tr>' + headers.map(function (c) { return '<th>' + inlineMd(c) + '</th>' }).join('') + '</tr></thead><tbody>'
          rows.forEach(function (r) {
            html += '<tr>' + r.map(function (c) { return '<td>' + inlineMd(c) + '</td>' }).join('') + '</tr>'
          })
          out.push(html + '</tbody></table>')
          continue
        }
        var lm = line.match(/^\s*([-*+]|\d+[.)])\s+/)
        if (lm) {
          var ordered = /^\s*\d+[.)]\s+/.test(line)
          var items = []
          while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
            items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))
            i++
          }
          var tag = ordered ? 'ol' : 'ul'
          out.push('<' + tag + '>' + items.map(function (it) { return '<li>' + inlineMd(it) + '</li>' }).join('') + '</' + tag + '>')
          continue
        }
        var para = []
        while (i < lines.length && lines[i].trim() !== '' && !/^\s*(#{1,4}\s|>|[-*+]\s|\d+[.)]\s|```|\||---|\*\*\*|___)/.test(lines[i])) {
          para.push(lines[i])
          i++
        }
        if (para.length === 0) { para.push(lines[i]); i++ }
        out.push('<p>' + inlineMd(para.join(' ')) + '</p>')
      }
      return out.join('\n')
    }

    function deriveTitle(markdown) {
      var m = String(markdown || '').match(/^\s*#\s+(.+?)\s*#*\s*$/m)
      if (m && m[1].trim() !== '') return m[1].trim().slice(0, 120)
      return '知识笔记 ' + todayStr()
    }

    // ======================================================================
    // Host API client
    // ======================================================================
    function apiFetch(path, options) {
      var opts = Object.assign({ credentials: 'same-origin' }, options || {})
      return fetch(ROUTE + path, opts)
    }

    function getJson(path) {
      return apiFetch(path).then(function (res) {
        return res.json().catch(function () { return {} }).then(function (body) {
          if (!res.ok) throw new Error((body && body.error) || ('HTTP ' + res.status))
          return body
        })
      })
    }

    function putJson(path, payload) {
      return apiFetch(path, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }).then(function (res) {
        return res.json().catch(function () { return {} }).then(function (body) {
          if (!res.ok) throw new Error((body && body.error) || ('HTTP ' + res.status))
          return body
        })
      })
    }

    function postJson(path, payload) {
      return apiFetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }).then(function (res) {
        return res.json().catch(function () { return {} }).then(function (body) {
          if (!res.ok) throw new Error((body && body.error) || ('HTTP ' + res.status))
          return body
        })
      })
    }

    async function readSse(response, onEvent) {
      if (!response.body || typeof response.body.getReader !== 'function') {
        throw new Error('当前环境不支持流式读取')
      }
      var reader = response.body.getReader()
      var decoder = new TextDecoder()
      var buffer = ''
      while (true) {
        var step = await reader.read()
        if (step.done) break
        buffer += decoder.decode(step.value, { stream: true })
        var idx
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          var block = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          var payload = null
          var parts = block.split('\n')
          for (var i = 0; i < parts.length; i++) {
            var ln = parts[i]
            if (ln.indexOf('data:') === 0) {
              try { payload = JSON.parse(ln.slice(5).trim()) } catch (e) { payload = null }
            }
          }
          if (payload) onEvent(payload)
        }
      }
    }

    // ======================================================================
    // Styles
    // ======================================================================
    var CSS = [
      '.dkd-panel{display:flex;flex-direction:column;height:100%;min-height:0;font-size:13px;line-height:1.5;color:inherit}',
      '.dkd-head{display:flex;align-items:center;gap:8px;padding:11px 14px 9px;border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent)}',
      '.dkd-mark{display:inline-flex;width:22px;height:22px;align-items:center;justify-content:center;border-radius:6px;background:color-mix(in srgb,#4d6bfe 16%,transparent);color:#4d6bfe;font-size:12px;font-weight:700;flex:none}',
      '.dkd-title{font-weight:600;font-size:13.5px}',
      '.dkd-badge{margin-left:auto;font-size:11px;opacity:.62;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:52%}',
      '.dkd-scroll{flex:1;min-height:0;overflow:auto;padding:10px 14px 18px}',
      '.dkd-label{display:block;font-size:12px;font-weight:600;margin:9px 0 4px;opacity:.85}',
      '.dkd-input,.dkd-textarea{width:100%;box-sizing:border-box;border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:8px;padding:7px 9px;font:inherit;font-size:12.5px;line-height:1.5;background:color-mix(in srgb,currentColor 3%,transparent);color:inherit;resize:vertical;outline:none}',
      '.dkd-textarea{min-height:54px} .dkd-textarea--tall{min-height:128px}',
      '.dkd-input:focus,.dkd-textarea:focus{border-color:color-mix(in srgb,#4d6bfe 62%,currentColor)}',
      '.dkd-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.dkd-grid2{display:grid;grid-template-columns:1fr 1fr;gap:6px 8px;margin-top:6px}',
      '.dkd-meta-toggle{background:none;border:none;color:inherit;opacity:.68;font-size:11.5px;cursor:pointer;padding:5px 0 0}',
      '.dkd-btn{display:inline-flex;align-items:center;gap:5px;border:none;border-radius:8px;padding:7px 12px;font-size:12.5px;font-weight:600;cursor:pointer;background:#4d6bfe;color:#fff;line-height:1.2}',
      '.dkd-btn:disabled{opacity:.45;cursor:default}',
      '.dkd-btn-ghost{background:transparent;border:1px solid color-mix(in srgb,currentColor 18%,transparent);color:inherit;font-weight:500}',
      '.dkd-btn-sm{padding:3px 8px;font-size:11.5px;border-radius:6px;font-weight:500}',
      '.dkd-grow{flex:1}',
      '.dkd-seg{display:inline-flex;border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:8px;overflow:hidden}',
      '.dkd-seg button{background:transparent;border:none;padding:4px 10px;font-size:12px;color:inherit;cursor:pointer;opacity:.72}',
      '.dkd-seg button.is-active{background:color-mix(in srgb,#4d6bfe 16%,transparent);opacity:1;font-weight:600}',
      '.dkd-seg button:disabled{opacity:.4;cursor:default}',
      '.dkd-hint{font-size:11.5px;opacity:.62;line-height:1.55;margin-top:6px}',
      '.dkd-result{margin-top:12px;border-top:1px dashed color-mix(in srgb,currentColor 16%,transparent);padding-top:9px}',
      '.dkd-result-bar{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:6px}',
      '.dkd-state{font-size:11.5px;opacity:.65}',
      '.dkd-md{font-size:12.8px;line-height:1.68;word-break:break-word}',
      '.dkd-md>*:first-child{margin-top:0}',
      '.dkd-md h1{font-size:16px;margin:6px 0 6px} .dkd-md h2{font-size:14.5px;margin:12px 0 5px} .dkd-md h3{font-size:13.2px;margin:10px 0 4px} .dkd-md h4{font-size:12.8px;margin:8px 0 3px}',
      '.dkd-md p{margin:5px 0} .dkd-md ul,.dkd-md ol{margin:4px 0;padding-left:20px} .dkd-md li{margin:2px 0}',
      '.dkd-md blockquote{margin:6px 0;padding:5px 10px;border-left:3px solid #4d6bfe;background:color-mix(in srgb,#4d6bfe 7%,transparent);border-radius:0 6px 6px 0}',
      '.dkd-md code{padding:1px 4px;border-radius:4px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;background:color-mix(in srgb,currentColor 8%,transparent)}',
      '.dkd-md .dkd-pre{background:color-mix(in srgb,currentColor 7%,transparent);padding:8px 10px;border-radius:8px;overflow:auto;font-size:12px}',
      '.dkd-md .dkd-pre code{background:transparent;padding:0}',
      '.dkd-md table{border-collapse:collapse;width:100%;font-size:12px;margin:6px 0;display:block;overflow-x:auto}',
      '.dkd-md th,.dkd-md td{border:1px solid color-mix(in srgb,currentColor 16%,transparent);padding:4px 7px;text-align:left;vertical-align:top}',
      '.dkd-md th{background:color-mix(in srgb,currentColor 5%,transparent);font-weight:600}',
      '.dkd-md hr{border:none;border-top:1px solid color-mix(in srgb,currentColor 14%,transparent);margin:10px 0}',
      '.dkd-md a{color:#4d6bfe}',
      '.dkd-caret{display:inline-block;width:7px;height:13px;margin-left:2px;background:currentColor;opacity:.65;vertical-align:-2px;animation:dkd-blink 1s steps(2,start) infinite}',
      ' @keyframes dkd-blink{to{visibility:hidden}}',
      '.dkd-error{margin-top:6px;padding:6px 9px;border-radius:7px;font-size:12px;line-height:1.55;color:#c62828;background:color-mix(in srgb,#c62828 9%,transparent);border:1px solid color-mix(in srgb,#c62828 32%,transparent);word-break:break-word}',
      '.dkd-saved{margin-top:6px;padding:6px 9px;border-radius:7px;font-size:11.8px;line-height:1.55;background:color-mix(in srgb,#16a34a 10%,transparent);border:1px solid color-mix(in srgb,#16a34a 35%,transparent);word-break:break-all}',
      '.dkd-empty{padding:6px 2px 2px}',
      '.dkd-empty-title{font-weight:600;font-size:13px;margin-bottom:5px}',
      '.dkd-empty ol{margin:6px 0 0;padding-left:19px;font-size:12px;opacity:.8;line-height:1.7}',
      '.dkd-foot{display:flex;gap:8px;flex-wrap:wrap;padding:7px 14px;border-top:1px solid color-mix(in srgb,currentColor 10%,transparent);font-size:11.3px;opacity:.68;word-break:break-all}',
      '.dkd-card{border:1px solid color-mix(in srgb,currentColor 12%,transparent);border-radius:12px;padding:12px 14px;margin:8px 0;font-size:12.8px;line-height:1.55}',
      '.dkd-card-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}',
      '.dkd-card-title{font-weight:600;font-size:13px}',
      '.dkd-card-sub{font-size:11.5px;opacity:.65;margin-top:1px}',
      '.dkd-save-state{margin-left:auto;font-size:11.5px;opacity:.65}',
      '.dkd-save-state.is-error{color:#c62828;opacity:1}',
      '.dkd-note{font-size:11.8px;opacity:.75;margin:6px 0;line-height:1.55}',
      '.dkd-note--warn{color:#b45309;opacity:1}',
      '.dkd-restart-tip{margin:0 0 8px;padding:7px 10px;border-radius:8px;font-size:12px;line-height:1.55;color:#b45309;background:color-mix(in srgb,#b45309 8%,transparent);border:1px solid color-mix(in srgb,#b45309 26%,transparent)}',
      '.dkd-rowline{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-top:1px solid color-mix(in srgb,currentColor 8%,transparent)}',
      '.dkd-rowline-main{flex:1;min-width:0} .dkd-rowline-title{font-weight:600;font-size:12.5px} .dkd-rowline-desc{font-size:11.5px;opacity:.66;margin-top:1px;line-height:1.5;word-break:break-all}',
      '.dkd-rowline-ctl{flex:none;max-width:56%}',
      '.dkd-select{max-width:220px;border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:7px;padding:4px 6px;font-size:12px;background:color-mix(in srgb,currentColor 3%,transparent);color:inherit}',
      '.dkd-select option{color:#1f2328;background:#fff}',
      '.dkd-check{display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;user-select:none}',
      '.dkd-check input{margin:0}',
      '.dkd-divider{display:flex;align-items:center;gap:8px;margin:16px 0 4px;font-size:12px;font-weight:600;opacity:.82}',
      '.dkd-divider:before,.dkd-divider:after{content:"";flex:1;height:1px;background:color-mix(in srgb,currentColor 12%,transparent)}',
      '.dkd-itemlist{display:flex;flex-direction:column;gap:4px;margin-top:6px;max-height:260px;overflow:auto}',
      '.dkd-item{display:flex;gap:7px;align-items:flex-start;padding:6px 8px;border:1px solid color-mix(in srgb,currentColor 11%,transparent);border-radius:8px;cursor:pointer}',
      '.dkd-item.is-on{border-color:color-mix(in srgb,#4d6bfe 48%,transparent);background:color-mix(in srgb,#4d6bfe 5%,transparent)}',
      '.dkd-item-main{flex:1;min-width:0}',
      '.dkd-item-title{font-size:12.3px;font-weight:600;word-break:break-word}',
      '.dkd-item-meta{font-size:11px;opacity:.66;margin-top:1px;line-height:1.45;word-break:break-all}',
      '.dkd-chip{display:inline-flex;align-items:center;gap:4px;border:1px solid color-mix(in srgb,currentColor 16%,transparent);background:transparent;border-radius:999px;padding:2px 8px;font-size:11.2px;color:inherit;cursor:pointer;margin:4px 4px 0 0}',
      '.dkd-chip:hover{border-color:color-mix(in srgb,#4d6bfe 55%,transparent);color:#4d6bfe}',
      '.dkd-log{margin-top:6px;padding:6px 8px;border-radius:7px;font-size:11.5px;line-height:1.6;background:color-mix(in srgb,currentColor 4%,transparent);border:1px dashed color-mix(in srgb,currentColor 14%,transparent);max-height:180px;overflow:auto;word-break:break-word}',
      '.dkd-kv{display:grid;grid-template-columns:auto 1fr;gap:3px 10px;font-size:11.8px;line-height:1.55;margin:6px 0 0}',
      '.dkd-kv dt{opacity:.62} .dkd-kv dd{margin:0;word-break:break-all}',
      '.dkd-kv dd.dkd-path{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:11px;user-select:text;line-height:1.5}',
      '.dkd-inline{display:flex;gap:6px;align-items:center;margin-top:6px}',
      '.dkd-mt{margin-top:6px}',
      '.dkd-ok{color:#15803d} .dkd-bad{color:#c62828}',
    ].join('\n')

    function installStyles() {
      try {
        if (typeof document === 'undefined') return
        if (document.getElementById(STYLE_ID)) return
        var style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = CSS
        var host = document.head || document.documentElement
        if (host) host.appendChild(style)
      } catch (error) {
        console.warn('[dsh-kb-distill] styles skipped:', errorText(error))
      }
    }

    // ======================================================================
    // Small shared components
    // ======================================================================
    function SegControl(props) {
      var options = props.options || []
      return h('div', { className: 'dkd-seg', role: 'group', 'aria-label': props.label || '' },
        options.map(function (opt) {
          var active = props.value === opt.value
          return h('button', {
            key: opt.value,
            type: 'button',
            className: active ? 'is-active' : '',
            title: opt.title || opt.label,
            disabled: !!props.disabled,
            'aria-pressed': active,
            onClick: function () { if (!props.disabled && !active) props.onChange(opt.value) },
          }, opt.label)
        }))
    }

    function effectiveModelText(snap) {
      var eff = snap.models && snap.models.effective
      if (eff) return (eff.modelName || eff.model) + (eff.configured === false ? '（自动）' : '')
      if (snap.config && snap.config.provider && snap.config.model) return snap.config.model
      return '自动选择'
    }

    // Human-readable "where the data actually goes" text for vector backends.
    function vectorPathText(store, home) {
      if (!store || !Array.isArray(store.backends) || store.backends.length === 0) {
        return '未配置（默认 Chroma：vector_db/chroma）'
      }
      return store.backends.map(function (b) {
        var where = b.path
          ? displayPath(b.path, home) + (b.exists === false ? '（尚未生成）' : '')
          : (b.url || '未配置路径')
        var extra = []
        if (b.collection) extra.push('集合 ' + b.collection)
        if (b.type) extra.push(b.type)
        if (b.inTargets === false) extra.push('未启用')
        return (b.name || '?') + '：' + where + (extra.length ? '（' + extra.join('，') + '）' : '')
      }).join('；')
    }

    // Abbreviate the OS user home folder as "~" so the UI never shows the
    // local account name; on other machines it naturally resolves to theirs.
    function displayPath(p, home) {
      if (!p) return ''
      var s = String(p)
      if (!home) return s
      var h = String(home).replace(/[\\/]+$/u, '')
      if (!h) return s
      var lower = s.toLowerCase()
      var hLower = h.toLowerCase()
      if (lower === hLower) return '~'
      if (lower.indexOf(hLower + '\\') === 0 || lower.indexOf(hLower + '/') === 0) {
        return '~' + s.slice(h.length)
      }
      return s
    }

    function joinPath(root, child) {
      if (!root) return ''
      return String(root).replace(/[\\/]+$/u, '') + '/' + child
    }

    // ======================================================================
    // Sync & vector status panel
    // ======================================================================
    function SyncPanel() {
      var useState = React.useState
      var effect = React.useEffect
      var reportPair = useState(null)
      var report = reportPair[0]
      var setReport = reportPair[1]
      var busyPair = useState('')
      var busy = busyPair[0]
      var setBusy = busyPair[1]
      var actionPair = useState(null)
      var action = actionPair[0]
      var setAction = actionPair[1]
      var msgPair = useState(null)
      var msg = msgPair[0]
      var setMsg = msgPair[1]

      function loadReport() {
        return getJson('/sync/report').then(function (body) {
          setReport(body)
        }).catch(function (error) {
          setMsg({ status: 'error', text: '读取同步状态失败：' + errorText(error) })
        })
      }

      effect(function () { void loadReport() }, [])

      function runSync(dryRun) {
        if (busy) return
        setBusy(dryRun ? 'dry' : 'run')
        setMsg(null)
        setAction(null)
        postJson('/sync/run', { dryRun: !!dryRun }).then(function (body) {
          if (!body || body.ok === false) throw new Error((body && body.error) || '同步失败')
          setAction({ dryRun: !!dryRun, body: body })
          if (!dryRun) return loadReport()
          return undefined
        }).catch(function (error) {
          setMsg({ status: 'error', text: errorText(error) })
        }).then(function () {
          setBusy('')
        })
      }

      var docs = (report && report.docs) || {}
      var vec = (report && report.vector) || {}
      var sync = (report && report.sync) || {}
      var backends = Array.isArray(vec.backends) ? vec.backends : []
      var imp = (report && report.import) || {}

      return h('div', { className: 'dkd-card', 'data-dkd-sync': '' },
        h('div', { className: 'dkd-card-head' },
          h('span', { className: 'dkd-mark' }, '库'),
          h('div', { className: 'dkd-rowline-main' },
            h('div', { className: 'dkd-card-title' }, '知识库同步与向量状态'),
            h('div', { className: 'dkd-card-sub' }, '手动放入的文档、插件写入的文档都会按文件 sha 自动切卡并同步向量；可先检查差异再同步。'))),
        report
          ? h('dl', { className: 'dkd-kv' },
              h('dt', null, '文档 / 卡片'), h('dd', null, (docs.manifest_docs || 0) + ' 篇文档 · ' + (docs.topics || 0) + ' 个分类 · ' + (docs.cards || 0) + ' 张卡片'),
              h('dt', null, '知识库目录'), h('dd', { className: 'dkd-path' }, displayPath(report.hub, report.homeDir) || '未知'),
              h('dt', null, '向量库目录'), h('dd', { className: 'dkd-path' }, vectorPathText(report.vectorStore, report.homeDir)),
              h('dt', null, '同步跟踪'), h('dd', null, '跟踪 ' + (sync.tracked_docs || 0) + ' 篇文档'),
              h('dt', null, '向量后端'), h('dd', null, (vec.default || '未配置') + '（目标：' + ((vec.targets || []).join(', ') || '无') + '）'),
              h('dt', null, '后端状态'), h('dd', null, backends.length === 0 ? '未配置' : backends.map(function (b) {
                var okHealth = b.health && b.health.ok
                return (b.name || '?') + '[' + (b.type || '?') + ']：' + (okHealth ? '正常' : '异常' + (b.health && b.health.error ? '（' + b.health.error + '）' : ''))
              }).join('；')),
              h('dt', null, '导入检查点'), h('dd', null, Object.keys(imp).length === 0 ? '暂无' : Object.keys(imp).map(function (k) {
                var v = imp[k] || {}
                return k + '：' + (typeof v.tracked_sessions === 'number' ? v.tracked_sessions + ' 个会话' : (v.tracked_files || 0) + ' 个文件')
              }).join('；')),
              Array.isArray(vec.errors) && vec.errors.length
                ? h('dt', null, '配置问题') : null,
              Array.isArray(vec.errors) && vec.errors.length
                ? h('dd', null, h('span', { className: 'dkd-bad' }, vec.errors.join('；'))) : null)
          : h('div', { className: 'dkd-hint' }, '正在读取状态…'),
        msg && msg.status === 'error' ? h('div', { className: 'dkd-error' }, msg.text) : null,
        action
          ? h('div', { className: 'dkd-log' },
              (action.dryRun ? '差异检查（未写入）：' : '同步完成：') +
              '新增 ' + ((action.body.added || []).length) + ' · 更新 ' + ((action.body.updated || []).length) +
              ' · 删除 ' + ((action.body.removed || []).length) + ' · 未变化 ' + (action.body.unchanged || 0) +
              ((action.body.vector_errors || []).length ? ' · 向量错误 ' + action.body.vector_errors.length + ' 条' : '') +
              (action.dryRun ? '' : '\n已重新生成 catalog 与 INDEX（有变化时）。'))
          : null,
        h('div', { className: 'dkd-row', style: { marginTop: '8px' } },
          h('span', { className: 'dkd-grow' }),
          h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', disabled: !!busy, onClick: function () { void loadReport() } }, '重新读取状态'),
          h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', disabled: !!busy, onClick: function () { runSync(true) } }, busy === 'dry' ? '检查中…' : '检查差异'),
          h('button', { type: 'button', className: 'dkd-btn dkd-btn-sm', disabled: !!busy, onClick: function () { runSync(false) } }, busy === 'run' ? '同步中…' : '立即同步')))
    }

    // ======================================================================
    // Sidebar panel: single-doc distill + KB save + batch import
    // ======================================================================
    function SidebarPanel() {
      var useState = React.useState
      var effect = React.useEffect
      var ref = React.useRef

      var configPair = useState(null)
      var config = configPair[0]
      var setConfig = configPair[1]
      var modelsPair = useState(null)
      var models = modelsPair[0]
      var setModels = modelsPair[1]
      var envPair = useState({ path: '', outDir: '', homeDir: '', kbRoot: '', kbReady: false, kbDocsDir: '', kbCardsDir: '', vector: null, python: '', wbDir: '', dshDir: '' })
      var env = envPair[0]
      var setEnv = envPair[1]
      var connPair = useState('')
      var connError = connPair[0]
      var setConnError = connPair[1]
      var treePair = useState([])
      var categories = treePair[0]
      var setCategories = treePair[1]

      var questionPair = useState('')
      var question = questionPair[0]
      var setQuestion = questionPair[1]
      var answerPair = useState('')
      var answer = answerPair[0]
      var setAnswer = answerPair[1]
      var categoryPair = useState(CAT_AUTO)
      var category = categoryPair[0]
      var setCategory = categoryPair[1]
      var docIdPair = useState('')
      var docId = docIdPair[0]
      var setDocId = docIdPair[1]
      var titlePair = useState('')
      var title = titlePair[0]
      var setTitle = titlePair[1]
      var vectorizePair = useState(true)
      var vectorize = vectorizePair[0]
      var setVectorize = vectorizePair[1]

      var newCatPair = useState('')
      var newCat = newCatPair[0]
      var setNewCat = newCatPair[1]
      var catBusyPair = useState(false)
      var catBusy = catBusyPair[0]
      var setCatBusy = catBusyPair[1]
      var catMsgPair = useState('')
      var catMsg = catMsgPair[0]
      var setCatMsg = catMsgPair[1]

      var sourcePair = useState('AI 对话')
      var source = sourcePair[0]
      var setSource = sourcePair[1]
      var datePair = useState(todayStr())
      var date = datePair[0]
      var setDate = datePair[1]
      var sessionPair = useState('')
      var sessionId = sessionPair[0]
      var setSessionId = sessionPair[1]
      var cwdPair = useState('')
      var cwd = cwdPair[0]
      var setCwd = cwdPair[1]
      var tagsPair = useState('')
      var tags = tagsPair[0]
      var setTags = tagsPair[1]
      var showMetaPair = useState(false)
      var showMeta = showMetaPair[0]
      var setShowMeta = showMetaPair[1]

      var resultPair = useState({ status: 'idle', text: '', error: '', model: '' })
      var result = resultPair[0]
      var setResult = resultPair[1]
      var savedPair = useState(null)
      var saved = savedPair[0]
      var setSaved = savedPair[1]
      var copiedPair = useState(false)
      var copied = copiedPair[0]
      var setCopied = copiedPair[1]
      var abortRef = ref(null)

      var suggestListPair = useState([])
      var suggestList = suggestListPair[0]
      var setSuggestList = suggestListPair[1]
      var suggestBusyPair = useState(false)
      var suggestBusy = suggestBusyPair[0]
      var setSuggestBusy = suggestBusyPair[1]
      var suggestMsgPair = useState('')
      var suggestMsg = suggestMsgPair[0]
      var setSuggestMsg = suggestMsgPair[1]

      // Batch import state
      var batchSourcePair = useState('workbuddy')
      var batchSource = batchSourcePair[0]
      var setBatchSource = batchSourcePair[1]
      var batchRootPair = useState('')
      var batchRoot = batchRootPair[0]
      var setBatchRoot = batchRootPair[1]
      var batchItemsPair = useState([])
      var batchItems = batchItemsPair[0]
      var setBatchItems = batchItemsPair[1]
      var selectedPair = useState({})
      var selected = selectedPair[0]
      var setSelected = selectedPair[1]
      var batchCatPair = useState(CAT_AUTO)
      var batchCat = batchCatPair[0]
      var setBatchCat = batchCatPair[1]
      var batchVecPair = useState(true)
      var batchVec = batchVecPair[0]
      var setBatchVec = batchVecPair[1]
      var batchResetPair = useState(false)
      var batchReset = batchResetPair[0]
      var setBatchReset = batchResetPair[1]
      var batchScanningPair = useState(false)
      var batchScanning = batchScanningPair[0]
      var setBatchScanning = batchScanningPair[1]
      var batchRunningPair = useState(false)
      var batchRunning = batchRunningPair[0]
      var setBatchRunning = batchRunningPair[1]
      var batchMsgPair = useState('')
      var batchMsg = batchMsgPair[0]
      var setBatchMsg = batchMsgPair[1]
      var batchProgressPair = useState(null)
      var batchProgress = batchProgressPair[0]
      var setBatchProgress = batchProgressPair[1]
      var batchResultsPair = useState([])
      var batchResults = batchResultsPair[0]
      var setBatchResults = batchResultsPair[1]
      var batchDonePair = useState(null)
      var batchDone = batchDonePair[0]
      var setBatchDone = batchDonePair[1]
      var batchModelPair = useState('')
      var batchModel = batchModelPair[0]
      var setBatchModel = batchModelPair[1]
      var batchAbortRef = ref(null)

      function refreshConfig() {
        return getJson('/config').then(function (body) {
          var cfg = normalizeConfigClient(body && body.config)
          setConfig(cfg)
          setVectorize(cfg.vectorize)
          setBatchVec(cfg.vectorize)
          setEnv({
            path: (body && body.path) || '',
            outDir: (body && body.effectiveOutputDir) || '',
            homeDir: (body && body.homeDir) || '',
            kbRoot: (body && body.effectiveKbRoot) || '',
            kbReady: !!(body && body.kbReady),
            kbDocsDir: (body && body.kbDocsDir) || '',
            kbCardsDir: (body && body.kbCardsDir) || '',
            vector: (body && body.vector) || null,
            python: (body && body.effectivePython) || '',
            wbDir: (body && body.effectiveWorkbuddyDir) || '',
            dshDir: (body && body.effectiveDshDir) || '',
          })
          setConnError('')
        }).catch(function (error) {
          setConfig(normalizeConfigClient(null))
          setConnError('无法连接插件服务（' + errorText(error) + '）。刚安装或更新插件后需要完全退出 DeepSeek Harness（含系统托盘）再重新打开，只刷新页面不生效。')
        })
      }

      function refreshModels() {
        return getJson('/models').then(function (body) {
          setModels(body)
        }).catch(function () {
          setModels(null)
        })
      }

      function refreshTree() {
        return getJson('/kb/tree').then(function (body) {
          if (body && body.ok !== false && Array.isArray(body.categories)) setCategories(body.categories)
        }).catch(function () {
          // keep previous list
        })
      }

      effect(function () {
        void refreshConfig()
        void refreshModels()
        void refreshTree()
        var onPrefill = function (ev) {
          var d = (ev && ev.detail) || {}
          if (typeof d.answer === 'string' && d.answer.trim() !== '') setAnswer(d.answer)
          if (typeof d.question === 'string' && d.question.trim() !== '') setQuestion(d.question)
          if (typeof d.category === 'string' && d.category.trim() !== '') { setCategory(d.category.trim()); setDocId('') }
          if (typeof d.source === 'string' && d.source.trim() !== '') setSource(d.source)
          if (typeof d.date === 'string' && d.date.trim() !== '') setDate(d.date)
          if (typeof d.sessionId === 'string' && d.sessionId.trim() !== '') setSessionId(d.sessionId)
          if (typeof d.cwd === 'string' && d.cwd.trim() !== '') setCwd(d.cwd)
          if (typeof d.tags === 'string' && d.tags.trim() !== '') setTags(d.tags)
        }
        var onConfig = function () { void refreshConfig(); void refreshModels(); void refreshTree() }
        try {
          window.addEventListener(PREFILL_EVENT, onPrefill)
          window.addEventListener(CONFIG_EVENT, onConfig)
        } catch (error) { /* ignore */ }
        return function () {
          try {
            window.removeEventListener(PREFILL_EVENT, onPrefill)
            window.removeEventListener(CONFIG_EVENT, onConfig)
          } catch (error) { /* ignore */ }
        }
      }, [])

      effect(function () {
        if (!copied) return undefined
        var timer = setTimeout(function () { setCopied(false) }, 1400)
        return function () { clearTimeout(timer) }
      }, [copied])

      var streaming = result.status === 'streaming'
      var saving = !!(saved && saved.status === 'saving')

      var selectedCat = null
      for (var ci = 0; ci < categories.length; ci++) {
        if (categories[ci].name === category) { selectedCat = categories[ci]; break }
      }
      var catDocs = selectedCat && Array.isArray(selectedCat.docs) ? selectedCat.docs : []

      function createCategory() {
        var name = newCat.trim()
        if (name === '' || catBusy) return
        setCatBusy(true)
        setCatMsg('')
        postJson('/kb/category', { name: name }).then(function (body) {
          if (!body || body.ok === false) throw new Error((body && body.error) || '创建分类失败')
          setNewCat('')
          setCatBusy(false)
          setCategory(body.category || name)
          setDocId('')
          setCatMsg('已创建：' + (body.category || name))
          return refreshTree()
        }).catch(function (error) {
          setCatBusy(false)
          setCatMsg(errorText(error))
        })
      }

      function suggestCategory() {
        var text = (result.text || answer || '').trim()
        if (text === '') { setSuggestMsg('请先粘贴回答或完成整理，再推荐分类'); return }
        if (suggestBusy) return
        setSuggestBusy(true)
        setSuggestMsg('')
        setSuggestList([])
        postJson('/suggest', { text: text.slice(0, 3000), top: 3 }).then(function (body) {
          if (!body || body.ok === false) throw new Error((body && body.error) || '推荐分类失败')
          var list = Array.isArray(body.categories) ? body.categories : []
          setSuggestList(list)
          setSuggestBusy(false)
          if (list.length === 0) setSuggestMsg('没有匹配到相近分类，将落入 00-待分类')
        }).catch(function (error) {
          setSuggestBusy(false)
          setSuggestMsg(errorText(error))
        })
      }

      function resolveSaveCategory(text) {
        if (category !== CAT_AUTO) return Promise.resolve(category)
        return postJson('/suggest', { text: String(text).slice(0, 1500), top: 1 }).then(function (body) {
          var top = body && body.ok && Array.isArray(body.categories) ? body.categories[0] : null
          if (top && Number(top.score) >= 0.35) {
            setCategory(String(top.name))
            return String(top.name)
          }
          return ''
        }).catch(function () { return '' })
      }

      function runDistill() {
        if (streaming) return
        var trimmedAnswer = answer.trim()
        if (trimmedAnswer.length < 10) {
          setResult({ status: 'error', text: '', error: '请先粘贴 AI 原始回答（至少 10 个字），或在对话中划选一段回答后点击「沉淀为知识」。', model: '' })
          return
        }
        setSaved(null)
        setCopied(false)
        setSuggestList([])
        setSuggestMsg('')
        var controller = new AbortController()
        abortRef.current = controller
        setResult({ status: 'streaming', text: '', error: '', model: '' })
        var payload = {
          question: question,
          answer: trimmedAnswer,
          meta: { category: category === CAT_NEW || category === CAT_AUTO ? '' : category, source: source, date: date, sessionId: sessionId, cwd: cwd, tags: tags },
        }
        apiFetch('/distill', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }).then(function (res) {
          if (!res.ok) {
            return res.json().catch(function () { return {} }).then(function (body) {
              throw new Error((body && body.error) || ('HTTP ' + res.status))
            })
          }
          var gotError = ''
          return readSse(res, function (ev) {
            if (!ev || typeof ev !== 'object') return
            if (ev.type === 'meta') {
              setResult(function (prev) { return Object.assign({}, prev, { model: (ev.modelName || ev.model || '') + (ev.auto ? '（自动）' : '') }) })
            } else if (ev.type === 'delta' && typeof ev.text === 'string') {
              setResult(function (prev) { return Object.assign({}, prev, { text: prev.text + ev.text }) })
            } else if (ev.type === 'error') {
              gotError = String(ev.message || '整理失败')
              setResult(function (prev) { return Object.assign({}, prev, { status: 'error', error: gotError, text: ev.text || prev.text }) })
            } else if (ev.type === 'done') {
              setResult(function (prev) { return Object.assign({}, prev, { status: gotError ? 'error' : 'done', text: prev.text || ev.text || '' }) })
            }
          }).then(function () {
            setResult(function (prev) {
              if (prev.status === 'streaming') return Object.assign({}, prev, { status: prev.text ? 'done' : 'error', error: prev.text ? '' : '模型没有返回内容，请重试。' })
              return prev
            })
          })
        }).catch(function (error) {
          if (error && (error.name === 'AbortError' || /aborted/iu.test(String(error.message || '')))) {
            setResult(function (prev) {
              return Object.assign({}, prev, { status: prev.text ? 'stopped' : 'idle', error: '' })
            })
            return
          }
          setResult(function (prev) {
            return Object.assign({}, prev, { status: 'error', error: errorText(error), text: prev.text || '' })
          })
        }).then(function () {
          if (abortRef.current === controller) abortRef.current = null
        })
      }

      function stopDistill() {
        var controller = abortRef.current
        if (controller) {
          try { controller.abort() } catch (error) { /* ignore */ }
        }
      }

      function clearAll() {
        if (streaming) stopDistill()
        setQuestion('')
        setAnswer('')
        setTitle('')
        setResult({ status: 'idle', text: '', error: '', model: '' })
        setSaved(null)
        setCopied(false)
        setSuggestList([])
        setSuggestMsg('')
      }

      function onCopy() {
        if (!result.text) return
        if (copyText(result.text)) setCopied(true)
      }

      function onSave() {
        if (!result.text || streaming || saving) return
        if (category === CAT_NEW) {
          setSaved({ status: 'error', message: '请先在上方输入分类名称并点击「创建」，再保存。' })
          return
        }
        setSaved({ status: 'saving' })
        var text = result.text
        var baseMeta = { source: source, date: date, sessionId: sessionId, cwd: cwd, tags: tags }
        resolveSaveCategory(text).then(function (cat) {
          if (cat === CAT_NEW) throw new Error('请先创建新分类')
          var payload = {
            markdown: text,
            title: title.trim() || undefined,
            category: cat,
            docId: docId || undefined,
            append: docId !== '',
            vectorize: vectorize,
            meta: Object.assign({}, baseMeta, { category: cat }),
          }
          return postJson('/save', payload)
        }).then(function (body) {
          if (!body || body.ok === false) throw new Error((body && body.error) || '保存失败')
          setSaved({ status: 'ok', body: body })
          void refreshTree()
        }).catch(function (error) {
          setSaved({ status: 'error', message: errorText(error) })
        })
      }

      // --- batch helpers ----------------------------------------------------
      function labelForKey(key) {
        for (var i = 0; i < batchItems.length; i++) {
          if (batchItems[i].key === key) return batchItems[i].title || batchItems[i].path || key
        }
        return key
      }

      function resetBatchView() {
        setBatchItems([])
        setSelected({})
        setBatchResults([])
        setBatchProgress(null)
        setBatchDone(null)
        setBatchMsg('')
        setBatchModel('')
      }

      function scanBatch() {
        if (batchScanning || batchRunning) return
        var root = batchRoot.trim()
        if (batchSource === 'files' && root === '') {
          setBatchMsg('本地文件需要填写要整理的文件或文件夹路径。')
          return
        }
        resetBatchView()
        setBatchScanning(true)
        var payload = { source: batchSource, reset: batchReset }
        if (root !== '') payload.root = root
        postJson('/sources/scan', payload).then(function (body) {
          if (!body || body.ok === false) throw new Error((body && body.error) || '扫描失败')
          var items = Array.isArray(body.items) ? body.items : []
          var resolvedRoot = body.root || root
          var enriched = items.map(function (it) { return Object.assign({}, it, { root: resolvedRoot }) })
          setBatchItems(enriched)
          var auto = {}
          if (enriched.length > 0 && enriched.length <= 20) {
            for (var i = 0; i < enriched.length; i++) auto[enriched[i].key] = true
          }
          setSelected(auto)
          setBatchScanning(false)
          if (enriched.length === 0) setBatchMsg('没有待整理的新内容（已按上次检查点跳过）。可勾选「忽略检查点」后重新扫描。')
          else if (enriched.length > 20) setBatchMsg('共 ' + enriched.length + ' 条待整理，默认未勾选；请手动勾选或点「全选」（整理耗时较长，可随时停止）。')
        }).catch(function (error) {
          setBatchScanning(false)
          setBatchMsg(errorText(error))
        })
      }

      function toggleSelect(key) {
        setSelected(function (prev) {
          var next = Object.assign({}, prev)
          if (next[key]) delete next[key]
          else next[key] = true
          return next
        })
      }

      function selectAll() {
        var next = {}
        if (selectedCount !== batchItems.length) {
          for (var i = 0; i < batchItems.length; i++) next[batchItems[i].key] = true
        }
        setSelected(next)
      }

      function stopBatch() {
        var controller = batchAbortRef.current
        if (controller) {
          try { controller.abort() } catch (error) { /* ignore */ }
        }
      }

      function startBatch() {
        if (batchRunning || batchScanning) return
        var chosen = []
        for (var i = 0; i < batchItems.length; i++) {
          if (selected[batchItems[i].key]) chosen.push(batchItems[i])
        }
        if (chosen.length === 0) {
          setBatchMsg('请先勾选要整理的条目。')
          return
        }
        var controller = new AbortController()
        batchAbortRef.current = controller
        setBatchRunning(true)
        setBatchLogReset()
        setBatchMsg('')
        var payload = {
          items: chosen.map(function (it) {
            return { key: it.key, source: it.source || batchSource, path: it.path, root: it.root || '', all: false }
          }),
          category: batchCat === CAT_AUTO ? '' : batchCat,
          vectorize: batchVec,
        }
        apiFetch('/batch/run', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }).then(function (res) {
          if (!res.ok) {
            return res.json().catch(function () { return {} }).then(function (body) {
              throw new Error((body && body.error) || ('HTTP ' + res.status))
            })
          }
          return readSse(res, function (ev) {
            if (!ev || typeof ev !== 'object') return
            if (ev.type === 'meta') {
              setBatchModel((ev.modelName || ev.model || '') + (ev.auto ? '（自动）' : ''))
            } else if (ev.type === 'progress') {
              setBatchProgress({ index: ev.index || 0, total: ev.total || chosen.length, message: (ev.message || '处理中…') })
            } else if (ev.type === 'item') {
              setBatchResults(function (prev) {
                var next = prev.filter(function (r) { return r.index !== ev.index })
                next.push(ev)
                next.sort(function (a, b) { return a.index - b.index })
                return next
              })
              setBatchProgress(null)
            } else if (ev.type === 'done') {
              setBatchDone({ ok: true, total: ev.total || chosen.length, succeeded: ev.succeeded || 0, failed: ev.failed || 0 })
              if ((ev.succeeded || 0) > 0) void refreshTree()
            } else if (ev.type === 'error') {
              setBatchMsg(String(ev.message || '批量整理失败'))
            }
          })
        }).catch(function (error) {
          if (error && (error.name === 'AbortError' || /aborted/iu.test(String(error.message || '')))) {
            setBatchMsg('已停止（已完成的条目已入库）。')
            return
          }
          setBatchMsg(errorText(error))
        }).then(function () {
          if (batchAbortRef.current === controller) batchAbortRef.current = null
          setBatchRunning(false)
          setBatchProgress(null)
        })
      }

      function setBatchLogReset() {
        setBatchResults([])
        setBatchDone(null)
        setBatchProgress(null)
      }

      var selectedCount = 0
      for (var si = 0; si < batchItems.length; si++) {
        if (selected[batchItems[si].key]) selectedCount += 1
      }

      var modelText = (function () {
        if (result.model) return result.model
        var eff = models && models.effective
        if (eff) return (eff.modelName || eff.model) + (eff.configured === false ? '（自动）' : '')
        return '自动选择'
      })()

      var statusText = ''
      if (streaming) statusText = result.text ? '正在整理…' : '正在阅读原回答并列知识点…'
      else if (result.status === 'done') statusText = '整理完成'
      else if (result.status === 'stopped') statusText = '已停止（可保存当前内容）'

      var batchRootPlaceholder = batchSource === 'workbuddy'
        ? ('留空自动查找' + (env.wbDir ? '：' + displayPath(env.wbDir, env.homeDir) : ' WorkBuddy 数据目录'))
        : batchSource === 'dsh'
          ? ('留空自动查找' + (env.dshDir ? '：' + displayPath(env.dshDir, env.homeDir) : ' DSH 数据目录'))
          : batchSource === 'deepseek_zip'
            ? 'DeepSeek 导出 zip 路径（留空自动查找 Downloads）'
            : '要整理的文件或文件夹绝对路径，如 ~/notes'

      return h('div', { className: 'dkd-panel', 'data-dkd-panel': '' },
        h('div', { className: 'dkd-head' },
          h('span', { className: 'dkd-mark', 'aria-hidden': 'true' }, '知'),
          h('span', { className: 'dkd-title' }, '知识沉淀'),
          h('span', { className: 'dkd-badge', title: '当前整理模型' }, modelText)),
        h('div', { className: 'dkd-scroll' },
          connError ? h('div', { className: 'dkd-error', style: { marginBottom: '8px' } }, connError) : null,
          h('label', { className: 'dkd-label' }, '用户问题（可选，但建议填写）'),
          h('textarea', {
            className: 'dkd-textarea',
            rows: 2,
            value: question,
            placeholder: '例如：协商缓存和强缓存有什么区别？',
            onChange: function (ev) { setQuestion(ev.target.value) },
          }),
          h('label', { className: 'dkd-label' }, 'AI 原始回答'),
          h('textarea', {
            className: 'dkd-textarea dkd-textarea--tall',
            rows: 7,
            value: answer,
            placeholder: '粘贴 AI 的完整回答；或在对话里划选 AI 回答后点「沉淀为知识」，会自动填入这里。',
            onChange: function (ev) { setAnswer(ev.target.value) },
          }),
          h('button', {
            type: 'button',
            className: 'dkd-meta-toggle',
            onClick: function () { setShowMeta(!showMeta) },
          }, (showMeta ? '▾ ' : '▸ ') + '保存位置、分类与元数据'),
          showMeta
            ? h('div', null,
                h('label', { className: 'dkd-label' }, '知识库分类目录'),
                h('select', {
                  className: 'dkd-select',
                  style: { width: '100%', maxWidth: 'none' },
                  value: category,
                  disabled: streaming,
                  onChange: function (ev) { setCategory(ev.target.value); setDocId(''); setSuggestList([]); setCatMsg('') },
                },
                  h('option', { value: CAT_AUTO }, '自动（按内容推荐分类）'),
                  categories.map(function (c) { return h('option', { key: c.name, value: c.name }, c.name) }),
                  h('option', { value: CAT_NEW }, '＋ 新建分类…')),
                category === CAT_NEW
                  ? h('div', { className: 'dkd-inline' },
                      h('input', {
                        className: 'dkd-input',
                        value: newCat,
                        placeholder: '新分类名称，如 技术笔记',
                        disabled: catBusy,
                        onChange: function (ev) { setNewCat(ev.target.value) },
                      }),
                      h('button', { type: 'button', className: 'dkd-btn dkd-btn-sm', disabled: catBusy || newCat.trim() === '', onClick: createCategory }, catBusy ? '创建中…' : '创建'))
                  : null,
                catMsg ? h('div', { className: 'dkd-hint' }, catMsg) : null,
                category !== CAT_AUTO && category !== CAT_NEW && catDocs.length > 0
                  ? h('div', null,
                      h('label', { className: 'dkd-label' }, '目标文档'),
                      h('select', {
                        className: 'dkd-select',
                        style: { width: '100%', maxWidth: 'none' },
                        value: docId,
                        disabled: streaming,
                        onChange: function (ev) { setDocId(ev.target.value) },
                      },
                        h('option', { value: '' }, '新建文档'),
                        catDocs.map(function (d) { return h('option', { key: d.doc_id, value: d.doc_id }, d.title || d.slug || d.doc_id) })),
                      docId
                        ? h('div', { className: 'dkd-hint' }, '将把整理结果作为「追加 ' + todayStr() + '」小节追加到该文档，并重新切分卡片。')
                        : null)
                  : null,
                h('div', { className: 'dkd-row', style: { marginTop: '6px' } },
                  h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', disabled: suggestBusy || streaming, onClick: suggestCategory }, suggestBusy ? '推荐中…' : '按内容推荐分类'),
                  suggestMsg ? h('span', { className: 'dkd-state' }, suggestMsg) : null),
                suggestList.length > 0
                  ? h('div', null, suggestList.map(function (s) {
                      return h('button', {
                        key: s.name,
                        type: 'button',
                        className: 'dkd-chip',
                        title: '相似度 ' + s.score,
                        onClick: function () { setCategory(s.name); setDocId('') },
                      }, s.name + ' · ' + Math.round(Number(s.score) * 100) + '%')
                    }))
                  : null,
                h('label', { className: 'dkd-label' }, '标题（可选）'),
                h('input', {
                  className: 'dkd-input',
                  value: title,
                  placeholder: '留空取整理结果的一级标题',
                  disabled: streaming || docId !== '',
                  onChange: function (ev) { setTitle(ev.target.value) },
                }),
                h('div', { className: 'dkd-grid2' },
                  h('input', { className: 'dkd-input', value: source, placeholder: '来源，如 DeepSeek 网页', onChange: function (ev) { setSource(ev.target.value) } }),
                  h('input', { className: 'dkd-input', value: date, placeholder: '会话日期 YYYY-MM-DD', onChange: function (ev) { setDate(ev.target.value) } }),
                  h('input', { className: 'dkd-input', value: sessionId, placeholder: '会话 ID（可选）', onChange: function (ev) { setSessionId(ev.target.value) } }),
                  h('input', { className: 'dkd-input', value: cwd, placeholder: '工作目录（可选）', onChange: function (ev) { setCwd(ev.target.value) } }),
                  h('input', { className: 'dkd-input', value: tags, placeholder: '标签，逗号分隔（可选）', style: { gridColumn: '1 / -1' }, onChange: function (ev) { setTags(ev.target.value) } })))
            : null,
          h('div', { className: 'dkd-row', style: { marginTop: '9px' } },
            h('label', { className: 'dkd-check', title: '打开后保存时写入知识库并同步到向量数据库' },
              h('input', { type: 'checkbox', checked: vectorize, disabled: streaming, onChange: function (ev) { setVectorize(!!ev.target.checked) } }),
              '放入向量库'),
            h('span', { className: 'dkd-grow' }),
            h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', disabled: streaming, onClick: clearAll }, '清空'),
            h('button', { type: 'button', className: 'dkd-btn', disabled: streaming, onClick: runDistill }, streaming ? '整理中…' : '整理成知识条目')),
          h('div', { className: 'dkd-hint' }, '按单一知识文档整理：完整保留分类对比、原因机制、具体数字与条件、禁忌与后续建议，遗漏要点会补回；保存后直接写入知识库并切分检索卡片。'),
          saved && saved.status === 'error'
            ? h('div', { className: 'dkd-error' }, '保存失败：' + (saved.message || '未知错误'))
            : null,
          saved && saved.status === 'ok'
            ? (saved.body.ingest === false
                ? h('div', { className: 'dkd-saved' },
                    (saved.body.fallback ? '注意：未能写入知识库，已另存为纯文本笔记（未入库）' : '已保存为纯文本笔记') +
                    (saved.body.category ? ' · ' + saved.body.category : '') +
                    (saved.body.warning ? '\n' + saved.body.warning : '') +
                    (saved.body.path ? '\n' + saved.body.path : ''))
                : h('div', { className: 'dkd-saved' },
                    '已入库：' + (saved.body.category || '') + ' · 文档 ' + (saved.body.doc_id || '') +
                    ' · 卡片 ' + (saved.body.cards || 0) + ' 张 · ' +
                    (saved.body.vectorized ? '已写入向量库' : '未写入向量库') +
                    (saved.body.warnings && saved.body.warnings.length ? ' · 提示：' + saved.body.warnings.join('；') : '') +
                    (saved.body.path ? '\n' + saved.body.path : '')))
            : null,
          result.text || result.status === 'streaming' || result.status === 'error'
            ? h('div', { className: 'dkd-result' },
                h('div', { className: 'dkd-result-bar' },
                  h('span', { className: 'dkd-state' }, statusText),
                  result.model ? h('span', { className: 'dkd-state' }, '· ' + result.model) : null,
                  h('span', { className: 'dkd-grow' }),
                  result.text ? h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', onClick: onCopy }, copied ? '已复制' : '复制') : null,
                  streaming
                    ? h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', onClick: stopDistill }, '停止')
                    : h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', disabled: answer.trim().length < 10, onClick: runDistill }, '重新整理'),
                  h('button', {
                    type: 'button',
                    className: 'dkd-btn dkd-btn-sm',
                    disabled: streaming || !result.text || saving || category === CAT_NEW,
                    onClick: onSave,
                  }, saving ? '入库中…' : (docId ? '追加到文档' : '保存入库'))),
                result.text
                  ? h('div', { className: 'dkd-md', dangerouslySetInnerHTML: { __html: renderMarkdown(result.text) + (streaming ? '<span class="dkd-caret" aria-hidden="true"></span>' : '') } })
                  : (streaming ? h('div', { className: 'dkd-hint' }, '模型正在流式返回整理结果…') : null),
                result.status === 'error' && result.error
                  ? h('div', { className: 'dkd-error' }, result.error)
                  : null)
            : h('div', { className: 'dkd-empty' },
                h('div', { className: 'dkd-empty-title' }, '把一次问答，整理成一篇以后不用回看原对话的知识文档'),
                h('ol', null,
                  h('li', null, '在对话里划选 AI 的回答，点浮条上的「沉淀为知识」；或直接把问题和回答粘贴到上面。'),
                  h('li', null, '展开「保存位置、分类与元数据」，选择知识库分类、目标文档（或新建）以及是否放入向量库。'),
                  h('li', null, '点「整理成知识条目」，检查后点「保存入库」；也可以在下方批量整理历史会话。'))),

          // ---------------- Batch import ----------------
          h('div', { className: 'dkd-divider' }, '批量整理为知识库'),
          h('div', { className: 'dkd-row' },
            h(SegControl, {
              label: '来源',
              value: batchSource,
              disabled: batchRunning || batchScanning,
              onChange: function (v) { setBatchSource(v); setBatchRoot(''); resetBatchView() },
              options: [
                { value: 'workbuddy', label: 'WorkBuddy' },
                { value: 'dsh', label: 'DSH' },
                { value: 'deepseek_zip', label: 'DeepSeek 导出' },
                { value: 'files', label: '本地文件' },
              ],
            })),
          h('div', { className: 'dkd-inline' },
            h('input', {
              className: 'dkd-input',
              value: batchRoot,
              placeholder: batchRootPlaceholder,
              disabled: batchRunning || batchScanning,
              onChange: function (ev) { setBatchRoot(ev.target.value) },
            })),
          h('div', { className: 'dkd-row', style: { marginTop: '6px' } },
            h('label', { className: 'dkd-check', title: '忽略导入检查点，从头整理所选来源' },
              h('input', { type: 'checkbox', checked: batchReset, disabled: batchRunning || batchScanning, onChange: function (ev) { setBatchReset(!!ev.target.checked) } }),
              '忽略检查点'),
            h('span', { className: 'dkd-state' }, '默认从上次整理的位置继续（按会话/文件增量）'),
            h('span', { className: 'dkd-grow' }),
            h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', disabled: batchRunning || batchScanning, onClick: scanBatch }, batchScanning ? '扫描中…' : '扫描待整理')),
          batchMsg ? h('div', { className: 'dkd-note dkd-note--warn' }, batchMsg) : null,
          batchItems.length > 0
            ? h('div', null,
                h('div', { className: 'dkd-row', style: { marginTop: '6px' } },
                  h('span', { className: 'dkd-state' }, '共 ' + batchItems.length + ' 条，已选 ' + selectedCount + ' 条'),
                  h('span', { className: 'dkd-grow' }),
                  h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', disabled: batchRunning, onClick: selectAll }, selectedCount === batchItems.length ? '取消全选' : '全选')),
                h('div', { className: 'dkd-itemlist' },
                  batchItems.map(function (it) {
                    var on = !!selected[it.key]
                    var bits = []
                    if (it.cwd) bits.push('目录 ' + it.cwd)
                    if (it.date) bits.push(it.date)
                    if (typeof it.new_turns === 'number') bits.push('新增 ' + it.new_turns + ' 轮')
                    if (typeof it.chars_new === 'number') bits.push(it.chars_new + ' 字')
                    if (it.existing_doc_title) bits.push('归入 ' + it.existing_doc_title)
                    if (it.category_hint) bits.push('建议 ' + it.category_hint)
                    return h('label', { key: it.key, className: 'dkd-item' + (on ? ' is-on' : ''), title: it.key },
                      h('input', { type: 'checkbox', checked: on, disabled: batchRunning, onChange: function () { toggleSelect(it.key) } }),
                      h('div', { className: 'dkd-item-main' },
                        h('div', { className: 'dkd-item-title' }, it.title || it.path || it.key),
                        h('div', { className: 'dkd-item-meta' }, bits.join(' · '))))
                  })),
                h('div', { className: 'dkd-inline' },
                  h('span', { className: 'dkd-state' }, '归档'),
                  h('select', {
                    className: 'dkd-select',
                    style: { flex: 1, maxWidth: 'none' },
                    value: batchCat,
                    disabled: batchRunning,
                    onChange: function (ev) { setBatchCat(ev.target.value) },
                  },
                    h('option', { value: CAT_AUTO }, '自动推荐分类（低置信度归 00-待分类）'),
                    categories.map(function (c) { return h('option', { key: c.name, value: c.name }, c.name) }))),
                h('div', { className: 'dkd-row', style: { marginTop: '6px' } },
                  h('label', { className: 'dkd-check' },
                    h('input', { type: 'checkbox', checked: batchVec, disabled: batchRunning, onChange: function (ev) { setBatchVec(!!ev.target.checked) } }),
                    '放入向量库'),
                  batchModel ? h('span', { className: 'dkd-state' }, '模型：' + batchModel) : null,
                  h('span', { className: 'dkd-grow' }),
                  batchRunning
                    ? h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', onClick: stopBatch }, '停止')
                    : null,
                  h('button', { type: 'button', className: 'dkd-btn dkd-btn-sm', disabled: batchRunning || batchScanning || selectedCount === 0, onClick: startBatch }, batchRunning ? '整理中…' : '开始整理所选（' + selectedCount + '）')),
                batchProgress
                  ? h('div', { className: 'dkd-state dkd-mt' }, '进度（' + ((batchProgress.index || 0) + 1) + '/' + (batchProgress.total || batchItems.length) + '）：' + batchProgress.message)
                  : null,
                batchDone
                  ? h('div', { className: 'dkd-log' }, '批量整理完成：成功 ' + batchDone.succeeded + ' 条，失败 ' + batchDone.failed + ' 条' + (batchDone.failed > 0 ? '（失败条目可重新扫描后再试）' : ''))
                  : null,
                batchResults.length > 0
                  ? h('div', { className: 'dkd-log' },
                      batchResults.map(function (r) {
                        var line = r.ok
                          ? '成功 ' + labelForKey(r.key) + ' → ' + r.category + ' · 文档 ' + r.docId + ' · 卡片 ' + (r.cards || 0) + ' 张' + (r.vectorized ? ' · 已向量化' : '') + (r.chunks > 1 ? '（分 ' + r.chunks + ' 段）' : '') + (r.fallback ? ' · 未能入库，已另存纯文本：' + ((r.plainPaths && r.plainPaths[r.plainPaths.length - 1]) || r.path || '') : '')
                          : '失败 ' + labelForKey(r.key) + '：' + (r.error || '未知错误')
                        return h('div', { key: 'res-' + r.index, className: r.ok ? 'dkd-ok' : 'dkd-bad' }, line)
                      }))
                  : null)
            : null),

        h('div', { className: 'dkd-card', 'data-dkd-paths': '' },
          h('div', { className: 'dkd-card-head' },
            h('span', { className: 'dkd-mark' }, '径'),
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-card-title' }, '保存位置'),
              h('div', { className: 'dkd-card-sub' }, '整理后的知识文档写入「文档目录」，检索卡片与向量库也都在同一知识库根目录下，可在文件管理器中直接打开查看。'))),
          h('dl', { className: 'dkd-kv' },
            h('dt', null, '知识库根目录'), h('dd', { className: 'dkd-path' }, displayPath(env.kbRoot, env.homeDir) || '未找到（请在插件设置里填写知识库根目录）'),
            h('dt', null, '文档保存目录'), h('dd', { className: 'dkd-path' }, displayPath(env.kbDocsDir || joinPath(env.kbRoot, 'kb'), env.homeDir) || '—'),
            h('dt', null, '卡片目录'), h('dd', { className: 'dkd-path' }, displayPath(env.kbCardsDir || joinPath(env.kbRoot, 'cards'), env.homeDir) || '—'),
            h('dt', null, '向量库目录'), h('dd', { className: 'dkd-path' }, vectorPathText(env.vector, env.homeDir)),
            h('dt', null, '向量配置文件'), h('dd', { className: 'dkd-path' }, displayPath((env.vector && env.vector.configPath) || joinPath(env.kbRoot, 'config/vector.json'), env.homeDir) || '—'),
            h('dt', null, '纯保存目录（旧模式）'), h('dd', { className: 'dkd-path' }, displayPath(env.outDir, env.homeDir) || '~/dsh-kb-notes'))),
        h('div', { className: 'dkd-foot' },
          h('span', null, '模型：' + modelText),
          h('span', null, '·'),
          h('span', null, env.kbReady ? '知识库：' + displayPath(env.kbRoot, env.homeDir) : '知识库未就绪（请在插件设置里配置 kbRoot / Python）')),
      )
    }

    // ======================================================================
    // Selection action: "沉淀为知识"
    // ======================================================================
    function ActionButton(props) {
      var onClick = function (event) {
        if (event) {
          try { event.preventDefault(); event.stopPropagation() } catch (e) { /* ignore */ }
        }
        var text = ''
        try {
          if (typeof window !== 'undefined' && window.getSelection) text = String(window.getSelection().toString() || '')
        } catch (error) { text = '' }
        if (!text && props && typeof props.readText === 'function') {
          try { text = String(props.readText() || '') } catch (error) { text = '' }
        }
        text = text.trim().slice(0, 60000)
        if (!text) return
        try {
          window.dispatchEvent(new CustomEvent(PREFILL_EVENT, { detail: { answer: text } }))
        } catch (error) {
          try { document.dispatchEvent(new CustomEvent(PREFILL_EVENT, { detail: { answer: text } })) } catch (e) { /* ignore */ }
        }
        try { if (typeof props.dismiss === 'function') props.dismiss() } catch (error) { /* ignore */ }
        try { if (typeof sidebarOpener === 'function') sidebarOpener() } catch (error) { /* ignore */ }
      }
      return h('button', {
        type: 'button',
        className: 'dkd-btn dkd-btn-sm',
        title: '把选中的 AI 回答整理为知识条目并保存入库',
        onPointerDown: function (event) { event.preventDefault() },
        onClick: onClick,
      }, '沉淀为知识')
    }

    // ======================================================================
    // Settings card (plugins.bundle.config)
    // ======================================================================
    function SettingsCard(props) {
      var view = props && props.view === 'summary' ? 'summary' : 'page'
      var useState = React.useState
      var effect = React.useEffect
      var configPair = useState(null)
      var config = configPair[0]
      var setConfig = configPair[1]
      var modelsPair = useState(null)
      var models = modelsPair[0]
      var setModels = modelsPair[1]
      var draftPair = useState(null)
      var draft = draftPair[0]
      var setDraft = draftPair[1]
      var statePair = useState('loading')
      var status = statePair[0]
      var setStatus = statePair[1]
      var errPair = useState('')
      var errMsg = errPair[0]
      var setErrMsg = errPair[1]
      var effPair = useState({ kbRoot: '', kbReady: false, kbDocsDir: '', kbCardsDir: '', vector: null, homeDir: '', python: '', wb: '', wbReal: '', dsh: '', outDir: '' })
      var eff = effPair[0]
      var setEff = effPair[1]

      function applyConfig(body) {
        var cfg = normalizeConfigClient(body && body.config)
        setConfig(cfg)
        setDraft({
          provider: cfg.provider,
          model: cfg.model,
          maxTokens: String(cfg.maxTokens),
          outputDir: cfg.outputDir,
          kbRoot: cfg.kbRoot,
          pythonPath: cfg.pythonPath,
          workbuddyDataDir: cfg.workbuddyDataDir,
          dshHome: cfg.dshHome,
          vectorize: cfg.vectorize,
        })
        setEff({
          kbRoot: (body && body.effectiveKbRoot) || '',
          kbReady: !!(body && body.kbReady),
          kbDocsDir: (body && body.kbDocsDir) || '',
          kbCardsDir: (body && body.kbCardsDir) || '',
          vector: (body && body.vector) || null,
          homeDir: (body && body.homeDir) || '',
          python: (body && body.effectivePython) || '',
          wb: (body && body.effectiveWorkbuddyDir) || '',
          wbReal: (body && body.effectiveWorkbuddyDirReal) || '',
          dsh: (body && body.effectiveDshDir) || '',
          outDir: (body && body.effectiveOutputDir) || '',
        })
      }

      function loadAll() {
        getJson('/config').then(function (body) {
          applyConfig(body)
          setStatus('ready')
        }).catch(function (error) {
          setConfig(normalizeConfigClient(null))
          setStatus('error')
          setErrMsg('读取配置失败：' + errorText(error) + '。若刚安装或更新插件，请完全退出 DeepSeek Harness（含系统托盘）后重新打开。')
        })
        getJson('/models').then(function (body) { setModels(body) }).catch(function () { setModels(null) })
      }

      effect(function () { if (view === 'page') loadAll() }, [view])

      if (view === 'summary') {
        if (!config) return h('span', { className: 'dkd-hint' }, '知识沉淀')
        return h('span', { className: 'dkd-hint' }, '模型：' + effectiveModelText({ config: config, models: models }) + ' · 知识库：' + (displayPath(eff.kbRoot, eff.homeDir) || '未配置'))
      }

      var busy = status === 'loading' || status === 'saving'
      var eff2 = models && models.effective
      var hint = ''
      var hintWarn = false
      if (!models) { hint = '暂时无法读取模型列表。'; hintWarn = true }
      else if (eff2 && eff2.configured === true && eff2.available === false) { hint = '当前配置的模型 ' + (config ? config.provider : '') + ' / ' + (config ? config.model : '') + ' 已不可用，请重新选择。'; hintWarn = true }
      else if (eff2) { hint = '当前生效：' + (eff2.modelName || eff2.model) + '（' + eff2.provider + ' / ' + eff2.model + '）' + (eff2.configured === false ? ' · 自动选择' : '') }
      else { hint = '暂无可用模型，请先在 DeepSeek Harness 中配置模型提供方。'; hintWarn = true }

      var groups = (models && Array.isArray(models.groups)) ? models.groups : []
      var selectValue = draft && draft.provider && draft.model ? draft.provider + '|' + draft.model : ''

      function setField(key, value) {
        setDraft(function (prev) { return Object.assign({}, prev, { [key]: value }) })
      }

      function saveSettings() {
        if (!draft) return
        var patch = {
          provider: draft.provider,
          model: draft.model,
          maxTokens: Number(draft.maxTokens) || DEFAULT_CONFIG.maxTokens,
          outputDir: draft.outputDir,
          kbRoot: draft.kbRoot,
          pythonPath: draft.pythonPath,
          workbuddyDataDir: draft.workbuddyDataDir,
          dshHome: draft.dshHome,
          vectorize: !!draft.vectorize,
        }
        setStatus('saving')
        setErrMsg('')
        putJson('/config', patch).then(function (body) {
          applyConfig(body)
          setStatus('saved')
          try { window.dispatchEvent(new CustomEvent(CONFIG_EVENT)) } catch (error) { /* ignore */ }
        }).catch(function (error) {
          setStatus('error')
          setErrMsg('保存配置失败：' + errorText(error))
        })
      }

      return h('div', null,
        h('div', { className: 'dkd-restart-tip', 'data-dkd-restart': '' },
          '安装或更新插件后，需要完全退出 DeepSeek Harness（含系统托盘中的后台进程）再重新打开，插件才会加载生效；只刷新页面不够。若下方出现「读取配置失败 / 404」，也是尚未重启所致。'),
        h('div', { className: 'dkd-card', 'data-dkd-paths': '' },
          h('div', { className: 'dkd-card-head' },
            h('span', { className: 'dkd-mark' }, '径'),
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-card-title' }, '知识保存位置'),
              h('div', { className: 'dkd-card-sub' }, '整理后的知识文档、检索卡片与向量库实际落盘位置（只读展示，可在文件管理器中直接打开）'))),
          h('dl', { className: 'dkd-kv' },
            h('dt', null, '知识库根目录'), h('dd', { className: 'dkd-path' }, displayPath(eff.kbRoot, eff.homeDir) || '未找到'),
            h('dt', null, '文档保存目录'), h('dd', { className: 'dkd-path' }, displayPath(eff.kbDocsDir || joinPath(eff.kbRoot, 'kb'), eff.homeDir) || '—'),
            h('dt', null, '卡片目录'), h('dd', { className: 'dkd-path' }, displayPath(eff.kbCardsDir || joinPath(eff.kbRoot, 'cards'), eff.homeDir) || '—'),
            h('dt', null, '向量库目录'), h('dd', { className: 'dkd-path' }, vectorPathText(eff.vector, eff.homeDir)),
            h('dt', null, '向量配置文件'), h('dd', { className: 'dkd-path' }, displayPath((eff.vector && eff.vector.configPath) || joinPath(eff.kbRoot, 'config/vector.json'), eff.homeDir) || '—'),
            h('dt', null, '纯保存目录（旧模式）'), h('dd', { className: 'dkd-path' }, displayPath(eff.outDir, eff.homeDir) || '~/dsh-kb-notes'))),
        h('div', { className: 'dkd-card', 'data-dkd-settings': '' },
          h('div', { className: 'dkd-card-head' },
            h('span', { className: 'dkd-mark' }, '知'),
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-card-title' }, '知识沉淀 · 对话整理为知识文档'),
              h('div', { className: 'dkd-card-sub' }, '按单一知识文档整理，保存后直接写入知识库并切分卡片；支持批量整理历史会话与自动向量同步')),
            h('span', { className: 'dkd-save-state' + (status === 'error' ? ' is-error' : '') }, status === 'loading' ? '读取中…' : status === 'saving' ? '保存中…' : status === 'error' ? '读取或保存失败' : status === 'saved' ? '已保存' : '')),
          h('div', { className: 'dkd-rowline' },
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-rowline-title' }, '整理模型'),
              h('div', { className: 'dkd-rowline-desc' }, '用于整理知识文档的模型；可选范围与主会话相同，可与主会话不同。')),
            h('div', { className: 'dkd-rowline-ctl' },
              h('select', {
                className: 'dkd-select',
                disabled: busy,
                value: selectValue,
                onChange: function (ev) {
                  var val = ev.target.value
                  if (!val) { setDraft(Object.assign({}, draft, { provider: '', model: '' })); return }
                  var cut = val.indexOf('|')
                  setDraft(Object.assign({}, draft, { provider: val.slice(0, cut), model: val.slice(cut + 1) }))
                },
              },
                h('option', { value: '' }, '自动选择（推荐）'),
                groups.map(function (g) {
                  return h('optgroup', { key: g.provider, label: g.name || g.provider },
                    (g.models || []).map(function (m) { return h('option', { key: g.provider + '|' + m.id, value: g.provider + '|' + m.id }, m.name || m.id) }))
                })))),
          h('div', { className: 'dkd-rowline' },
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-rowline-title' }, '最大输出长度'),
              h('div', { className: 'dkd-rowline-desc' }, '单次整理的 token 上限（512–8192），默认 3000；长会话会自动分段整理后追加到同一文档。')),
            h('div', { className: 'dkd-rowline-ctl' },
              h('input', {
                className: 'dkd-input', type: 'number', min: 512, max: 8192, step: 100,
                style: { width: '110px' },
                value: draft ? draft.maxTokens : '',
                onChange: function (ev) { setField('maxTokens', ev.target.value) },
              }))),
          h('div', { className: 'dkd-rowline' },
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-rowline-title' }, '知识库根目录'),
              h('div', { className: 'dkd-rowline-desc' }, '包含 kb/ 与 scripts/kb_ops.py 的目录；留空自动探测（环境变量 KB_HUB、~/KnowledgeHub、~/kb、Windows 盘根 X:\\KnowledgeHub）。当前生效：' + (displayPath(eff.kbRoot, eff.homeDir) || '未找到') + (eff.kbReady ? '（内核就绪）' : '（内核未就绪）'))),
            h('div', { className: 'dkd-rowline-ctl' },
              h('input', {
                className: 'dkd-input', type: 'text', style: { width: '230px' },
                value: draft ? draft.kbRoot : '',
                placeholder: '留空 = 自动探测 ~/KnowledgeHub',
                onChange: function (ev) { setField('kbRoot', ev.target.value) },
              }))),
          h('div', { className: 'dkd-rowline' },
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-rowline-title' }, '放入向量数据库'),
              h('div', { className: 'dkd-rowline-desc' }, '默认开启：新整理/追加的文档自动切分卡片并同步到向量库（默认 Chroma，可在 知识库/config/vector.json 配置其他后端）。侧栏面板可单次关闭。')),
            h('div', { className: 'dkd-rowline-ctl' },
              h('label', { className: 'dkd-check' },
                h('input', { type: 'checkbox', checked: !!(draft && draft.vectorize), disabled: busy, onChange: function (ev) { setField('vectorize', !!ev.target.checked) } }),
                '开启'))),
          h('div', { className: 'dkd-rowline' },
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-rowline-title' }, 'Python 路径'),
              h('div', { className: 'dkd-rowline-desc' }, '运行知识库内核 kb_ops.py 的 Python（需含 chromadb 等依赖）。留空自动探测。当前生效：' + (eff.python || '未找到'))),
            h('div', { className: 'dkd-rowline-ctl' },
              h('input', {
                className: 'dkd-input', type: 'text', style: { width: '230px' },
                value: draft ? draft.pythonPath : '',
                placeholder: '留空 = 自动探测',
                onChange: function (ev) { setField('pythonPath', ev.target.value) },
              }))),
          h('div', { className: 'dkd-rowline' },
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-rowline-title' }, 'WorkBuddy 数据目录'),
              h('div', { className: 'dkd-rowline-desc' }, '含 workbuddy.db 与 projects/；用于扫描 WorkBuddy 会话并识别工作目录。当前生效：' + (displayPath(eff.wb, eff.homeDir) || '未找到') + (eff.wbReal && eff.wbReal !== eff.wb ? '（目录链接指向 ' + eff.wbReal + '）' : ''))),
            h('div', { className: 'dkd-rowline-ctl' },
              h('input', {
                className: 'dkd-input', type: 'text', style: { width: '230px' },
                value: draft ? draft.workbuddyDataDir : '',
                placeholder: '留空 = 自动探测',
                onChange: function (ev) { setField('workbuddyDataDir', ev.target.value) },
              }))),
          h('div', { className: 'dkd-rowline' },
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-rowline-title' }, 'DSH 数据目录'),
              h('div', { className: 'dkd-rowline-desc' }, 'DeepSeek Harness 数据目录（~/.dsh 或含 sessions/ 的目录）。当前生效：' + (displayPath(eff.dsh, eff.homeDir) || '未找到'))),
            h('div', { className: 'dkd-rowline-ctl' },
              h('input', {
                className: 'dkd-input', type: 'text', style: { width: '230px' },
                value: draft ? draft.dshHome : '',
                placeholder: '留空 = 自动探测',
                onChange: function (ev) { setField('dshHome', ev.target.value) },
              }))),
          h('div', { className: 'dkd-rowline' },
            h('div', { className: 'dkd-rowline-main' },
              h('div', { className: 'dkd-rowline-title' }, '纯保存目录（旧模式）'),
              h('div', { className: 'dkd-rowline-desc' }, '仅在知识库不可用或保存接口显式关闭入库（ingest:false）时，把 Markdown 另存到该目录；支持 ~。当前生效：' + (displayPath(eff.outDir, eff.homeDir) || '~/dsh-kb-notes'))),
            h('div', { className: 'dkd-rowline-ctl' },
              h('input', {
                className: 'dkd-input', type: 'text', style: { width: '230px' },
                value: draft ? draft.outputDir : '',
                placeholder: '留空 = ~/dsh-kb-notes',
                onChange: function (ev) { setField('outputDir', ev.target.value) },
              }))),
          h('div', { className: 'dkd-hint' + (hintWarn ? ' dkd-note--warn' : '') }, hint),
          eff.kbReady ? null : h('div', { className: 'dkd-note dkd-note--warn' }, '未检测到知识库内核：请确认「知识库根目录」下存在 scripts/kb_ops.py、kb/ 与 config/。'),
          errMsg ? h('div', { className: 'dkd-error' }, errMsg) : null,
          h('div', { className: 'dkd-row', style: { marginTop: '10px' } },
            h('span', { className: 'dkd-grow' }),
            h('button', { type: 'button', className: 'dkd-btn-ghost dkd-btn dkd-btn-sm', disabled: busy, onClick: loadAll }, '重新读取'),
            h('button', { type: 'button', className: 'dkd-btn dkd-btn-sm', disabled: busy || !draft, onClick: saveSettings }, '保存设置'))),
        h(SyncPanel))
    }

    // ======================================================================
    // Plugin wiring
    // ======================================================================
    function registerSlot(scope, slotName, options, Component) {
      try {
        if (!scope.slots || typeof scope.slots.inject !== 'function') return
        scope.slots.inject(slotName, function* () {
          yield scope.slots.register(Object.assign({ name: slotName }, options), Component)
        })
      } catch (error) {
        console.error('[dsh-kb-distill] slot "' + slotName + '" registration skipped: ' + errorText(error))
      }
    }

    function apply(ctx) {
      installStyles()
      if (typeof ctx.inject !== 'function') return

      // 1. Sidebar opener.
      ctx.inject(['sidebarRight'], function (scope) {
        var right = scope.sidebarRight
        if (!right || typeof right.openTab !== 'function') return
        var opener = function () { right.openTab(TAB_ID) }
        sidebarOpener = opener
        var release = function () { if (sidebarOpener === opener) sidebarOpener = null }
        if (typeof scope.effect === 'function') scope.effect(function () { return release }, 'dsh-kb-distill: sidebar opener')
        else return release
      })

      // 2. Right sidebar tab + body.
      ctx.inject(['sidebarRightTabs'], function (scope) {
        var tabs = scope.sidebarRightTabs
        if (!tabs || typeof tabs.register !== 'function') return
        var disposers = []
        try {
          var dispose = tabs.register({
            id: TAB_ID,
            kind: TAB_ID,
            title: function () { return '知识沉淀' },
            guide: [{
              id: TAB_ID,
              order: 61,
              title: function () { return '知识沉淀' },
              description: function () { return '把对话整理成知识文档，保存入库并批量整理历史会话' },
            }],
          })
          if (typeof dispose === 'function') disposers.push(dispose)
          if (React) {
            scope.inject(['slots'], function (slotScope) {
              if (!slotScope.slots) return
              var off = slotScope.slots.inject('sidebar.right.pane.tab', function* () {
                yield slotScope.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, SidebarPanel)
              })
              if (typeof off === 'function') disposers.push(off)
            })
          }
        } catch (error) {
          console.error('[dsh-kb-distill] sidebar tab registration skipped: ' + errorText(error))
          for (var i = 0; i < disposers.length; i++) {
            try { disposers[i]() } catch (e) { /* ignore */ }
          }
          return
        }
        return function () {
          for (var j = 0; j < disposers.length; j++) {
            try { disposers[j]() } catch (e) { /* ignore */ }
          }
        }
      })

      // 3. React-powered slots: selection action + settings card.
      if (!React) {
        console.warn('[dsh-kb-distill] react runtime is unavailable; slot UI is disabled')
        return
      }
      ctx.inject(['slots'], function (scope) {
        if (!scope.slots) return
        registerSlot(scope, 'conversation.chat.selection-actions', { id: PKG_NAME }, ActionButton)
        registerSlot(scope, 'plugins.bundle.config', { key: PKG_NAME }, SettingsCard)
      })
    }

    exports.name = PKG_NAME
    exports.inject = []
    exports.apply = apply
    exports.__testing = {
      renderMarkdown: renderMarkdown,
      escapeHtml: escapeHtml,
      normalizeConfigClient: normalizeConfigClient,
      deriveTitle: deriveTitle,
    }
    return module.exports
  },
})
