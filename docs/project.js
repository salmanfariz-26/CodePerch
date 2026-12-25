// Cross-file understanding for Python, JavaScript/TypeScript and Java.
// summarize() reads one file into a small summary: what it defines and exports
// (with signatures), what it imports, and the calls it makes through those
// imports. link() connects the summaries of a whole project and returns
// findings that need more than one file: imported names that do not exist,
// wrong argument counts and reversed arguments in calls to other files, and
// circular imports. Summaries are cached per file by the engine's session, so
// after an edit only the changed file is read again; link() itself only walks
// maps. Dependency-free, shared by the web worker, Node and JavaScriptCore.
globalThis.PerchProject = (() => {
  const JS_EXT = /^(?:js|jsx|ts|tsx|mjs|cjs)$/
  function langOf(path) {
    const ext = path.split('.').pop().toLowerCase()
    return ext === 'py' ? 'py' : ext === 'java' ? 'java' : JS_EXT.test(ext) ? 'js' : ''
  }
  // Top-level standard-library names. "import logging" means the standard
  // module, not a project file that happens to be called logging.py.
  const PY_STDLIB = new Set(('abc aifc argparse array ast asyncio atexit base64 bdb binascii bisect builtins bz2 calendar cmath cmd code codecs ' +
    'collections colorsys compileall concurrent configparser contextlib contextvars copy copyreg cProfile csv ctypes curses dataclasses datetime ' +
    'dbm decimal difflib dis doctest email encodings enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc ' +
    'getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http imaplib importlib inspect io ipaddress itertools json keyword ' +
    'linecache locale logging lzma mailbox marshal math mimetypes mmap multiprocessing netrc numbers operator optparse os pathlib pdb pickle ' +
    'pkgutil platform plistlib poplib posix pprint profile pstats pty pwd py_compile pyclbr pydoc queue quopri random re readline reprlib ' +
    'resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 ssl stat ' +
    'statistics string stringprep struct subprocess symtable sys sysconfig syslog tabnanny tarfile tempfile termios textwrap threading time ' +
    'timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle types typing unicodedata unittest urllib uuid venv warnings ' +
    'wave weakref webbrowser winreg wsgiref xml xmlrpc zipapp zipfile zipimport zlib zoneinfo __future__').split(' '))

  // ---- text helpers. C is the cleaned text (strings masked, comments removed)
  // padded so every offset matches R, the raw text.
  function texts(lines, raw) {
    const C = lines.map((l, i) => l.padEnd((raw[i] || '').length)).join('\n'), R = raw.join('\n')
    const starts = [0]
    for (let i = 0; i < R.length; i++) if (R.charCodeAt(i) === 10) starts.push(i + 1)
    // Skips a leading `;`/newline and spaces, which several patterns match before the statement.
    const lineAt = off => { while (off < C.length && /[;\s]/.test(C[off])) off++; let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1 } return lo }
    return {C, R, lineAt, lineStart: i => starts[Math.min(i, starts.length - 1)]}
  }
  // The offset of the bracket that closes the one at `open`, or -1.
  function closing(C, open, limit = 4000) {
    let depth = 0
    for (let k = open, end = Math.min(C.length, open + limit); k < end; k++) {
      const c = C[k]
      if (c === '(' || c === '[' || c === '{') depth++
      else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return k
    }
    return -1
  }
  // Top-level comma spans of C[from, to): [start, end] pairs, trimmed.
  // R, when given, is the raw text: a span that is blank in C only because it
  // holds a masked multi-line string still counts.
  function spans(C, from, to, R = null) {
    const out = []
    let depth = 0, start = from
    // Blank in C but not in R: a masked multi-line string counts, a comment does not.
    const blank = (a, b) => !/\S/.test(C.slice(a, b)) && !(R && /^\s*(?:[rbfuRBFU]{0,2}['"`])/.test(R.slice(a, b)))
    const push = end => {
      let a = start, b = end
      while (a < b && /\s/.test(C[a])) a++
      while (b > a && /\s/.test(C[b - 1])) b--
      if (b <= a && R) { a = start; b = end; while (a < b && /\s/.test(R[a])) a++; while (b > a && /\s/.test(R[b - 1])) b-- }
      if (b > a && !blank(a, b)) out.push([a, b])
    }
    for (let k = from; k < to; k++) {
      const c = C[k]
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') depth--
      else if (c === ',' && depth === 0) {
        // Python: the commas of a lambda's parameters do not end the argument.
        const part = C.slice(start, k)
        if (/^\s*(?:[A-Za-z_]\w*\s*=\s*)?lambda\b[^:]*$/.test(part)) continue
        // A generator argument's tuple target: f(x for a, b in pairs).
        if (/\bfor\b(?![\s\S]*\bin\b)/.test(part) && /\bfor\b/.test(part) && !/[([{]/.test(part.slice(part.lastIndexOf('for')))) continue
        push(k); start = k + 1
      }
    }
    push(to)
    return out
  }
  const unquote = s => s.trim().replace(/^['"`]|['"`]$/g, '')
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  // The calls through each imported binding: `name(...)` and, for modules and
  // namespaces, `alias.member(...)`. Arguments keep both texts: cleaned to count
  // and classify them, raw to give the model the real names.
  // A call that a test expects to fail: inside `with pytest.raises(TypeError)`,
  // `assertRaises(TypeError)` or `expect(() => ...).toThrow()`, up to 3 lines above.
  const EXPECTS_ERROR = /raises\(\s*\(?\s*(?:TypeError|Exception)|assertRaises(?:Regex)?\(\s*\(?\s*(?:TypeError|Exception)|toThrow|assert\.throws/
  function callsTo(bindings, t, skipLines) {
    const calls = [], rawLines = t.R.split('\n')
    if (!bindings.size) return calls
    // One pass over every call: a.b.c(...) is a call of binding a.b.c, or of member c of binding a.b.
    for (const m of t.C.matchAll(/(?<![\w$.])(?:new\s+)?([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g)) {
      const chain = m[1].replace(/\s+/g, ''), dot = chain.lastIndexOf('.')
      let alias = chain, member = '', b = bindings.get(chain)
      if (b && b.kind === 'module') continue  // calling a module object itself
      if (!b && dot > 0) { alias = chain.slice(0, dot); member = chain.slice(dot + 1); b = bindings.get(alias) }
      if (!b) continue
      const open = m.index + m[0].length - 1, line = t.lineAt(m.index)
      if (skipLines.has(line)) continue
      const close = closing(t.C, open)
      if (close < 0) continue
      const args = spans(t.C, open + 1, close, t.R).map(([a, z]) => ({clean: t.C.slice(a, z), raw: t.R.slice(a, z).replace(/\s*\n\s*/g, ' ')}))
      const expectsError = EXPECTS_ERROR.test(rawLines.slice(Math.max(0, line - 3), line + 1).join('\n'))
      // Inside a reflected operator (__radd__, __rmod__...) arguments are swapped on purpose.
      const reflected = rawLines.slice(Math.max(0, line - 8), line + 1).some(x => /\bdef\s+__r[a-z]+__\s*\(/.test(x))
      calls.push({alias, binding: b, member, line, off: m.index, args, expectsError, reflected})
      if (calls.length >= 5000) break  // large test files make thousands of calls
    }
    return calls
  }

  // ---------------------------------------------------------------- Python
  // A def's parameters. `list` keeps every parameter with its kind, as Python
  // binds them: pos (before /), any, kw (after * or *args), args, kwargs.
  function pyParams(text, method) {
    const parts = spans(text, 0, text.length).map(([a, z]) => text.slice(a, z).trim()).filter(Boolean)
    if (method && parts.length && /^[A-Za-z_]\w*$/.test(parts[0].split(/[:=]/)[0].trim()) && !parts[0].startsWith('*')) parts.shift()
    const slash = parts.indexOf('/')
    const list = []
    let star = false
    parts.forEach((p, k) => {
      if (p === '/') return
      if (p === '*') { star = true; return }
      const name = p.replace(/^\*{1,2}/, '').split(/[:=]/)[0].trim()
      if (p.startsWith('**')) list.push({name, kind: 'kwargs', optional: true})
      else if (p.startsWith('*')) { list.push({name, kind: 'args', optional: true}); star = true }
      else list.push({name, kind: star ? 'kw' : k < slash ? 'pos' : 'any', optional: /=/.test(p)})
    })
    const positional = list.filter(p => p.kind === 'pos' || p.kind === 'any')
    return {list, params: positional.map(p => p.name), required: positional.filter(p => !p.optional).length, max: positional.length,
      variadic: list.some(p => p.kind === 'args'), varkw: list.some(p => p.kind === 'kwargs'),
      kwonly: list.filter(p => p.kind === 'kw').map(p => ({name: p.name, required: !p.optional})),
      names: list.filter(p => p.kind !== 'args' && p.kind !== 'kwargs').map(p => p.name)}
  }

  // Binds a call's arguments to a signature the way CPython does, and returns
  // the first TypeError it would raise, or null. `args` are the call's
  // argument texts (strings already masked). With *x or **x in the call only
  // what holds for every possible expansion is reported.
  function bindCall(sig, args) {
    const list = sig.list, pos = list.filter(p => p.kind === 'pos' || p.kind === 'any')
    const hasArgs = sig.variadic, hasKw = sig.varkw
    let plain = 0, before = 0, starred = false, dstar = false
    const kws = []
    for (const raw of args) {
      const a = raw.replace(/\\[ \t]*(?:\n|$)/g, ' ').trim()
      if (!a) continue
      if (a.startsWith('**')) dstar = true
      else if (a.startsWith('*')) starred = true
      else {
        const m = /^([A-Za-z_]\w*)\s*=(?!=)/.exec(a)
        if (m) kws.push(m[1])
        else { plain++; if (!starred) before++ }
      }
    }
    const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's')
    const list2 = names => names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]
    if (plain > pos.length && !hasArgs) {
      const kwOnly = list.filter(p => p.kind === 'kw').map(p => p.name)
      return {title: 'Too many arguments', text: 'takes ' + plural(pos.length, 'positional argument') + ', but this call passes ' + plain + (kwOnly.length ? '. ' + list2(kwOnly) + (kwOnly.length === 1 ? ' is' : ' are') + ' keyword-only' : ''),
        action: kwOnly.length ? 'Pass ' + kwOnly[0] + ' by name, or remove the extra argument.' : 'Remove the extra argument, or add the parameter to the definition.'}
    }
    const filled = new Set(pos.slice(0, before).map(p => p.name)), seen = new Set()
    for (const k of kws) {
      if (seen.has(k)) return {title: 'Repeated keyword argument', text: 'is passed ' + k + '= twice', action: 'Keep one ' + k + '=.'}
      seen.add(k)
      const p = list.find(x => x.name === k && x.kind !== 'args' && x.kind !== 'kwargs')
      if (p && p.kind === 'pos') {
        if (hasKw) continue
        return {title: 'Positional-only argument passed by name', text: 'takes ' + k + ' only by position (it comes before / in the definition), but this call passes ' + k + '=', action: 'Pass ' + k + ' by position.'}
      }
      if (p) {
        if (filled.has(k)) return {title: 'Argument given twice', text: 'receives ' + k + ' twice, by position and as ' + k + '= (Python reports "got multiple values")', action: 'Remove one of the two values for ' + k + '.'}
        filled.add(k)
      } else if (!hasKw) {
        const close = sig.names.find(x => near(k, x))
        return {title: 'Unknown keyword argument', text: 'has no parameter called ' + k + (close ? '. It has ' + close : ''), action: close ? 'Use ' + close + '=.' : 'Check the parameter names.', suggestion: close || ''}
      }
    }
    if (!dstar) {
      const missing = list.filter(p => !p.optional && (p.kind === 'kw' || (!starred && (p.kind === 'pos' || p.kind === 'any'))) && !filled.has(p.name)).map(p => p.name)
      if (missing.length) return {title: 'Missing argument', text: 'is called without ' + list2(missing) + ', which ' + (missing.length === 1 ? 'has' : 'have') + ' no default',
        action: 'Pass ' + list2(missing) + ', or give ' + (missing.length === 1 ? 'it' : 'them') + ' a default.'}
    }
    return null
  }

  function summarizePython(path, lines, raw) {
    const t = texts(lines, raw)
    // Which lines start a statement, and which statements sit at module level.
    const n = lines.length, start = new Array(n).fill(true), indent = new Array(n).fill(0)
    let depth = 0
    for (let i = 0; i < n; i++) {
      if (depth > 0 || (i > 0 && /\\\s*$/.test(lines[i - 1]))) start[i] = false
      indent[i] = lines[i].match(/^\s*/)[0].replace(/\t/g, '        ').length
      for (const c of lines[i]) { if (c === '(' || c === '[' || c === '{') depth++; else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1) }
    }
    const names = new Set(), defs = new Map(), moduleLevel = new Array(n).fill(false), reassigned = new Set()
    const stack = []
    // Names that can appear without a visible definition make the module "open".
    let open = /\bglobals\s*\(\s*\)|\bexec\s*\(|sys\.modules\s*\[\s*__name__\s*\]|\bvars\s*\(\s*\)\s*\[|__all__\s*(?:\.\s*(?:append|extend|insert)\s*\(|\+=)/.test(t.C)
    for (const d of ['__name__', '__file__', '__doc__', '__path__', '__spec__', '__loader__', '__package__', '__builtins__', '__dict__', '__version__']) names.add(d)
    const bindTargets = text => {
      for (const v of text.split(',')) { const m = /^\s*\*?\s*\(?\s*([A-Za-z_]\w*)\s*\)?\s*$/.exec(v.split(':')[0]); if (m) names.add(m[1]) }
    }
    for (let i = 0; i < n; i++) {
      const l = lines[i], tr = l.trim()
      if (!start[i] || !tr) continue
      while (stack.length && indent[i] <= stack[stack.length - 1].indent) stack.pop()
      const top = stack[stack.length - 1]
      const head = /^(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/.exec(tr)
      if (!stack.length) {
        moduleLevel[i] = true
        if (head) {
          names.add(head[2])
          if (head[2] === '__getattr__') open = true
          const decorated = i > 0 && /^\s*@/.test(lines[i - 1])
          const off = t.C.indexOf('(', t.C.indexOf(head[2], t.lineStart(i)))
          if (head[1] === 'def') {
            const close = off >= 0 ? closing(t.C, off) : -1
            const sig = close > 0 ? pyParams(t.C.slice(off + 1, close), false) : null
            defs.set(head[2], defs.has(head[2]) ? {kind: 'def', line: i, sig: null} : {kind: 'def', line: i, sig: decorated ? null : sig, decorated})
          } else {
            const lineStart = t.lineStart(i), paren = lines[i].indexOf('(')
            const closeB = paren >= 0 && paren < lines[i].indexOf(head[2]) + head[2].length + 3 ? closing(t.C, lineStart + paren) : -1
            const bases = closeB > 0 ? [null, t.C.slice(lineStart + paren + 1, closeB)] : null
            const plain = !bases || !bases[1].trim() || /^\s*object\s*$/.test(bases[1])
            defs.set(head[2], {kind: 'class', line: i, sig: decorated || /metaclass/.test(bases ? bases[1] : '') ? null : plain ? {list: [], params: [], required: 0, max: 0, variadic: false, varkw: false, kwonly: [], names: []} : null, inherits: !plain, decorated})
          }
        } else {
          let m
          if ((m = /^type\s+([A-Za-z_]\w*)/.exec(tr))) names.add(m[1])
          else if (/^[A-Za-z_(*]/.test(tr) && /=/.test(tr)) {
            // a = b = value: every target left of the last top-level "=".
            const parts = tr.split(/(?<![=!<>+\-*/%&|^@:])=(?!=)/)
            for (const target of parts.slice(0, -1)) if (/^[\w\s,*()]+(?::.*)?$/.test(target.trim())) bindTargets(target.split(':')[0])
          }
          else if ((m = /^for\s+(.+?)\s+in\b/.exec(tr))) bindTargets(m[1])
          if ((m = /^(?:with|except)\b.*\bas\s+\(?([\w\s,]+)\)?\s*:/.exec(tr))) bindTargets(m[1])
          for (const w of tr.matchAll(/\b([A-Za-z_]\w*)\s*:=/g)) names.add(w[1])
        }
      } else if (top && top.kind === 'class' && stack.length === 1 && head && head[1] === 'def' && (head[2] === '__init__' || head[2] === '__new__')) {
        const d = defs.get(top.name)
        if (d && d.kind === 'class' && !d.decorated && !/metaclass/.test(lines[top.line])) {
          if (head[2] === '__new__') d.sig = null
          else {
            const decorated = i > 0 && /^\s*@/.test(lines[i - 1])
            const off = t.C.indexOf('(', t.lineStart(i) + l.indexOf('__init__'))
            const close = off >= 0 ? closing(t.C, off) : -1
            d.sig = !decorated && close > 0 ? pyParams(t.C.slice(off + 1, close), true) : null
            d.inherits = false
          }
        }
      }
      if (head) stack.push({indent: indent[i], kind: head[1], name: head[2], line: i})
    }
    for (const [name, d] of defs) if (d.kind === 'class' && d.inherits) d.sig = null

    // Imports, anywhere in the file; module-level ones also make the import graph.
    const imports = [], bindings = new Map()
    for (const m of t.C.matchAll(/^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|(?:[^\n]*\\\n)*[^\n]*)/gm)) {
      const line = t.lineAt(m.index), list = m[3].replace(/[()\\]/g, ' ')
      const items = list.split(',').map(s => s.trim()).filter(Boolean).map(s => { const p = s.split(/\s+as\s+/); return {name: p[0].trim(), as: (p[1] || p[0]).trim()} })
      const star = items.some(x => x.name === '*')
      if (star) open = true
      imports.push({line, level: m[1].length, module: m[2], items, star, top: moduleLevel[line]})
      for (const it of items) if (it.name !== '*') {
        names.add(it.as)
        const prev = bindings.get(it.as), next = {kind: 'name', level: m[1].length, module: m[2], name: it.name, line}
        bindings.set(it.as, prev && (prev.module !== next.module || prev.name !== next.name || prev.level !== next.level) ? {kind: 'ambiguous'} : next)
      }
    }
    for (const m of t.C.matchAll(/^[ \t]*import[ \t]+([^\n]+)/gm)) {
      const line = t.lineAt(m.index)
      for (const part of m[1].split(',')) {
        const p = part.trim().split(/\s+as\s+/), module = p[0].trim()
        if (!/^[\w.]+$/.test(module)) continue
        imports.push({line, level: 0, module, items: [], star: false, top: moduleLevel[line], plain: true})
        const alias = p[1] ? p[1].trim() : module
        names.add(alias.split('.')[0])
        const prev = bindings.get(alias)
        bindings.set(alias, prev && prev.module !== module ? {kind: 'ambiguous'} : {kind: 'module', level: 0, module, line})
      }
    }
    // A binding that is also assigned or defined elsewhere in the file may not
    // be the import any more: calls through it are not checked.
    const called = new Set()
    for (const m of t.C.matchAll(/(?<![\w$.])([A-Za-z_][\w.]*)\s*\(/g)) { called.add(m[1]); const k = m[1].lastIndexOf('.'); if (k > 0) called.add(m[1].slice(0, k)) }
    for (const alias of bindings.keys()) {
      if (!called.has(alias)) continue
      const a = esc(alias)
      if (new RegExp('^[ \\t]*(?:' + a + '\\s*(?::[^=\\n]*)?=(?!=)|(?:async\\s+)?def\\s+' + a + '\\b|class\\s+' + a + '\\b|for\\s+' + a + '\\s+in\\b)|\\bas\\s+' + a + '\\s*:|\\bglobal\\s+[\\w\\s,]*\\b' + a + '\\b', 'm').test(t.C))
        reassigned.add(alias)
    }
    for (const a of reassigned) bindings.delete(a)
    for (const [a, b] of [...bindings]) if (b.kind === 'ambiguous') bindings.delete(a)
    const importLines = new Set(imports.map(x => x.line))
    // Keep a call only where the name, by Python's scope rules, still means the
    // import that bound it: a parameter, local or comprehension variable with
    // the same name hides it, and so does a second binding in the same scope.
    const scopes = pyScopes(lines, raw)
    const calls = callsTo(bindings, t, importLines).filter(c => {
      const st = scopes.statementAt(c.off)
      if (!st) return false
      const head = c.alias.split('.')[0]
      if (scopes.hidden(st, c.off, head)) return false
      const r = scopes.binding(st.scope, head)
      return !!r && r.kind === 'import' && r.line === c.binding.line
    })
    const all = /^__all__\s*=\s*[[(]([^\])]*)[\])]/m.exec(t.R)
    return {lang: 'py', path, names, defs, open, imports, calls,
      exported: all ? new Set([...all[1].matchAll(/['"](\w+)['"]/g)].map(x => x[1])) : null}
  }

  // ---------------------------------------------------------------- JS / TS
  function jsParams(text) {
    const params = [], parts = spans(text, 0, text.length)
    let required = 0, rest = false
    for (const [a, z] of parts) {
      const p = text.slice(a, z).trim()
      if (p.startsWith('...')) { rest = true; break }
      const name = (/^([A-Za-z_$][\w$]*)/.exec(p) || [])[1]
      if (!name || name === 'this') return null  // destructured or typed `this`: no plain names
      params.push(name)
      if (!/[=?]/.test(p.slice(name.length).split(':')[0]) && !/^\w+\s*\?/.test(p)) required++
    }
    return {params, required, max: params.length, variadic: rest}
  }
  // Where a JS/TS name is declared again below module level: parameters of
  // functions, methods and arrows, catch variables, and const/let/var/function/
  // class declarations (destructuring included). Returns a test
  // (name, offset) => whether the name means something else at that offset.
  const JS_CONTROL = /^(?:if|for|while|switch|catch|with|return|typeof|await|new|delete|void|in|of|do|else)$/
  function jsShadows(C) {
    const ranges = new Map()
    const add = (names, from, to) => { for (const nm of names) { if (!ranges.has(nm)) ranges.set(nm, []); ranges.get(nm).push([from, to]) } }
    const idents = text => [...text.replace(/:[^,=)}\]]*/g, ' ').matchAll(/(?<![\w$.:'"])([A-Za-z_$][\w$]*)(?![\w$]*\s*:)/g)].map(m => m[1])
    // the block around an offset
    const blockAround = off => {
      let depth = 0
      for (let k = off; k >= 0; k--) { const c = C[k]; if (c === '}') depth++; else if (c === '{') { if (!depth) { const z = closing(C, k, 200000); return [k, z > 0 ? z : C.length] } depth-- } }
      return [0, C.length]
    }
    // the body after a parameter list: a block, or an arrow's expression up to its enclosing bracket or statement end
    const bodyAfter = at => {
      const m = /^\s*(?::[^={;]*)?(=>)?\s*/.exec(C.slice(at, at + 200))
      const k = at + m[0].length
      if (C[k] === '{') { const z = closing(C, k, 200000); return [k, z > 0 ? z : C.length] }
      if (!m[1]) return null
      let depth = 0, z = k
      for (; z < C.length; z++) { const c = C[z]; if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) { if (!depth) break; depth-- } else if (!depth && (c === ';' || c === '\n' && !/[,+\-*/&|?:=(]\s*$/.test(C.slice(k, z)))) break }
      return [k, z]
    }
    for (let k = 0; k < C.length; k++) {
      if (C[k] !== '(') continue
      const before = C.slice(Math.max(0, k - 40), k), word = (/([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*$/.exec(before) || [])[1]
      if (word && JS_CONTROL.test(word) && word !== 'catch') continue
      const close = closing(C, k, 20000)
      if (close < 0) continue
      if (word === 'catch') { const b = bodyAfter(close + 1); if (b) add(idents(C.slice(k + 1, close)), b[0], b[1]); continue }
      const b = bodyAfter(close + 1)
      if (!b) continue
      const arrow = /^\s*(?::[^={;]*?)?=>/.test(C.slice(close + 1, close + 200))
      if (!arrow && !word) continue  // a plain parenthesised expression followed by a block is not a function
      add(idents(C.slice(k + 1, close)), b[0], b[1])
    }
    for (const m of C.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>/g)) { const b = bodyAfter(m.index + m[0].length - 2); if (b) add([m[1]], b[0], b[1]) }
    for (const m of C.matchAll(/\b(?:const|let|var)\s+([{\[][^=;]*?[}\]]|[A-Za-z_$][\w$]*)/g)) {
      const names = /^[{\[]/.test(m[1]) ? idents(m[1].slice(1, -1)) : [m[1]]
      const [a, z] = blockAround(m.index)
      add(names, a, z)
    }
    for (const m of C.matchAll(/\b(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) { const [a, z] = blockAround(m.index); if (a > 0 || z < C.length) add([m[1]], a, z) }
    return (name, off) => (ranges.get(name) || []).some(([a, z]) => off >= a && off < z)
  }

  function summarizeJs(path, lines, raw) {
    const t = texts(lines, raw)
    const spec = (a, z) => unquote(t.R.slice(a, z))
    const exports = new Map(), imports = [], bindings = new Map(), stars = []
    let open = false, esm = false, cjs = false, cjsWhole = false
    const exp = (name, off, sig = null) => exports.set(name, {line: t.lineAt(off), sig})
    // import ... from '...'
    for (const m of t.C.matchAll(/(?:^|[;\n])[ \t]*import[ \t]+(type[ \t]+)?(?:([A-Za-z_$][\w$]*)[ \t]*,?[ \t]*)?(?:\{([^}]*)\}|\*[ \t]*as[ \t]+([A-Za-z_$][\w$]*))?[ \t\n]*from[ \t]*(Q *)/g)) {
      esm = true
      const at = m.index + m[0].lastIndexOf('Q'), s = spec(at, m.index + m[0].length), line = t.lineAt(m.index + m[0].indexOf('import'))
      const items = []
      if (m[2] && m[2] !== 'type') items.push({name: 'default', as: m[2]})
      if (m[3]) for (const part of m[3].split(',')) {
        const p = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)
        if (p[0]) items.push({name: p[0].trim(), as: (p[1] || p[0]).trim(), type: /^\s*type\s/.test(part)})
      }
      imports.push({line, spec: s, items, typeOnly: !!m[1], kind: m[4] ? 'namespace' : 'esm'})
      for (const it of items) bindings.set(it.as, {kind: 'name', spec: s, name: it.name, line})
      if (m[4]) bindings.set(m[4], {kind: 'module', spec: s, line})
    }
    // export ... from '...'
    for (const m of t.C.matchAll(/(?:^|[;\n])[ \t]*export[ \t]+(type[ \t]+)?(?:\*(?:[ \t]+as[ \t]+([A-Za-z_$][\w$]*))?|\{([^}]*)\})[ \t\n]*from[ \t]*(Q *)/g)) {
      esm = true
      const at = m.index + m[0].lastIndexOf('Q'), s = spec(at, m.index + m[0].length), line = t.lineAt(m.index + m[0].indexOf('export'))
      if (m[3] !== undefined) {
        const items = []
        for (const part of m[3].split(',')) {
          const p = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)
          if (!p[0]) continue
          items.push({name: p[0].trim(), as: (p[1] || p[0]).trim()})
          exports.set((p[1] || p[0]).trim(), {line, sig: null})
        }
        imports.push({line, spec: s, items, typeOnly: !!m[1], kind: 'reexport'})
      } else if (m[2]) { exports.set(m[2], {line, sig: null}); imports.push({line, spec: s, items: [], typeOnly: !!m[1], kind: 'namespace'}) }
      else { stars.push(s); imports.push({line, spec: s, items: [], typeOnly: !!m[1], kind: 'star'}) }
    }
    // export { a, b as c }
    for (const m of t.C.matchAll(/(?:^|[;\n])[ \t]*export[ \t]+(?:type[ \t]+)?\{([^}]*)\}(?![ \t\n]*from)/g)) {
      esm = true
      for (const part of m[1].split(',')) {
        const p = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)
        if (p[0]) exp((p[1] || p[0]).trim(), m.index)
      }
    }
    // export function / class / const / type ...
    for (const m of t.C.matchAll(/(?:^|[;\n])[ \t]*export[ \t]+(?:declare[ \t]+)?(default[ \t]+)?(?:(?:async|abstract)[ \t]+)*(function[ \t]*\*?|class|const|let|var|type|interface|enum|namespace|module)?[ \t]*([A-Za-z_$][\w$]*)?/g)) {
      esm = true
      if (m[1]) { exp('default', m.index); continue }
      if (!m[2]) { if (/export[ \t]*=/.test(m[0] + t.C.slice(m.index + m[0].length, m.index + m[0].length + 3))) open = true; continue }
      if (/^(?:const|let|var)$/.test(m[2])) {
        const rest = t.C.slice(m.index + m[0].length - (m[3] || '').length, m.index + m[0].length + 400)
        const d = /^\s*\{([^}]*)\}\s*=/.exec(rest)
        if (d) { for (const v of d[1].split(',')) { const k = (/(?:^|:)\s*([A-Za-z_$][\w$]*)\s*(?:=.*)?$/.exec(v.trim()) || [])[1]; if (k) exp(k, m.index) } continue }
        if (!m[3]) continue
        const fn = /^[A-Za-z_$][\w$]*\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\s*\*?\s*[\w$]*\s*)?(?:<[^>]*>)?\(/.exec(rest)
        let sig = null
        if (fn) { const off = m.index + m[0].length - m[3].length + fn[0].length - 1, close = closing(t.C, off); if (close > 0 && (/^\s*(?::[^=>{]+)?(?:=>|\{)/.test(t.C.slice(close + 1, close + 80)))) sig = jsParams(t.C.slice(off + 1, close)) }
        exp(m[3], m.index, sig)
      } else if (m[3]) {
        let sig = null
        if (/^function/.test(m[2])) {
          const off = t.C.indexOf('(', m.index + m[0].length), close = off >= 0 ? closing(t.C, off) : -1
          if (close > 0 && /^[\s<>\w,]*$/.test(t.C.slice(m.index + m[0].length, off))) sig = jsParams(t.C.slice(off + 1, close))
        }
        exp(m[3], m.index, sig)
      }
    }
    // CommonJS
    for (const m of t.C.matchAll(/(?<![\w$.])module\.exports[ \t]*=[ \t]*/g)) {
      cjs = true
      const after = m.index + m[0].length
      if (t.C[after] === '{') {
        const close = closing(t.C, after)
        if (close < 0) { open = true; continue }
        for (const [a, z] of spans(t.C, after + 1, close)) {
          const p = t.C.slice(a, z)
          const k = (/^(?:async\s+|get\s+|set\s+|\*\s*)?([A-Za-z_$][\w$]*)\s*(?:[:(,]|$)/.exec(p) || [])[1]
          if (k) exp(k, a)
          else if (/^\.\.\./.test(p)) open = true
        }
      } else { cjsWhole = true; exp('default', m.index) }
    }
    for (const m of t.C.matchAll(/(?<![\w$.])(?:module\.)?exports\.([A-Za-z_$][\w$]*)[ \t]*=(?!=)/g)) { cjs = true; exp(m[1], m.index) }
    if (/Object\.(?:assign|defineProperty|defineProperties)\(\s*(?:module\.)?exports\b|(?<![\w$.])(?:module\.)?exports\s*\[/.test(t.C)) open = true
    // require()
    for (const m of t.C.matchAll(/(?:const|let|var)[ \t]+(?:\{([^}]*)\}|([A-Za-z_$][\w$]*))[ \t]*=[ \t]*require[ \t]*\([ \t]*(Q *)\)([ \t]*\.[ \t]*([A-Za-z_$][\w$]*))?/g)) {
      if (m[4] && (m[1] !== undefined || /^\s*\(/.test(t.C.slice(m.index + m[0].length)))) continue  // require(x).f(...) or {a} = require(x).b
      cjs = true
      const at = m.index + m[0].indexOf('Q', m[0].indexOf('require'))
      if (!/["']/.test(t.R[at] || '')) continue  // require(Q) with a variable named Q, not a string
      const s = spec(at, at + m[3].length), line = t.lineAt(m.index)
      const items = []
      if (m[1] !== undefined) for (const part of m[1].split(',')) {
        const p = part.trim().split(':')
        const name = (/^([A-Za-z_$][\w$]*)/.exec(p[0].trim()) || [])[1]
        if (name) items.push({name, as: ((/^\s*([A-Za-z_$][\w$]*)/.exec(p[1] || '') || [])[1]) || name})
      } else if (m[5]) items.push({name: m[5], as: m[2]})
      imports.push({line, spec: s, items, typeOnly: false, kind: 'require'})
      if (m[2] && !m[5]) bindings.set(m[2], {kind: 'module', spec: s, line})
      for (const it of items) bindings.set(it.as, {kind: 'name', spec: s, name: it.name, line})
    }
    for (const alias of [...bindings.keys()])
      if (new RegExp('(?<![\\w$.])' + esc(alias) + '\\s*=(?![=>])|function\\s+' + esc(alias) + '\\b|class\\s+' + esc(alias) + '\\b').test(t.C)) bindings.delete(alias)
    const shadow = jsShadows(t.C)
    // Relative imports and anything a tsconfig path alias may map (resolved later); not node: built-ins.
    const calls = callsTo(new Map([...bindings].filter(([, b]) => !/^node:/.test(b.spec))), t, new Set(imports.map(x => x.line)))
      .filter(c => !shadow(c.alias.split('.')[0], c.off))
    return {lang: 'js', path, exports, imports, stars, calls, open, esm, cjs, cjsWhole, module: esm || cjs}
  }

  // ---------------------------------------------------------------- Java
  function summarizeJava(path, lines, raw) {
    const t = texts(lines, raw)
    const pkg = (/^[ \t]*package[ \t]+([\w.]+)[ \t]*;/m.exec(t.C) || [])[1] || ''
    const cls = path.split('/').pop().replace(/\.java$/, '')
    const imports = [], bindings = new Map(), members = new Map()
    for (const m of t.C.matchAll(/^[ \t]*import[ \t]+(static[ \t]+)?([\w.]+)[ \t]*;/gm)) {
      if (m[1]) continue
      const full = m[2], simple = full.split('.').pop()
      imports.push({line: t.lineAt(m.index), full})
      if (simple !== '*') bindings.set(simple, {full})
    }
    // Constructors and static methods of the public class, keyed by arity.
    const P = PerchPairs.paramList
    for (const m of t.C.matchAll(new RegExp('^[ \\t]*(?:public|protected)\\s+(static\\s+)?(?:final\\s+)?(?:(?:<[^>]*>\\s*)?[\\w$.<>\\[\\], ?]+\\s+)?(' + esc(cls) + '|[a-z][\\w$]*)\\s*\\(([^()]*)\\)', 'gm'))) {
      const ctor = m[2] === cls && !m[1]
      if (!ctor && !m[1]) continue
      const params = P(m[3], 'java')
      if (m[3].trim() && !params.length) continue
      const key = (ctor ? '<init>' : m[2]) + '/' + params.length
      members.set(key, members.has(key) ? null : {params, line: t.lineAt(m.index)})
    }
    const calls = []
    for (const m of t.C.matchAll(/(?<![\w$.])(?:new\s+([A-Z][\w$]*)|([A-Z][\w$]*)\s*\.\s*([a-z][\w$]*))\s*\(/g)) {
      const open = m.index + m[0].length - 1, close = closing(t.C, open)
      if (close < 0) continue
      const args = spans(t.C, open + 1, close).map(([a, z]) => ({clean: t.C.slice(a, z), raw: t.R.slice(a, z).replace(/\s*\n\s*/g, ' ')}))
      calls.push({alias: m[1] || m[2], member: m[1] ? '<init>' : m[3], line: t.lineAt(m.index), args})
      if (calls.length >= 5000) break  // large test files make thousands of calls
    }
    return {lang: 'java', path, pkg, cls, imports, bindings, members, calls}
  }

  function summarize(path, lines, raw) {
    const lang = langOf(path)
    try {
      return lang === 'py' ? summarizePython(path, lines, raw) : lang === 'js' ? summarizeJs(path, lines, raw) : lang === 'java' ? summarizeJava(path, lines, raw) : null
    } catch { return null }
  }

  // ---------------------------------------------------------------- linking
  const dirOf = p => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
  function normalize(parts) {
    const out = []
    for (const p of parts) { if (!p || p === '.') continue; if (p === '..') { if (!out.length) return null; out.pop() } else out.push(p) }
    return out.join('/')
  }
  // One edit apart (two for long names), where swapping two neighbouring letters is one edit.
  function near(a, b) {
    if (Math.abs(a.length - b.length) > 2 || a === b) return false
    const d = Array.from({length: a.length + 1}, () => new Array(b.length + 1).fill(0))
    for (let i = 0; i <= a.length; i++) d[i][0] = i
    for (let j = 0; j <= b.length; j++) d[0][j] = j
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
    return d[a.length][b.length] <= (a.length > 6 ? 2 : 1)
  }

  function link(summaries, options = {}) {
    const notes = [], byPath = new Map(), trace = []
    for (const s of summaries) if (s) byPath.set(s.path, s)
    const stats = {files: byPath.size, imports: 0, resolved: 0, calls: 0}
    const edges = new Map()  // path -> [{to, line}], module-level imports only
    const edge = (from, to, line) => { if (from === to) return; if (!edges.has(from)) edges.set(from, []); edges.get(from).push({to, line}) }
    const note = (path, line, kind, severity, certainty, title, reason, why, action, rule, related, extra = {}) =>
      notes.push({path, line: line + 1, kind, severity, certainty, title, reason, why, action, suggestion: extra.suggestion || '', rule, related, ...extra})
    const label = (path, line, text) => ({path, line: line + 1, label: text})

    // -- Python: module index. A file is reachable by every dotted suffix of its
    // path; a suffix resolves only when one file matches it.
    const pyFiles = [...byPath.values()].filter(s => s.lang === 'py')
    const pyIndex = new Map(), packages = new Set(), pyDirs = new Set()
    for (const s of pyFiles) {
      const segs = s.path.replace(/\.py$/, '').split('/')
      const isInit = segs[segs.length - 1] === '__init__'
      if (isInit) { segs.pop(); packages.add(segs.join('/')) }
      for (let k = 1; k < segs.length; k++) pyDirs.add(segs.slice(0, k).join('/'))
      for (let k = 0; k < segs.length; k++) {
        const key = segs.slice(k).join('.')
        if (!pyIndex.has(key)) pyIndex.set(key, [])
        pyIndex.get(key).push({s, root: segs.slice(0, k).join('/')})
      }
    }
    const pyModuleAt = dir => byPath.get(dir + '.py') || byPath.get(dir + '/__init__.py') || null
    function resolvePy(imp, from) {
      if (imp.level) {
        let base = dirOf(from).split('/').filter(Boolean)
        for (let k = 1; k < imp.level; k++) { if (!base.length) return null; base.pop() }
        const dir = normalize([...base, ...imp.module.split('.').filter(Boolean)])
        if (dir === null) return null
        const s = imp.module ? pyModuleAt(dir) : byPath.get((dir ? dir + '/' : '') + '__init__.py')
        return s ? {s, dir: s.path.endsWith('__init__.py') ? dirOf(s.path) : null} : pyDirs.has(dir) ? {s: null, dir} : null
      }
      const first = imp.module.split('.')[0]
      if (PY_STDLIB.has(first) || !imp.module) return null
      const found = (pyIndex.get(imp.module) || []).filter(c => {
        if (c.root && packages.has(c.root)) return false  // a folder inside a package is not an import root
        const top = (c.root ? c.root + '/' : '') + first
        return imp.module.includes('.') ? packages.has(top) || pyDirs.has(top) : true
      })
      const local = found.filter(c => !c.root || from.startsWith(c.root + '/'))
      const pick = local.length === 1 ? local[0] : found.length === 1 ? found[0] : null
      if (pick && !imp.module.includes('.') && pick.root && !from.startsWith(pick.root + '/')) return null
      return pick ? {s: pick.s, dir: pick.s.path.endsWith('__init__.py') ? dirOf(pick.s.path) : null} : null
    }

    for (const s of pyFiles) {
      const targets = new Map()  // binding -> {target summary, name}
      for (const imp of s.imports) {
        stats.imports++
        const r = resolvePy(imp, s.path)
        if (options.trace) trace.push({path: s.path, line: imp.line + 1, level: imp.level, module: imp.module, target: r ? (r.s ? r.s.path : r.dir + '/') : null})
        if (!r) continue
        stats.resolved++
        if (r.s && imp.top) edge(s.path, r.s.path, imp.line)
        if (imp.plain) continue
        for (const it of imp.items) {
          if (it.name === '*') continue
          const sub = r.dir !== null ? pyModuleAt((r.dir ? r.dir + '/' : '') + it.name) : null
          if (sub) { if (imp.top) edge(s.path, sub.path, imp.line); continue }
          if (r.dir !== null && pyDirs.has((r.dir ? r.dir + '/' : '') + it.name)) continue
          if (!r.s) {
            note(s.path, imp.line, 'Error', 'high', 'likely', 'Imported name not found',
              it.name + ' is neither a module nor a package inside ' + r.dir + '/.',
              'Python raises ImportError when this line runs.', 'Check the spelling, or add the module ' + it.name + '.py.', 'import-missing', [])
            continue
          }
          if (r.s.names.has(it.name)) { targets.set(it.as, {t: r.s, name: it.name}); continue }
          if (r.s.open) continue
          const close = [...r.s.names].find(x => near(it.name, x))
          // A package can hold compiled submodules (.so, .pyd) that are not in the review,
          // so a missing name in __init__.py is reported only as a likely typo of a defined one.
          if (r.dir !== null && (!close || it.name.startsWith('_') || close === it.name.replace(/^_+/, ''))) continue
          note(s.path, imp.line, 'Error', 'high', 'likely', 'Imported name not found',
            it.name + ' is not defined in ' + r.s.path + '.' + (close ? ' It does define ' + close + '.' : ''),
            'Python raises ImportError when this line runs, so nothing that imports this file works.',
            close ? 'Import ' + close + ' instead, or add ' + it.name + ' to ' + r.s.path + '.' : 'Check the spelling, or define ' + it.name + ' in ' + r.s.path + '.',
            'import-missing', [label(r.s.path, 0, 'Module ' + r.s.path)], close ? {suggestion: close} : {})
        }
      }
      // Calls into other files: name(...) for imported names, alias.f(...) for modules.
      for (const c of s.calls) {
        let target, name
        if (c.member && c.binding.kind === 'name') {
          // `from pkg import mod` then mod.f(): follow it only when mod is a submodule.
          const r = resolvePy({level: c.binding.level, module: c.binding.module, items: []}, s.path)
          const sub = r && r.dir !== null ? pyModuleAt((r.dir ? r.dir + '/' : '') + c.binding.name) : null
          if (!sub) continue
          target = sub; name = c.member
        } else if (c.member) {
          const r = resolvePy({level: 0, module: c.binding.module, items: []}, s.path)
          if (!r || !r.s) continue
          target = r.s; name = c.member
        } else {
          const tg = targets.get(c.alias)
          if (!tg) continue
          target = tg.t; name = tg.name
        }
        const d = target.defs.get(name)
        if (!d || c.expectsError) continue
        stats.calls++
        const where = target.path + ', line ' + (d.line + 1), rel = [label(target.path, d.line, (d.kind === 'class' ? 'class ' : 'def ') + name + ' in ' + target.path)]
        const shown = c.member ? c.alias + '.' + name : c.alias
        if (!d.sig) continue
        const args = c.args
        const sure = d.kind === 'class' ? 'likely' : 'confirmed'
        const what = d.kind === 'class' ? name + '()' : name
        const err = bindCall(d.sig, args.map(a => a.clean.trim() || 'Q'))
        if (err) {
          note(s.path, c.line, 'Bug risk', 'high', sure, err.title, what + ' ' + err.text + ' (' + where + ').',
            'Python raises TypeError when this line runs.', err.action.replace('the definition', target.path), 'cross-file-arg-count', rel)
          continue
        }
        const plainOnly = args.every(a => !/^\s*\*|^\s*[A-Za-z_]\w*\s*=(?!=)/.test(a.clean))
        if (plainOnly && !c.reflected && args.length >= 2) {
          const m = PerchPairs.judge(shown, d.sig.params, args.map(a => a.raw), 'in ' + where, PerchModel)
          if (m) notes.push({...m, path: s.path, line: c.line + 1, severity: m.falseAlarms && m.falseAlarms.count * 2000 <= m.falseAlarms.of ? 'high' : 'medium', rule: 'ml-argument-order', related: rel})
        }
      }
    }

    // -- JavaScript / TypeScript
    // Path aliases from the nearest tsconfig.json or jsconfig.json above the importing file: "paths"
    // patterns (one * each, longest prefix first, as TypeScript picks them), then plain baseUrl.
    const configs = (options.configs || []).slice().sort((a, b) => b.dir.length - a.dir.length)
    const within = (dir, path) => !dir || path.startsWith(dir + '/')
    const join = (...parts) => normalize(parts.filter(x => x !== '' && x != null).join('/').split('/'))
    function aliasTargets(from, spec) {
      const cfg = configs.find(c => within(c.dir, from))
      if (!cfg) return []
      const root = join(cfg.dir, cfg.baseUrl || '.') ?? cfg.dir
      const out = []
      const keys = Object.keys(cfg.paths).sort((a, b) => b.replace('*', '').length - a.replace('*', '').length)
      for (const k of keys) {
        const star = k.indexOf('*')
        let rest = null
        if (star < 0) { if (spec === k) rest = '' }
        else if (spec.startsWith(k.slice(0, star)) && spec.endsWith(k.slice(star + 1)) && spec.length >= k.length - 1) rest = spec.slice(star, spec.length - (k.length - star - 1))
        if (rest === null) continue
        for (const t of cfg.paths[k]) { const p = join(root, t.replace('*', rest)); if (p !== null) out.push(p) }
        break
      }
      if (!out.length && cfg.baseUrl != null) { const p = join(root, spec); if (p !== null) out.push(p) }
      return out
    }
    const candidates = base => {
      const stem = base.replace(/\.(?:m|c)?js$|\.jsx$/, '')
      return [base, base + '.ts', base + '.tsx', base + '.js', base + '.jsx', base + '.mjs', base + '.cjs', stem + '.ts', stem + '.tsx', stem + '.d.ts',
        base + '/index.ts', base + '/index.tsx', base + '/index.js', base + '/index.jsx', base + '/index.mjs']
    }
    const jsResolve = (from, spec) => {
      if (!/^\.{1,2}\//.test(spec)) {
        for (const base of aliasTargets(from, spec)) for (const c of candidates(base)) { const s = byPath.get(c); if (s && s.lang === 'js') return s }
        return null
      }
      const base = normalize([...dirOf(from).split('/'), ...spec.split('/')])
      if (base === null) return null
      for (const c of candidates(base)) { const s = byPath.get(c); if (s && s.lang === 'js') return s }
      return null
    }
    const exportCache = new Map()
    function exportsOf(s, seen = new Set()) {
      if (exportCache.has(s.path)) return exportCache.get(s.path)
      if (seen.has(s.path)) return {names: new Set(), open: true}
      seen.add(s.path)
      const names = new Set(s.exports.keys())
      let open = s.open || (!s.module)
      for (const spec of s.stars) {
        const t = jsResolve(s.path, spec)
        if (!t) { open = true; continue }
        const sub = exportsOf(t, seen)
        for (const n of sub.names) if (n !== 'default') names.add(n)
        if (sub.open) open = true
      }
      const out = {names, open}
      exportCache.set(s.path, out)
      return out
    }
    // The facts for an exported name: from the file itself, or through export {a as b} from,
    // a re-exported import, or export * from (never for default), as far as the chain goes.
    function factOf(t, name, seen = new Set()) {
      if (!t || !t.facts || seen.has(t.path + '\0' + name) || seen.size > 20) return null
      seen.add(t.path + '\0' + name)
      const own = t.facts.fns && t.facts.fns[name]
      if (own) return {fact: own, file: t}
      const re = t.facts.reexports && t.facts.reexports[name]
      if (re) return factOf(jsResolve(t.path, re.spec), re.name, seen)
      if (name !== 'default') for (const spec of t.facts.stars || []) {
        const hit = factOf(jsResolve(t.path, spec), name, seen)
        if (hit) return hit
      }
      return null
    }
    const jsFiles = [...byPath.values()].filter(s => s.lang === 'js')
    for (const s of jsFiles) {
      for (const imp of s.imports) {
        const relative = /^\.{1,2}\//.test(imp.spec)
        const t = jsResolve(s.path, imp.spec)
        if (!relative && !t) continue  // a package, or an alias with no file in this review
        stats.imports++
        if (!t) continue
        stats.resolved++
        if (!imp.typeOnly && !imp.items.every(i => i.type)) edge(s.path, t.path, imp.line)
        const ex = exportsOf(t)
        if (ex.open) continue
        for (const it of imp.items) {
          if (ex.names.has(it.name)) continue
          if (it.name === 'default' && (t.cjs && !t.esm)) continue
          if (imp.kind === 'require' && t.cjsWhole) continue
          if (imp.kind === 'require' && !t.cjs) continue
          const close = [...ex.names].find(x => near(it.name, x))
          const esmTarget = t.esm && !t.cjs
          note(s.path, imp.line, imp.kind === 'require' ? 'Bug risk' : 'Error', 'high', esmTarget && imp.kind !== 'require' ? 'likely' : 'possible',
            it.name === 'default' ? 'No default export' : 'Imported name not found',
            (it.name === 'default' ? t.path + ' has no default export.' : it.name + ' is not exported by ' + t.path + '.') + (close ? ' It exports ' + close + '.' : ''),
            imp.kind === 'require' ? 'The value is undefined, so the first use fails far from this line.' : 'The module fails to load, or the value is undefined after bundling.',
            close ? 'Import ' + close + ' instead, or export ' + it.name + ' from ' + t.path + '.' : 'Check the spelling, or add the export to ' + t.path + '.',
            'import-missing', [label(t.path, 0, 'Module ' + t.path)], close ? {suggestion: close} : {})
        }
      }
      for (const c of s.calls) {
        if (c.member && c.binding.kind === 'name') continue  // a method on an imported object: its type is unknown
        const t = jsResolve(s.path, c.binding.spec), name = c.member || c.binding.name
        if (!t) continue
        // Facts from the other file's syntax tree: an async function's Promise or a function that
        // returns nothing, used here as a condition or a value, directly or through a variable that
        // still holds the call's result (docs/semantic.js).
        const hit = factOf(t, name)
        const callee = c.member ? c.alias + '.' + c.member : c.alias
        if (hit) for (const use of (s.facts && s.facts.uses || []).filter(u => (u.callLine ?? u.line) === c.line && u.name === callee)) {
          const {fact, file} = hit, shown = c.member ? c.alias + '.' + name : c.alias, where = file.path + ', line ' + (fact.line + 1)
          const via = use.via ? use.via + ' holds the result of ' + shown + ' (line ' + (c.line + 1) + '). ' : ''
          const promise = fact.async || fact.returns === 'promise'
          if (promise && (use.how === 'condition' || use.how === 'member'))
            note(s.path, use.line, 'Bug risk', 'high', 'likely', use.how === 'condition' ? 'Promise used as a condition' : 'Property read from a Promise',
              via + shown + (fact.async ? ' is async (' : ' returns a Promise (') + where + ')' + (fact.async ? ', so it returns a Promise' : '') + (use.how === 'condition' ? ', which is always truthy.' : ', not the value it resolves to.'),
              use.how === 'condition' ? 'The check always passes, whatever the function decides.' : 'The property is undefined, so the code after it works with the wrong value.',
              'Add await (inside an async function), or use .then().', 'promise-misuse', [label(file.path, fact.line, name + ' in ' + file.path)])
          else if (!promise && !fact.returnsValue && !fact.alwaysThrows && use.how !== 'then' && !use.via)
            note(s.path, use.line, 'Bug risk', 'medium', 'likely', 'Result of a function that returns nothing',
              shown + ' (' + where + ') never returns a value, so this ' + (use.how === 'condition' ? 'test is always false.' : 'gets undefined.'),
              'A missing return in the function, or a call to the wrong function, usually explains this.', 'Return the value from ' + name + ' in ' + file.path + ', or stop using its result.', 'void-result', [label(file.path, fact.line, name + ' in ' + file.path)])
        }
        const e = t.exports.get(name)
        if (!e) continue
        stats.calls++
        if (!e.sig || c.args.length < 2 || c.reflected) continue
        const m = PerchPairs.judge(c.member ? c.alias + '.' + name : c.alias, e.sig.params, c.args.map(a => a.raw), 'in ' + t.path + ', line ' + (e.line + 1), PerchModel)
        if (m) notes.push({...m, path: s.path, line: c.line + 1, severity: m.falseAlarms && m.falseAlarms.count * 2000 <= m.falseAlarms.of ? 'high' : 'medium', rule: 'ml-argument-order',
          related: [label(t.path, e.line, name + ' in ' + t.path)]})
      }
    }
    // -- Java: constructors and static methods of classes in other files.
    const javaFiles = [...byPath.values()].filter(s => s.lang === 'java')
    const classes = new Map()
    for (const s of javaFiles) classes.set((s.pkg ? s.pkg + '.' : '') + s.cls, s)
    for (const s of javaFiles) {
      for (const c of s.calls) {
        const full = s.bindings.has(c.alias) ? s.bindings.get(c.alias).full : (s.pkg ? s.pkg + '.' : '') + c.alias
        const t = classes.get(full)
        if (!t || t === s) continue
        const member = t.members.get(c.member + '/' + c.args.length)
        if (!member) continue
        stats.calls++
        const shown = c.member === '<init>' ? 'new ' + c.alias : c.alias + '.' + c.member
        const m = PerchPairs.judge(shown, member.params, c.args.map(a => a.raw), 'in ' + t.path + ', line ' + (member.line + 1), PerchModel)
        if (m) notes.push({...m, path: s.path, line: c.line + 1, severity: m.falseAlarms && m.falseAlarms.count * 2000 <= m.falseAlarms.of ? 'high' : 'medium', rule: 'ml-argument-order',
          related: [label(t.path, member.line, shown + ' in ' + t.path)]})
      }
    }

    // -- Circular imports (module-level imports only), one note per cycle.
    const index = new Map(), low = new Map(), onStack = new Set(), stack = [], comps = []
    let counter = 0
    const strong = v => {
      index.set(v, counter); low.set(v, counter); counter++; stack.push(v); onStack.add(v)
      for (const {to} of edges.get(v) || []) {
        if (!index.has(to)) { strong(to); low.set(v, Math.min(low.get(v), low.get(to))) }
        else if (onStack.has(to)) low.set(v, Math.min(low.get(v), index.get(to)))
      }
      if (low.get(v) === index.get(v)) {
        const comp = []
        let w
        do { w = stack.pop(); onStack.delete(w); comp.push(w) } while (w !== v)
        if (comp.length > 1) comps.push(comp)
      }
    }
    if (edges.size < 5000) for (const v of [...edges.keys()].sort()) if (!index.has(v)) strong(v)
    for (const comp of comps) {
      const inComp = new Set(comp), first = [...comp].sort()[0]
      // Walk one cycle through the component, starting at its first file.
      const path = [first], seen = new Set([first])
      let cur = first, closed = false
      for (let step = 0; step < 50; step++) {
        const next = (edges.get(cur) || []).filter(e => inComp.has(e.to)).sort((a, b) => a.to < b.to ? -1 : 1)
        const back = next.find(e => e.to === first && path.length > 1)
        if (back) { closed = true; break }
        const fresh = next.find(e => !seen.has(e.to))
        if (!fresh) break
        path.push(fresh.to); seen.add(fresh.to); cur = fresh.to
      }
      if (!closed) continue
      const show = p => {
        const segs = p.split('/')
        for (let k = segs.length - 1; k >= 0; k--) {
          const tail = segs.slice(k).join('/')
          if (/^(?:__init__\.py|index\.\w+)$/.test(tail)) continue
          if (path.filter(q => q === p || q.endsWith('/' + tail) || q === tail).length === 1) return tail
        }
        return p
      }
      const firstEdge = (edges.get(first) || []).find(e => e.to === path[1])
      const backEdge = (edges.get(path[path.length - 1]) || []).find(e => e.to === first)
      note(first, firstEdge.line, 'Cleanup', 'low', 'possible', 'Circular import',
        'These files import each other at load time: ' + [...path, first].map(show).join(' → ') + '.' + (comp.length > path.length ? ' ' + comp.length + ' files are tangled in total.' : ''),
        'Whichever file loads first sees the other half-initialised, so a name it needs may not exist yet. The result can depend on import order.',
        'Move the shared code into a module both can import, or import inside the function that needs it.', 'import-cycle',
        path.slice(1).map((p, k) => label(p, ((edges.get(p) || []).find(e => e.to === (path[k + 2] || first)) || {line: 0}).line, 'imports ' + show(path[k + 2] || first))).concat(backEdge ? [] : []))
    }
    return options.trace ? {notes, stats, trace} : {notes, stats}
  }


  // ---------------------------------------------------------------- Python calls in one file
  // Resolves each call to the definition Python would actually call, following
  // its scope rules (LEGB, class bodies invisible to methods, global and
  // nonlocal, comprehensions and lambdas with their own names), and binds the
  // arguments. A name with more than one possible value (assigned, imported,
  // defined twice, decorated, rebound through global/nonlocal, or in a module
  // that uses exec/globals()) is left alone.
  const PY_KEYWORD = /^(?:if|elif|else|while|for|try|except|finally|with|def|class|lambda|return|yield|raise|assert|pass|break|continue|import|from|global|nonlocal|del|async|await|match|case|not|and|or|is|in|print)$/
  function targetNames(text, out) {
    let t = text.trim()
    while (/^[([]/.test(t) && closing(t, 0) === t.length - 1) t = t.slice(1, -1).trim()
    for (const [a, z] of spans(t, 0, t.length)) {
      const part = t.slice(a, z).trim().replace(/^\*/, '').trim()
      if (/^[A-Za-z_]\w*$/.test(part)) out.push(part)
      else if (/^[([]/.test(part) && closing(part, 0) === part.length - 1) targetNames(part, out)  // (a, b) or [a, b], not (a)[0]
    }
    return out
  }
  function topLevelSplit(text, isSep) {
    const parts = []
    let depth = 0, from = 0
    for (let k = 0; k < text.length; k++) {
      const c = text[k]
      if ('([{'.includes(c)) depth++
      else if (')]}'.includes(c)) depth = Math.max(0, depth - 1)
      else if (!depth) { const n = isSep(text, k); if (n) { parts.push(text.slice(from, k)); from = k + n; k += n - 1 } }
    }
    parts.push(text.slice(from))
    return parts
  }
  const assignAt = (t, k) => t[k] === '=' && !'=!<>:+-*/%&|^@'.includes(t[k - 1] || '') && t[k + 1] !== '=' ? 1 : 0
  const semicolonAt = (t, k) => t[k] === ';' ? 1 : 0

  // The scope index of one Python file, shared by the same-file call check
  // (pythonCalls) and the cross-file call collector (summarizePython). The last
  // result is kept, since both read the same file one after the other.
  let scopeMemo = null
  function pyScopes(lines, raw) {
    const text = raw.join('\n')
    if (scopeMemo && scopeMemo.text === text) return scopeMemo.value
    const value = buildScopes(lines, raw)
    scopeMemo = {text, value}
    return value
  }
  // exec(code) or exec(code, globals()) can define module names; exec(code, namespace) cannot.
  function execRebinds(C) {
    for (const m of C.matchAll(/(?<![\w.])exec\s*\(/g)) {
      const open = m.index + m[0].length - 1, close = closing(C, open)
      if (close < 0) return true
      const args = spans(C, open + 1, close)
      if (args.length < 2 || /\b(?:globals|locals|vars)\s*\(|__dict__/.test(C.slice(args[1][0], args[1][1]))) return true
    }
    return false
  }
  function buildScopes(lines, raw) {
    const t = texts(lines, raw), C = t.C, n = lines.length
    const start = new Array(n).fill(true), indent = new Array(n).fill(0)
    let depth = 0
    for (let i = 0; i < n; i++) {
      if (depth > 0 || (i > 0 && /\\\s*$/.test(lines[i - 1]))) start[i] = false
      indent[i] = lines[i].match(/^\s*/)[0].replace(/\t/g, '        ').length
      for (const c of lines[i]) { if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth = Math.max(0, depth - 1) }
    }
    // Only writes can rebind a module name behind the reader's back; reads of globals() or sys.modules cannot.
    const dynamic = execRebinds(C) || /\b(?:globals|vars|locals)\s*\(\s*\)\s*\[[^\]\n]*\]\s*=(?!=)|\bglobals\s*\(\s*\)\s*\.\s*(?:update|setdefault)\b|\bsetattr\s*\(\s*sys\.modules\b|\bsys\.modules\s*\[\s*__name__\s*\]\s*(?:\.\s*\w+\s*=(?!=)|\.__dict__)|^\s*from\s+\S+\s+import\s+\*/m.test(C)
    const module = {kind: 'module', parent: null, names: new Map(), globals: new Set(), nonlocals: new Set(), indent: -1}
    const scopes = [module], globalNames = new Set(), nonlocalNames = new Set()
    const statements = []
    const bind = (scope, name, rec) => { if (!scope.names.has(name)) scope.names.set(name, []); scope.names.get(name).push(rec) }

    let stack = [module]
    for (let i = 0; i < n; i++) {
      if (!start[i] || !lines[i].trim()) continue
      let end = i
      while (end + 1 < n && !start[end + 1]) end++
      const from = t.lineStart(i), to = t.lineStart(end) + lines[end].length
      while (stack.length > 1 && indent[i] <= stack[stack.length - 1].indent) stack.pop()
      let scope = stack[stack.length - 1]
      const text = C.slice(from, to)
      const tr = text.trim()
      // decorators belong to the next definition
      if (tr.startsWith('@')) { statements.push({from, to, scope, decorator: true}); continue }
      const head = /^(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/.exec(tr)
      if (head) {
        const decorators = []
        for (let k = i - 1; k >= 0 && (/^\s*@/.test(lines[k]) || !start[k]); k--) { const d = /^\s*@\s*([\w.]+)/.exec(lines[k]); if (d) decorators.push(d[1]) }
        const off = C.indexOf(head[1] === 'def' ? '(' : head[2], from + text.indexOf(head[2]))
        let sig = null, bases = null, headerEnd = from + text.length
        if (head[1] === 'def') {
          const close = off >= 0 ? closing(C, off) : -1
          if (close > 0) {
            sig = {text: C.slice(off + 1, close)}
            const colon = C.indexOf(':', close)
            if (colon >= 0) headerEnd = colon + 1
          }
        } else {
          const after = from + text.indexOf(head[2]) + head[2].length
          const m = /^\s*\(/.exec(C.slice(after, after + 40))
          if (m) {
            const open = after + m[0].length - 1, close = closing(C, open)
            if (close > 0) { bases = C.slice(open + 1, close); const colon = C.indexOf(':', close); if (colon >= 0) headerEnd = colon + 1 }
          } else { const colon = C.indexOf(':', after); if (colon >= 0) headerEnd = colon + 1 }
        }
        const inner = {kind: head[1], name: head[2], parent: scope, names: new Map(), globals: new Set(), nonlocals: new Set(), indent: indent[i], line: i, decorators, sig, bases}
        bind(scope, head[2], {kind: head[1], scope: inner, line: i})
        scopes.push(inner)
        if (head[1] === 'def' && sig) for (const p of pyParams(sig.text, false).list) bind(inner, p.name, {kind: 'param'})
        statements.push({from, to: headerEnd, scope, head: inner})
        if (headerEnd < to && C.slice(headerEnd, to).trim()) statements.push({from: headerEnd, to, scope: inner, body: true})
        stack.push(inner)
        continue
      }
      statements.push({from, to, scope})
    }

    // Names bound by each statement.
    for (const st of statements) {
      if (st.head || st.decorator) continue
      const scope = st.scope
      const fnScope = scope
      for (const seg of topLevelSplit(C.slice(st.from, st.to), semicolonAt)) {
        const s = seg.trim()
        if (!s) continue
        let m
        for (const w of s.matchAll(/([A-Za-z_]\w*)\s*:=/g)) bind(fnScope, w[1], {kind: 'value'})
        if ((m = /^(?:async\s+)?for\s+([\s\S]+?)\s+in\b/.exec(s))) targetNames(m[1], []).forEach(x => bind(scope, x, {kind: 'value'}))
        else if (/^(?:async\s+)?with\b/.test(s)) for (const w of s.matchAll(/\bas\s+(\([^)]*\)|[A-Za-z_]\w*)/g)) targetNames(w[1], []).forEach(x => bind(scope, x, {kind: 'value'}))
        else if ((m = /^except\b[\s\S]*\bas\s+([A-Za-z_]\w*)/.exec(s))) bind(scope, m[1], {kind: 'value'})
        else if ((m = /^import\s+([\s\S]+)/.exec(s))) {
          for (const part of m[1].split(',')) { const q = part.trim().split(/\s+as\s+/); const nm = (q[1] || q[0].split('.')[0]).trim(); if (/^\w+$/.test(nm)) bind(scope, nm, {kind: 'import', line: t.lineAt(st.from)}) }
        } else if ((m = /^from\s+\S+\s+import\s+([\s\S]+)/.exec(s))) {
          for (const part of m[1].replace(/[()\\]/g, ' ').split(',')) { const q = part.trim().split(/\s+as\s+/); const nm = (q[1] || q[0]).trim(); if (/^\w+$/.test(nm)) bind(scope, nm, {kind: 'import', line: t.lineAt(st.from)}) }
        } else if ((m = /^global\s+([\s\S]+)/.exec(s))) m[1].split(',').forEach(x => { x = x.trim(); scope.globals.add(x); globalNames.add(x) })
        else if ((m = /^nonlocal\s+([\s\S]+)/.exec(s))) m[1].split(',').forEach(x => { x = x.trim(); scope.nonlocals.add(x); nonlocalNames.add(x) })
        else if ((m = /^del\s+([\s\S]+)/.exec(s))) targetNames(m[1], []).forEach(x => bind(scope, x, {kind: 'value'}))
        else if (/^case\b/.test(s)) for (const w of s.matchAll(/[A-Za-z_]\w*/g)) bind(scope, w[0], {kind: 'value'})
        else if ((m = /^type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*=/.exec(s))) bind(scope, m[1], {kind: 'value'})
        else if ((m = /^([A-Za-z_]\w*)\s*(?:\/\/|\*\*|>>|<<|[-+*/%&|^@])=/.exec(s))) bind(scope, m[1], {kind: 'value'})
        else if ((m = /^([A-Za-z_]\w*)\s*:(?!=)/.exec(s)) && !PY_KEYWORD.test(m[1])) bind(scope, m[1], {kind: 'value'})
        else {
          const parts = topLevelSplit(s, assignAt)
          if (parts.length > 1 && !/^(?:if|elif|while|return|assert|yield|raise|print)\b/.test(s))
            for (const target of parts.slice(0, -1)) targetNames(target.split(':')[0], []).forEach(x => bind(scope, x, {kind: 'value'}))
        }
      }
    }

    // The one binding a name has at a statement in `scope` (a def, class,
    // import, parameter or value record), or null when Python could see more
    // than one value there or none at all.
    const binding = (scope, name) => {
      let cur = scope, first = true
      while (cur) {
        if (cur.nonlocals.has(name)) return null
        if (cur.globals.has(name)) { cur = module; first = false }
        if ((first || cur.kind !== 'class') && cur.names.has(name)) {
          const recs = cur.names.get(name)
          if (recs.length !== 1) return null
          if (cur === module && (globalNames.has(name) || dynamic)) return null
          if (cur !== module && nonlocalNames.has(name)) return null
          return recs[0]
        }
        if (cur === module) return null
        cur = cur.parent; first = false
      }
      return null
    }
    // What a called name refers to: a def/class record, or null.
    const resolve = (scope, name) => { const r = binding(scope, name); return r && (r.kind === 'def' || r.kind === 'class') ? r : null }
    // The statement that holds a source offset (statements are in order and do not overlap).
    const starts = statements.map(st => st.from)
    const statementAt = off => {
      let lo = 0, hi = statements.length - 1, found = -1
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= off) { found = mid; lo = mid + 1 } else hi = mid - 1 }
      return found >= 0 && off < statements[found].to ? statements[found] : null
    }
    const callable = (def, dropFirst) => {
      const ds = def.decorators
      if (ds.length > 1 || (ds.length === 1 && !/^(?:staticmethod|classmethod)$/.test(ds[0]))) return null
      if (!def.sig) return null
      const drop = dropFirst && ds[0] !== 'staticmethod'
      return pyParams(def.sig.text, drop)
    }
    const classSig = (cls, seen = new Set()) => {
      if (seen.has(cls) || cls.decorators.length) return null
      seen.add(cls)
      if (cls.bases && /metaclass|\*/.test(cls.bases)) return null
      const own = name => { const r = cls.names.get(name); return r ? (r.length === 1 && r[0].kind === 'def' ? r[0] : false) : undefined }
      if (own('__new__') !== undefined || own('__call__') === false) return null
      const init = own('__init__')
      if (init === false) return null
      const baseList = cls.bases ? cls.bases.split(',').map(b => b.trim()).filter(b => b && b !== 'object') : []
      if (init) return baseList.every(b => { const r = /^[A-Za-z_]\w*$/.test(b) && resolve(cls.parent, b); return r && r.kind === 'class' && classSig(r.scope, seen) }) ? callable(init.scope, true) : null
      if (!baseList.length) return {list: [], params: [], required: 0, max: 0, variadic: false, varkw: false, kwonly: [], names: []}
      if (baseList.length !== 1) return null
      const r = /^[A-Za-z_]\w*$/.test(baseList[0]) && resolve(cls.parent, baseList[0])
      return r && r.kind === 'class' ? classSig(r.scope, seen) : null
    }
    // A comprehension or lambda around `off` that binds `name` hides the outer one.
    // Calls are checked in order through each statement, so the bracket stack, the names each
    // bracket's comprehensions bind, and the statement's lambdas are kept between calls instead of
    // being rescanned from the statement start (that was quadratic in one long statement).
    const hiddenState = new Map(), forNames = new Map()
    const hidden = (st, off, name) => {
      let h = hiddenState.get(st)
      if (!h || off < h.pos) { h = {pos: st.from, opens: [], lambdas: null}; hiddenState.set(st, h) }
      for (let k = h.pos; k < off; k++) { const c = C[k]; if ('([{'.includes(c)) h.opens.push(k); else if (')]}'.includes(c)) h.opens.pop() }
      h.pos = off
      for (const o of h.opens) {
        let names = forNames.get(o)
        if (!names) {
          const close = closing(C, o), group = C.slice(o, close > 0 ? close : st.to)
          names = new Set()
          for (const m of group.matchAll(/\bfor\s+([\s\S]+?)\s+in\b/g)) for (const n of targetNames(m[1], [])) names.add(n)
          forNames.set(o, names)
        }
        if (names.has(name)) return true
      }
      if (!h.lambdas) h.lambdas = [...C.slice(st.from, st.to).matchAll(/\blambda\b([^:]*):/g)]
        .map(m => [st.from + m.index + m[0].length, m[1].split(',').map(p => p.replace(/^\s*\*{0,2}/, '').split('=')[0].trim())])
      return h.lambdas.some(([end, params]) => end <= off && params.includes(name))
    }

    // A method whose body is only a docstring, pass, ..., or a raise is a placeholder.
    const abstract = def => {
      const body = statements.filter(s => s.scope === def && !s.head && !s.decorator).map(s => C.slice(s.from, s.to).trim()).filter(x => x && !/^Q\s*$/.test(x))
      return body.length <= 1 && (!body.length || /^(?:pass|\.\.\.|raise\b)/.test(body[0])) || def.decorators.some(d => /abstract/.test(d))
    }
    return {t, C, statements, binding, resolve, statementAt, callable, classSig, hidden, abstract, module}
  }

  function pythonCalls(lines, raw) {
    const {t, C, statements, resolve, callable, classSig, hidden, abstract} = pyScopes(lines, raw)
    const out = [], rawLines = t.R.split('\n')
    for (const st of statements) {
      const text = C.slice(st.from, st.to)
      for (const m of text.matchAll(/(?<![\w.])((?:[A-Za-z_]\w*\.)?[A-Za-z_]\w*)\s*\(/g)) {
        const chain = m[1], off = st.from + m.index
        const before = C.slice(Math.max(0, off - 12), off)
        if (/\b(?:def|class)\s+$/.test(before)) continue
        const dot = chain.indexOf('.')
        let target = null, sig = null, certainty = 'confirmed', name = chain
        if (dot < 0) {
          if (PY_KEYWORD.test(chain) || hidden(st, off, chain)) continue
          const r = resolve(st.scope, chain)
          if (!r) continue
          if (r.kind === 'def') { sig = callable(r.scope, false); if (r.scope.parent && r.scope.parent.kind === 'class') sig = null }
          else { sig = classSig(r.scope); certainty = 'likely'; name = chain + '()' }
          target = r
        } else {
          // self.method(...) inside a method of the same class
          const obj = chain.slice(0, dot), meth = chain.slice(dot + 1)
          let fn = st.scope
          if (fn.kind !== 'def' || !fn.parent || fn.parent.kind !== 'class' || !fn.sig) continue
          const ps = pyParams(fn.sig.text, false).list
          if (!ps.length || ps[0].name !== obj || obj !== 'self' || fn.decorators.length) continue
          if ((fn.names.get('self') || []).length !== 1 || hidden(st, off, 'self')) continue
          const cls = fn.parent, recs = cls.names.get(meth)
          if (!recs || recs.length !== 1 || recs[0].kind !== 'def') continue
          if (new RegExp('\\bself\\.' + meth + '\\s*=(?!=)').test(C)) continue
          if (abstract(recs[0].scope)) continue  // subclasses replace it, usually with other parameters
          sig = callable(recs[0].scope, true)
          target = recs[0]; certainty = 'likely'; name = chain
        }
        if (!sig || !sig.list) continue
        const open = off + m[0].length - 1, close = closing(C, open)
        if (close < 0) continue
        const line = t.lineAt(off)
        if (EXPECTS_ERROR.test(rawLines.slice(Math.max(0, line - 3), line + 1).join('\n'))) continue
        // A masked multi-line string is blank in C but still an argument.
        const args = spans(C, open + 1, close, t.R).map(([a, z]) => C.slice(a, z).trim() || 'Q')
        const err = bindCall(sig, args)
        if (err) out.push({line, certainty, title: err.title, reason: name + ' ' + err.text + ' (line ' + (target.line + 1) + ').', action: err.action, defLine: target.line})
      }
    }
    return out
  }

  return {summarize, link, langOf, pythonCalls, bindCall, pyScopes}
})()
