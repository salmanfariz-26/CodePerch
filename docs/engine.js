// CodePerch review engine v3.3. Shared by the web worker, the Node checks and
// JavaScriptCore on macOS. Source text is data: it is parsed and scanned,
// never executed. Each finding carries a certainty:
//   confirmed - the language itself rejects this, or the result is certain
//   likely    - a well-known bug or risk pattern; rarely intentional
//   possible  - worth a look; the ML model and context-dependent checks
globalThis.PerchEngine = (() => {
  const jsTypes = /^(js|ts|jsx|tsx|mjs|cjs)$/
  const SEVERITY = {high: 0, medium: 1, low: 2, info: 3}
  const CERTAINTY = {confirmed: 0, likely: 1, possible: 2}

  // ---- masking: strings and comments become placeholders, columns are kept
  // Finds the end of a template literal from position i. `st` is a stack carried across lines: 'T'
  // for template text, a number for the brace depth inside ${...}, where strings and nested
  // templates can appear. Returns the index just after the closing backtick, or -1 (still open).
  function templateEnd(line, i, st) {
    while (i < line.length) {
      const top = st[st.length - 1], c = line[i]
      if (top === 'T') {
        if (c === '\\') i += 2
        else if (c === '`') { st.pop(); i++; if (!st.length) return i }
        else if (c === '$' && line[i + 1] === '{') { st.push(0); i += 2 }
        else i++
      } else if (c === '`') { st.push('T'); i++ }
      else if (c === '"' || c === "'") { i++; while (i < line.length && line[i] !== c) i += line[i] === '\\' ? 2 : 1; i++ }
      else if (c === '{') { st[st.length - 1]++; i++ }
      else if (c === '}') { if (top === 0) st.pop(); else st[st.length - 1]--; i++ }
      else i++
    }
    return -1
  }
  function clean(lines, python) {
    let block = '', quote = ''  // quote: a string continued with a trailing backslash
    const tpl = []  // open template literal (see templateEnd)
    return lines.map((line, row) => {
      let out = '', i = 0
      if (row === 0 && !python && line.startsWith('#!')) return ''  // a shebang line is not code
      if (quote) {
        while (i < line.length) {
          if (line[i] === '\\') i += 2
          else if (line[i++] === quote) { quote = ''; break }
        }
        if (quote && !line.endsWith('\\')) quote = ''  // the string was never closed: stop carrying it
        out = ' '.repeat(Math.min(i, line.length))
      }
      for (; i < line.length;) {
        if (tpl.length) {
          const end = templateEnd(line, i, tpl)
          if (end < 0) return out + ' '.repeat(line.length - i)
          out += ' '.repeat(end - i)
          i = end
        } else if (block) {
          const end = line.indexOf(block, i)
          if (end < 0) return out + ' '.repeat(line.length - i)
          out += ' '.repeat(end + block.length - i)
          i = end + block.length
          block = ''
        } else if (python ? line[i] === '#' : line.startsWith('//', i)) break
        else if (!python && line.startsWith('/*', i)) { block = '*/'; i += 2; out += '  ' }
        else if (python && (line.startsWith('"""', i) || line.startsWith("'''", i))) {
          block = line.slice(i, i + 3); i += 3; out += '   '
        } else if (line.charCodeAt(i) === 96 && !python) {
          tpl.push('T'); i++; out += ' '
        } else if (line[i] === '"' || line[i] === "'") {
          const q = line[i], start = i++
          let closed = false
          while (i < line.length) {
            if (line[i] === '\\') i += 2
            else if (line[i++] === q) { closed = true; break }
          }
          if (!closed && line.endsWith('\\')) quote = q
          out += 'Q'.padEnd(Math.min(i, line.length) - start)
        } else out += line[i++]
      }
      return out.trimEnd()
    })
  }

  // ---- Python syntax: brackets, strings, block colons and indentation.
  // Returns {errors, logical}, where logical lists [startLine, endLine, text].
  const PY_BLOCK = /^(?:async\s+)?(if|elif|else|for|while|def|class|try|except|finally|with)\b/
  function pythonSyntax(raw) {
    const errors = [], logical = [], stack = []
    let triple = '', current = null, continued = false, quote = ''
    const add = (line, title, reason, action) => { if (!errors.length) errors.push({line, title, reason, action}) }  // Python reports the first error only
    for (let n = 0; n < raw.length; n++) {
      const line = raw[n]
      let text = '', colon = false
      if (!current && !triple) {
        if (!line.trim() || /^\s*#/.test(line)) continue
        current = {start: n, text: '', colons: []}
      } else if (!current) current = {start: n, text: '', colons: []}
      let from = 0
      if (quote) {  // a string continued with a trailing backslash
        let j = 0
        while (j < line.length && line[j] !== quote) j += line[j] === '\\' ? 2 : 1
        if (j < line.length) { from = j + 1; quote = '' } else from = line.length
        if (quote && !/\\$/.test(line)) {
          add(n + 1, 'Unterminated string', 'This string continues from the line above but never closes.', 'Close the string, or use triple quotes for text that spans lines.')
          quote = ''
        }
      }
      for (let i = from; i < line.length; i++) {
        const c = line[i]
        if (triple) {
          if (line.startsWith(triple, i)) { i += 2; triple = '' }
          continue
        }
        if (c === '#') break
        if (line.startsWith('"""', i) || line.startsWith("'''", i)) { triple = line.slice(i, i + 3); i += 2; text += 'S'; continue }
        if (c === '"' || c === "'") {
          let j = i + 1
          while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1
          if (j >= line.length && /\\$/.test(line)) { quote = c; text += 'S'; break }
          if (j >= line.length) {
            add(n + 1, 'Unterminated string', 'This string starts with ' + c + ' but never closes on the same line.',
              'Close the string, or use triple quotes for text that spans lines.')
            break
          }
          text += 'S'; i = j; continue
        }
        if ('([{'.includes(c)) stack.push({c, line: n + 1})
        else if (')]}'.includes(c)) {
          const open = stack.pop()
          if (!open || '([{'.indexOf(open.c) !== ')]}'.indexOf(c)) {
            add(n + 1, 'Mismatched bracket', 'This ' + c + (open ? ' closes the ' + open.c + ' opened on line ' + open.line + '.' : ' has no matching opening bracket.'),
              'Check the brackets on this line and the lines above it.')
            stack.length = 0
          }
        } else if (c === ':' && !stack.length && line[i + 1] !== '=') colon = true
        text += c
      }
      if (colon) current.colons.push(current.text.length + text.lastIndexOf(':'))
      current.text += text + ' '
      continued = (/\\\s*$/.test(line) || !!quote) && !triple
      if (!stack.length && !triple && !continued && !quote) {
        logical.push([current.start, n, current.text.trim(), current.colons.length > 0])
        current = null
      }
    }
    if (triple) add(raw.length, 'Unterminated triple-quoted string', 'A triple-quoted string opens and never closes.', 'Close it with the same three quote characters.')
    else if (stack.length) {
      const open = stack[stack.length - 1]
      add(open.line, 'Unclosed bracket', 'The ' + open.c + ' opened on this line is never closed.', 'Add the closing bracket where the expression ends.')
    }
    if (errors.length) return {errors, logical}
    // Block headers and indentation, using logical lines only.
    const indents = [0]
    let opener = null
    for (const [start, , text, hasColon] of logical) {
      const lead = raw[start].match(/^[ \t]*/)[0]
      const width = lead.replace(/\t/g, '        ').length
      const head = PY_BLOCK.exec(text)
      if (opener) {
        if (width <= opener.width) add(start + 1, 'Expected an indented block', 'Line ' + (opener.line + 1) + ' opens a block, but this line is not indented under it.', 'Indent the body of the block, or add pass if it is meant to be empty.')
        else indents.push(width)
        opener = null
      } else if (width > indents[indents.length - 1]) {
        add(start + 1, 'Unexpected indent', 'This line is indented more than the line before it, but nothing opened a block.', 'Line it up with the surrounding code, or add the missing block header above it.')
        indents.push(width)
      } else {
        while (width < indents[indents.length - 1]) indents.pop()
        if (width !== indents[indents.length - 1]) add(start + 1, 'Indentation does not match', 'This line dedents to a level that no outer block uses.', 'Align it with the block it belongs to.')
      }
      if (head && !hasColon && !/^(?:match|case)\b/.test(text))
        add(start + 1, 'Missing colon', 'A ' + head[1] + ' line must end its header with a colon.', 'Add : at the end of the ' + head[1] + ' header.')
      const soft = /^(?:match|case)\s+[^=]*:\s*$/.test(text)  // soft keywords open blocks too
      if ((head || soft) && hasColon && /:\s*$/.test(text)) opener = {line: start, width}
      if (errors.length) break
    }
    if (opener && !errors.length) add(opener.line + 1, 'Expected an indented block', 'This block header is the last statement, so the block has no body.', 'Add the body, or pass if it is meant to be empty.')
    return {errors, logical}
  }

  // ---- JavaScript syntax: a real parser (acorn) for plain .js/.mjs/.cjs
  function jsSyntax(text, ext) {
    if (!/^(js|mjs|cjs)$/.test(ext)) return null
    // @babel/parser when it is loaded: on 11,700 real files and 2,000 injected errors it found every
    // error acorn found, with no false errors (ml/results/js_parsers.json), and the semantic checks
    // then reuse the same parse. acorn remains for hosts that load only it.
    if (globalThis.PerchSemantic && globalThis.babelParser) return PerchSemantic.syntaxError(text, ext)
    const acorn = globalThis.acorn
    if (!acorn) return null
    const options = {ecmaVersion: 'latest', allowHashBang: true, allowAwaitOutsideFunction: true, locations: true}
    let first
    for (const sourceType of ext === 'cjs' ? ['script'] : ['module', 'script']) {
      try { acorn.parse(text, {...options, sourceType}); return null } catch (e) { first = first || e }
    }
    // React projects put JSX in .js files: if the JSX-aware parser reads it cleanly, it is not an error.
    if (globalThis.PerchSemantic && globalThis.babelParser && /<[A-Za-z>]/.test(text) && !PerchSemantic.syntaxError(text, 'jsx')) return null
    return {line: first.loc ? first.loc.line : 1, message: String(first.message).replace(/\s*\(\d+:\d+\)$/, '')}
  }
  // TypeScript, TSX and JSX: @babel/parser through docs/semantic.js, when it is loaded.
  function tsSyntax(text, ext) {
    if (!globalThis.PerchSemantic || !globalThis.babelParser || !/^(ts|tsx|jsx)$/.test(ext)) return null
    return PerchSemantic.syntaxError(text, ext)
  }

  // ---- Python names, for argument-count and misspelling checks
  const PY_BUILTINS = new Set(('abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip __import__ __name__ __file__ __doc__ self cls True False None NotImplemented Ellipsis ' +
    'Exception BaseException ValueError TypeError KeyError IndexError AttributeError RuntimeError StopIteration OSError IOError FileNotFoundError ZeroDivisionError NotImplementedError ImportError AssertionError PermissionError TimeoutError KeyboardInterrupt SystemExit UnicodeDecodeError LookupError ArithmeticError').split(' '))
  const PY_KEYWORDS = new Set('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case print'.split(' '))
  const JS_GLOBALS = new Set(('window document console globalThis self Math JSON Date Promise Object Array String Number Boolean Symbol Map Set WeakMap WeakSet RegExp Error TypeError RangeError ' +
    'parseInt parseFloat isNaN isFinite undefined NaN Infinity fetch setTimeout clearTimeout setInterval clearInterval requestAnimationFrame localStorage sessionStorage navigator location history ' +
    'URL URLSearchParams Blob File FileReader FormData Headers Request Response AbortController TextEncoder TextDecoder structuredClone queueMicrotask crypto performance alert confirm prompt ' +
    'module exports require process Buffer __dirname __filename global React this arguments super new typeof instanceof void delete in of ' +
    'Record Partial Required Readonly Pick Omit Exclude Extract ReturnType Parameters Awaited NonNullable InstanceType ReadonlyArray string number boolean object unknown never void any bigint symbol Function Iterable AsyncIterable PromiseLike Element HTMLElement Event').split(' '))
  const JS_KEYWORDS = new Set('break case catch class const continue debugger default do else export extends finally for function if import let return static switch throw try var while with yield async await true false null as from type interface enum implements private public protected readonly declare abstract namespace keyof infer is satisfies get set'.split(' '))
  function near(a, b) {
    if (a === b || Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4) return false
    if (a.toLowerCase() === b.toLowerCase()) return false  // case-only differences are usually distinct names (Text/text)
    if (a.length === b.length) {
      const d = [...a].map((c, i) => c !== b[i] ? i : -1).filter(i => i >= 0)
      return d.length === 1 || (d.length === 2 && d[1] === d[0] + 1 && a[d[0]] === b[d[1]] && a[d[1]] === b[d[0]])
    }
    const [s, l] = a.length < b.length ? [a, b] : [b, a]
    for (let i = 0; i < l.length; i++) if (l.slice(0, i) + l.slice(i + 1) === s) return true
    return false
  }
  function definedNames(lines, py) {
    const out = new Set(), body = lines.join('\n')
    const add = s => { for (const m of s.matchAll(/[A-Za-z_$][\w$]*/g)) out.add(m[0]) }
    if (py) {
      for (const m of body.matchAll(/^[ \t]*(?:async[ \t]+)?(?:def|class)[ \t]+(\w+)[ \t]*(?:\(([^)]*)\))?/gm)) {
        out.add(m[1])
        if (m[2]) for (const p of m[2].split(',')) add(p.split(/[:=]/)[0])
      }
      for (const m of body.matchAll(/^[ \t]*(?:from[ \t]+[\w.]+[ \t]+)?import[ \t]+([^\n]+)/gm)) for (const part of m[1].split(',')) {
        const w = part.trim().split(/\s+as\s+/)
        out.add((w[1] || w[0]).split('.')[0].replace(/[()]/g, '').trim())
      }
      for (const m of body.matchAll(/\b(?:for|as|global|nonlocal|lambda)[ \t]+([\w \t,()*]{1,200}?)(?:\bin\b|:|$|\))/gm)) add(m[1])
      for (const m of body.matchAll(/^[ \t]*([\w(*[][\w \t,.*()[\]]{0,200}?)(?:[-+*/%&|^@]|\/\/|\*\*|>>|<<)?=(?!=)/gm)) add(m[1].replace(/\.[\w.]+|\[[^\]]*\]/g, ''))
      for (const m of body.matchAll(/(\w+)\s*:=/g)) out.add(m[1])
      for (const m of body.matchAll(/^\s*(\w+)\s*:\s*[\w.[\], |'"]+(?:=|$)/gm)) out.add(m[1])
      for (const m of body.matchAll(/\bexcept\b[^:\n]*\bas\s+(\w+)/g)) out.add(m[1])
    } else {
      for (const m of body.matchAll(/\b(?:const|let|var|function\*?|class|type|interface|enum|namespace)[ \t]+([{[]?[^=;:(<\n]{0,200}?)(?=[=;:(<]|\bof\b|\bin\b|$)/gm)) add(m[1])
      for (const m of body.matchAll(/\bimport\s+([^;]{1,400}?)\s+from\b/g)) add(m[1].replace(/\b\w+\s+as\b/g, ''))
      for (const m of body.matchAll(/\bcatch\s*\(\s*(\w+)/g)) out.add(m[1])
      for (const m of body.matchAll(/(?:function\s*\*?\s*\w*\s*|\b\w+\s*)(?:<[^>]*>)?\(([^()]*)\)\s*(?::[^{=]+)?(?:=>|\{)/g)) add(m[1].replace(/:[^,=)]+/g, ''))
      for (const m of body.matchAll(/(?:^|[(,=:\s])(\w+)\s*=>/gm)) out.add(m[1])
      for (const m of body.matchAll(/\(([^()]*)\)\s*(?::[^=()]+)?=>/g)) add(m[1].replace(/:[^,=)]+/g, ''))
      for (const m of body.matchAll(/(?:^|[;{}])[ \t]*(\w+)[ \t]*(?:[-+*/%&|^]|\*\*|\?\?|\|\||&&)?=(?![=>])/gm)) out.add(m[1])
    }
    return out
  }
  function usedNames(line, py) {
    const used = []
    for (const m of line.matchAll(/[A-Za-z_$][\w$]*/g)) {
      const before = line[m.index - 1], after = line.slice(m.index + m[0].length).trimStart()
      if (before === '.' || /^\d/.test(m[0])) continue
      if (py && after.startsWith('=') && !after.startsWith('==')) continue
      if (!py && after.startsWith(':') && /[{,]\s*$/.test(line.slice(0, m.index))) continue
      used.push({name: m[0], col: m.index})
    }
    return used
  }

  function pyDefs(lines) {
    const defs = new Map()
    lines.forEach((line, i) => {
      const m = /^(\s*)(?:async\s+)?def\s+(\w+)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/.exec(line)
      if (!m) return
      const decorated = i > 0 && /^\s*@/.test(lines[i - 1])
      const parts = splitArgs(m[3])
      const method = m[1].length > 0 && /^(self|cls)\b/.test(parts[0] || '')
      let required = 0, max = 0, variadic = false, keywordOnly = false
      parts.forEach((p, k) => {
        if (k === 0 && method && /^(self|cls)\b/.test(p)) return
        if (p === '/') return
        if (p === '*') { keywordOnly = true; return }
        if (p.startsWith('**')) { variadic = true; return }
        if (p.startsWith('*')) { variadic = true; keywordOnly = true; return }
        if (keywordOnly) return
        max++
        if (!p.includes('=')) required++
      })
      if (m[1].length > 0 && !method) return  // nested helpers shadow outer names; skip them
      const key = (method ? 'self.' : '') + m[2]
      defs.set(key, defs.has(key) || decorated || m[2].startsWith('__') ? null : {required, max, variadic, line: i})
    })
    return defs
  }

  // ---- checks over one file
  function analyzeFile(path, text) {
    const ext = path.split('.').pop().toLowerCase(), js = jsTypes.test(ext), py = ext === 'py', java = ext === 'java'
    const raw = text.split(/\r\n?|\n/)
    const lines = clean(raw, py)
    const notes = []
    const counts = new Map()
    // Names this file defines for itself. A rule about a built-in (NaN, parseInt, Array, sorted, range,
    // len) steps aside when the file declares its own: const Math = {...} is not Math.
    let declared = null
    const own = name => {
      if (!declared) {
        declared = new Set()
        const all = lines.join('\n')
        const re = py ? /^[ \t]*(?:def|class)\s+([A-Za-z_]\w*)|^[ \t]*([A-Za-z_]\w*)\s*(?::[^=\n]*)?=(?!=)|\bimport\s+[\w.]+\s+as\s+(\w+)|^[ \t]*from\s+\S+\s+import\s+([^\n#]+)/gm
          : /\b(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)|\bimport\s+([A-Za-z_$][\w$]*)|\bimport\s*\{([^}]*)\}|\bas\s+([A-Za-z_$][\w$]*)/g
        for (const m of all.matchAll(re)) for (const g of m.slice(1)) if (g) for (const part of g.split(',')) { const w = part.trim().split(/\s+as\s+|\s+/).pop().replace(/[()]/g, ''); if (w) declared.add(w) }
      }
      return declared.has(name)
    }
    // Python: is `name` bound where line i runs? A module-level binding counts everywhere; a parameter
    // or binding inside a def counts only for lines inside that def.
    const binds = name => new RegExp('^\\s*(?:(?:async\\s+)?def|class)\\s+' + name + '\\b|^\\s*' + name + '\\s*(?::[^=]*)?=(?!=)|\\bimport\\s+[\\w.]+\\s+as\\s+' + name + '\\b|^\\s*import\\s+' + name + '\\b|^\\s*from\\s+\\S+\\s+import\\s+(?:.*[\\s,(])?' + name + '\\b|^\\s*for\\s+(?:[\\w\\s,()]*[\\s,(])?' + name + '\\s*(?:,|\\)|\\bin\\b)')
    const depth = k => lines[k].match(/^\s*/)[0].length
    const ownAt = (name, i) => {
      if (!py) return own(name)
      const re = binds(name)
      for (let k = 0; k < lines.length; k++) if (lines[k].trim() && depth(k) === 0 && re.test(lines[k])) return true
      let min = depth(i)
      for (let k = i - 1; k >= 0 && min > 0; k--) {
        if (!lines[k].trim() || depth(k) >= min) continue
        min = depth(k)
        const head = /^\s*(?:async\s+)?def\s+\w+\s*\(([^)]*)/.exec(lines[k])
        if (!head) continue
        if (head[1].split(',').some(p => p.replace(/[*\s]/g, '').split(/[:=]/)[0] === name)) return true
        for (let j = k + 1; j < lines.length && (!lines[j].trim() || depth(j) > depth(k)); j++) if (lines[j].trim() && re.test(lines[j])) return true
      }
      return false
    }
    // A suggested correction: the pattern is matched on the masked line (strings and comments blanked,
    // columns kept), and the edit is applied to the same columns of the original line, so string
    // literals, comments and spacing come through unchanged. make() receives the original text of the
    // match and of each group. Returns {line}, which add() checks before it is shown.
    const fix = (i, re, make) => {
      const m = new RegExp(re.source, re.flags.replace(/[gyd]/g, '') + 'd').exec(lines[i])
      if (!m) return ''
      const r = raw[i], [s, e] = m.indices[0]
      const out = make(...m.indices.map(x => x ? r.slice(x[0], x[1]) : undefined))
      return typeof out === 'string' ? {line: r.slice(0, s) + out + r.slice(e)} : ''
    }
    let builtin = null  // set around add() by rules that depend on a JavaScript built-in name
    let fallback = false  // set around add() by line rules that the syntax-tree checks replace when a tree is available
    const fallbacks = []  // findings of fallback rules, kept aside so they don't use up the limits below
    function add(i, kind, severity, certainty, title, reason, why, action, suggestion = '', rule = title) {
      if (fallback) { fallbacks.push({path, line: i + 1, kind, severity, certainty, title, reason, why, action, suggestion, rule, ...(builtin ? {builtin} : {})}); return }
      if (notes.length >= 40) return
      const per = (counts.get(rule) || 0) + 1
      counts.set(rule, per)
      if (per > 5) return  // one rule should not flood a file
      notes.push({path, line: i + 1, kind, severity, certainty, title, reason, why, action, suggestion, rule, ...(builtin ? {builtin} : {})})
    }
    const near5 = (i, re) => lines.slice(Math.max(0, i - 6), i + 1).some(l => re.test(l))

    // Syntax: confirmed errors from a parser or the language's own rules.
    let syntaxOk = true
    if (py) {
      const {errors} = pythonSyntax(raw)
      for (const e of errors) add(e.line - 1, 'Error', 'high', 'confirmed', e.title, e.reason,
        'Python refuses to run a file with a syntax error, so nothing in it runs.', e.action, '', 'python-syntax')
      syntaxOk = !errors.length
    } else if (js) {
      const e = jsSyntax(text, ext) || tsSyntax(text, ext)
      if (e) {
        syntaxOk = false
        const which = /^tsx?$/.test(ext) ? 'TypeScript' : ext === 'jsx' ? 'JSX' : 'JavaScript'
        add(Math.min(e.line, raw.length) - 1, 'Error', 'high', 'confirmed', 'Syntax error', 'The ' + which + ' parser stopped here: ' + e.message + '.',
          which === 'TypeScript' ? 'The compiler rejects the file, so it will not build.' : 'The file will not load, so none of its code runs.', 'Fix the code at or just before this position.', '', 'js-syntax')
      }
    }

    // The trained model: possible reversed arguments.
    if (js || py || java) {
      for (const n of PerchPairs.inspect(lines, PerchModel, py ? 'py' : java ? 'java' : 'js', raw))
        notes.push({...n, path, severity: n.falseAlarms && n.falseAlarms.count * 2000 <= n.falseAlarms.of ? 'high' : 'medium', rule: 'ml-argument-order'})
    }

    // Python calls against same-file definitions: scope-aware resolution and
    // CPython's argument binding (docs/project.js).
    if (py && syntaxOk && globalThis.PerchProject) {
      for (const f of PerchProject.pythonCalls(lines, raw))
        add(f.line, 'Bug risk', 'high', f.certainty, f.title, f.reason, 'Python raises TypeError when this line runs.', f.action, '', 'py-arg-count')
    }

    // Misspelled names: used once, never defined, one edit away from a defined name.
    if ((py || /^(js|ts|mjs|cjs)$/.test(ext)) && syntaxOk && !/\bimport\s+\*|\bwith\s*\(|\beval\s*\(/.test(text)) {
      const joined = py ? lines.join('\n').replace(/\(([^()]*)\)/g, m => m.replace(/\n/g, ' ')).split('\n') : lines
      const defined = definedNames(joined, py)
      const occurrences = new Map()
      for (const m of lines.join('\n').matchAll(/[A-Za-z_$][\w$]*/g)) occurrences.set(m[0], (occurrences.get(m[0]) || 0) + 1)
      const pool = [...defined].filter(d => d.length >= 4)
      const flagged = new Set()
      lines.forEach((line, i) => {
        if (py && /^\s*(?:from|import)\b/.test(line)) return
        if (!py && /^\s*(?:import|export\s+\{)/.test(line)) return
        for (const {name} of usedNames(line, py)) {
          if (flagged.has(name) || defined.has(name) || name.length < 4 || occurrences.get(name) > 2) continue
          if (py ? PY_BUILTINS.has(name) || PY_KEYWORDS.has(name) : JS_GLOBALS.has(name) || JS_KEYWORDS.has(name)) continue
          const match = pool.find(d => near(name, d))
          if (!match) continue
          flagged.add(name)
          add(i, 'Bug risk', 'medium', 'possible', 'Name may be misspelled', name + ' is used here but never defined in this file. ' + match + ' is defined and differs by one character.',
            py ? 'Python raises NameError when this line runs.' : 'This throws ReferenceError, or silently reads undefined on a global object.',
            'If you meant ' + match + ', rename it here. If ' + name + ' comes from elsewhere, import it explicitly.', fix(i, new RegExp('(?<![\\w$.])' + name.replace(/\$/g, '\\$') + '(?![\\w$])'), () => match), 'misspelled-name')
        }
      })
    }

    const loopStack = []  // brace-based loop bodies for JS, indentation for Python
    let duplicateLocal = false
    const local = new Map()
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim(), r = raw[i]
      if (!l) continue
      const next = (lines[i + 1] || '').trim()
      const indent = lines[i].match(/^\s*/)[0].length
      // loop tracking. A loop's header line belongs to the code around the loop, and is still checked
      // (until 3.8.1 it was skipped, which hid range(len(x) + 1) and i <= a.length in braced headers).
      let opensLoop = false
      if (py) {
        while (loopStack.length && indent <= loopStack[loopStack.length - 1]) loopStack.pop()
        opensLoop = /^(?:async\s+)?(?:for|while)\b.*:\s*$/.test(l)
      } else if (js) {
        opensLoop = /^(?:for|while)\s*\(|\.forEach\(/.test(l) && l.endsWith('{')
        if (loopStack.length && /^}/.test(l) && indent <= loopStack[loopStack.length - 1]) { loopStack.pop(); continue }
      }
      const inLoop = loopStack.length > 0
      if (opensLoop) loopStack.push(indent)

      // ---------------- correctness
      if ((js || ['swift', 'java', 'kt', 'cs'].includes(ext)) && /\bcatch\b/.test(l) && /\bcatch\s*(?:\([^)]*\)\s*)?\{\s*\}/.test(l + ' ' + next))
        add(i, 'Bug risk', 'medium', 'likely', 'Silent error handling', 'An empty catch hides the failure from the caller.',
          'A failed load can look like a successful empty result, and nobody hears about it.', 'Handle the expected error explicitly. Test what the caller sees when the input is invalid.')
      if (py && /^except\b[^:]*:\s*pass\s*$/.test(l.endsWith(':') ? l + ' ' + next : l))
        add(i, 'Bug risk', 'medium', 'likely', 'Exception discarded', 'The exception is swallowed without signalling what went wrong.',
          'Errors disappear, so a later failure shows up far from its cause.', 'Handle the expected exception or let the caller decide how to recover.')
      else if (py && /^except\s*:/.test(l))
        add(i, 'Bug risk', 'medium', 'likely', 'Bare except', 'A bare except also catches KeyboardInterrupt and SystemExit.',
          'Ctrl+C and normal shutdown can be swallowed, and real bugs get hidden.', 'Catch Exception or the specific error you expect.', fix(i, /\bexcept\s*:/, () => 'except Exception:'))
      if (py && /^(?:async )?def\s+\w+\s*\(.*=\s*(?:\[\]|\{\}|set\(\))\s*[,)]/.test(l))
        add(i, 'Bug risk', 'medium', 'likely', 'Shared mutable default', 'Python creates this default object once and reuses it across calls.',
          'A change made in one call leaks into the next call.', 'Default to None and create the container inside the function. Test two consecutive calls.')
      if (/^(jsx|tsx)$/.test(ext) && /\bkey\s*=\s*\{\s*(index|i|idx)\s*\}/.test(l))
        add(i, 'Bug risk', 'medium', 'likely', 'Unstable list identity', 'A position key can attach state to the wrong row when items move.',
          'React reuses components by key, so typed text or selection can jump to another item.', 'Use a stable identifier from each record if the list can change order.')
      if (js && /\bif\s*\(\s*[\w$.[\]]+\s*=\s*[^=>]/.test(l))
        add(i, 'Logic', 'high', 'likely', 'Assignment inside a condition', 'This condition assigns with = instead of comparing with === or ==.',
          'The branch then depends on the assigned value, not on a comparison, and the variable is overwritten.', 'Use === to compare. If the assignment is intended, wrap it in extra parentheses to show that.')
      {
        const m = /(?:^|[^\w$.])([\w$]+(?:\.[\w$]+)*)\s*(===|==|<=|>=)\s*([\w$]+(?:\.[\w$]+)*)(?![\w$.(\[])/.exec(l)
        if (m && m[1] === m[3] && !/^\d+$/.test(m[1]) && (js || py || java))
          add(i, 'Logic', 'medium', 'likely', 'Value compared with itself', m[1] + ' ' + m[2] + ' ' + m[3] + ' compares a value with itself.',
            'The result is always the same (except for NaN), so the check does nothing useful.', 'Compare against the value you meant, for example a different variable or field.')
      }
      // Without a syntax tree only: the tree check (semantic.js) knows the operand's extent, so it can
      // suggest Number.isNaN(x + y). A regex can't, so this fallback suggests nothing.
      if (js && /[!=]==?\s*NaN\b|\bNaN\s*[!=]==?/.test(l) && (builtin = 'NaN') && (fallback = true))
        add(i, 'Logic', 'high', 'confirmed', 'Comparison with NaN', 'NaN is not equal to anything, including itself.',
          'This comparison is always false (or always true with !==).', 'Use Number.isNaN(value).')
      builtin = null; fallback = false
      // The masked line shows every string as Q; a real name such as Q or Qty is told apart by the
      // original line, which has a quote at a placeholder's column.
      const literalIs = py && [...lines[i].matchAll(/\bis(\s+not)?\s+(-?\d|Q)/dg)].find(m => m[2] !== 'Q' || /["']/.test(raw[i][m.indices[2][0]] || ''))
      if (literalIs)
        add(i, 'Logic', 'high', 'likely', 'Identity used for a value', 'is checks whether two names point to the same object, not whether values are equal.',
          'Small numbers and short strings may pass by accident, then fail for other values.', 'Use == or != for values. Keep is for None, True and False.',
          {line: raw[i].slice(0, literalIs.index) + (literalIs[1] ? '!=' : '==') + raw[i].slice(literalIs.indices[1] ? literalIs.indices[1][1] : literalIs.index + 2)})
      if (py && /[!=]=\s*None\b/.test(l))
        add(i, 'Cleanup', 'low', 'likely', 'Compare None with is', '== None can be overridden by a class and is slower to read.',
          'Objects with a custom __eq__ can make == None return the wrong answer.', 'Use is None or is not None.',
          fix(i, /\s*([!=])=\s*None\b/, (s, op) => op === '!' ? ' is not None' : ' is None'))
      const pastEnd = js && l.match(/\bfor\s*\(\s*(?:let|var)?\s*(\w+)\s*=\s*0\s*;\s*\1\s*<=\s*([\w$.]+)\.length\s*;/)
      // Skip it when the body checks the index against the length first: the extra pass is on purpose
      // (path parsers use i === length as an end marker).
      const endMarker = pastEnd && (() => { const idx = pastEnd[1], arr = pastEnd[2].replace(/[.$]/g, '\\$&')
        const guard = new RegExp('\\b' + idx + '\\s*(?:<|!==?|===?|>=)\\s*' + arr + '\\.length\\b|\\b' + arr + '\\.length\\s*(?:>|!==?|===?|<=)\\s*' + idx + '\\b')
        // Only a comparison before the first read of arr[idx] counts; one after it protects nothing.
        const read = new RegExp('(?<![\\w$.])' + arr + '\\s*\\[\\s*' + idx + '\\s*\\]')
        for (const x of [l.slice(pastEnd.index + pastEnd[0].length), ...lines.slice(i + 1, i + 9)]) {
          const at = x.search(read), before = at < 0 ? x : x.slice(0, at)
          if (guard.test(before)) return true
          if (at >= 0) return false
        }
        return false })()
      // Without a syntax tree only (the tree check follows the loop body's control flow); here a
      // comparison of the index with the length in the next lines is taken as an end marker.
      if (pastEnd && !endMarker && (fallback = true))
        add(i, 'Logic', 'high', 'likely', 'Loop runs one step too far', 'The loop runs while the index is <= length, so the last pass reads past the end.',
          'The final iteration reads undefined, which can crash or add a bad value.', 'Use < instead of <=.', fix(i, /<=(\s*[\w$.]+\.length\b)/, (s, len) => '<' + len))
      fallback = false
      if (py && /\brange\(\s*len\(\s*(\w+)\s*\)\s*\+\s*1\s*\)/.test(l) && !ownAt('range', i) && !ownAt('len', i))
        add(i, 'Logic', 'high', 'possible', 'Range may run past the end', 'range(len(x) + 1) yields one index more than x has.',
          'Indexing x with the last value raises IndexError.', 'Use range(len(x)) unless you really need the extra value.')
      // indexOf, findIndex and search return a position (-1 when missing); Array.find returns the element
      // itself, so .find(...) > 0 is a different question in JavaScript. Python's str.find returns a position.
      const searchAt = js ? /(\.(?:indexOf|lastIndexOf|findIndex|search)\([^()]*\)\s*)>(\s*)0\b/ : /(\.(?:find|rfind|index)\([^()]*\)\s*)>(\s*)0\b/
      if ((js || py) && searchAt.test(l))
        add(i, 'Logic', 'medium', 'likely', 'First position is missed', 'A match at position 0 returns 0, and this check treats it as not found.',
          'An item or substring at the very start is silently ignored.', js ? 'Compare with >= 0, or use includes().' : 'Compare with >= 0, or use the in operator.',
          fix(i, searchAt, (s, call, sp) => call + '>=' + sp + '0'))
      builtin = null
      if (js && /\.map\(\s*parseInt\s*\)/.test(l) && (builtin = 'parseInt'))
        add(i, 'Bug risk', 'high', 'confirmed', 'parseInt receives the index as radix', 'map passes (value, index), and parseInt reads the index as the number base.',
          "['1', '2', '3'].map(parseInt) gives [1, NaN, NaN].", 'Pass a function: .map(s => parseInt(s, 10)), or .map(Number) if the strings are plain numbers.',
          fix(i, /\.map\(\s*parseInt\s*\)/, () => '.map(s => parseInt(s, 10))'))
      builtin = null
      if (js && /new\s+Array\([^)]*\)\.fill\(\s*(?:\[|\{|new\s)/.test(l) && (builtin = 'Array'))
        add(i, 'Bug risk', 'high', 'likely', 'Every slot shares one object', 'fill puts the same array or object into every slot.',
          'Changing one row changes all of them.', 'Create one per slot: Array.from({length: n}, () => []).')
      builtin = null
      if (py && /\[\s*\[[^\]]*\]\s*\*\s*[\w.]+\s*\]\s*\*\s*[\w.]+/.test(l))
        add(i, 'Bug risk', 'high', 'likely', 'Rows share one list', 'Multiplying a list of lists repeats references to the same inner list.',
          'Setting grid[0][0] changes the first cell of every row.', 'Build rows separately: [[0] * width for _ in range(height)].')
      if (js && /\.forEach\(\s*async\b/.test(l))
        add(i, 'Bug risk', 'medium', 'likely', 'forEach does not wait', 'forEach ignores the promises an async callback returns.',
          'Code after the loop runs before the work finishes, and errors go unhandled.', 'Use for...of with await, or await Promise.all(items.map(async ...)).')
      if (js && /^return\s*$/.test(l) && next && !/^[})\]]/.test(next) && !/^(?:case|default)\b/.test(next))
        add(i, 'Logic', 'high', 'confirmed', 'Return value lost to a line break', 'JavaScript inserts a semicolon after a bare return at the end of a line.',
          'The function returns undefined, and the expression on the next line never runs.', 'Start the returned expression on the same line as return.')
      if (py && /^(?:return|raise|break|continue)\b/.test(l) && next) {
        const ni = (lines[i + 1] || '').match(/^\s*/)[0].length
        if (ni === indent && !/^(?:except|elif|else|finally|case)\b/.test(next) && !/[([{,\\]$/.test(l) && !/[([{]/.test(l.replace(/\([^()]*\)/g, '')))
          add(i + 1, 'Logic', 'medium', 'confirmed', 'Unreachable code', 'The line after ' + l.split(/\s/)[0] + ' at the same indentation can never run.',
            'Code that never runs hides the real behaviour and is easy to misread as active.', 'Remove it, or move it before the ' + l.split(/\s/)[0] + '.')
      }

      if (java && /\bassert(?:Equals|Same|ArrayEquals)\s*\(/.test(l)) {
        const m = /\bassert(?:Equals|Same|ArrayEquals)\s*\(/.exec(l), open = m.index + m[0].length - 1
        let depth = 0, close = -1
        for (let k = open; k < l.length; k++) { if (l[k] === '(') depth++; else if (l[k] === ')' && --depth === 0) { close = k; break } }
        const rl = r.trim(), args = close > 0 ? splitArgs(rl.slice(open + 1, close)) : []
        const constant = a => /^(?:-?\d[\w.]*|["'].*["']|true|false|null|[A-Z][A-Z0-9_]{2,}|[\w.]*\.[A-Z][A-Z0-9_]{2,})$/.test(a)
        if (args.length === 2 && !constant(args[0]) && constant(args[1]))
          add(i, 'Bug risk', 'low', 'likely', 'Expected and actual may be swapped', 'JUnit expects (expected, actual), but the constant is in the second position.',
            'If the test fails, the message reports the two values the wrong way round, which misleads whoever debugs it.',
            'Put the expected constant first.', l.slice(0, open + 1).trim() + args[1] + ', ' + args[0] + ')')
      }

      // ---------------- missing edge cases
      if ((py && /\/\s*len\(\s*(\w+)\s*\)/.test(l)) || (js && /\/\s*([\w$.]+)\.length\b/.test(l))) {
        const name = (py ? /\/\s*len\(\s*(\w+)\s*\)/.exec(l) : /\/\s*([\w$.]+)\.length\b/.exec(l))[1]
        const guard = new RegExp(py ? '\\b(?:if|while|assert)\\b[^:]*\\b' + name + '\\b|\\bif\\s+not\\s+' + name : '\\b' + name.replace(/[$.]/g, '\\$&') + '\\.length\\s*(?:===?|!==?|>|<|>=)|!\\s*' + name.replace(/[$.]/g, '\\$&') + '\\.length|\\?')
        if (!near5(i, guard))
          add(i, 'Bug risk', 'medium', 'possible', 'Empty input divides by zero', 'This divides by the length of ' + name + ' without checking that it has items.',
            py ? 'An empty list raises ZeroDivisionError.' : 'An empty array gives NaN or Infinity, which then spreads through later math.', 'Handle the empty case first and decide what the result should be.')
      }
      if (py && /\bre\.(?:match|search|fullmatch)\([^)]*\)\.group\(/.test(l))
        add(i, 'Bug risk', 'medium', 'likely', 'No-match case is not handled', 're.match returns None when nothing matches.',
          'Calling .group() on None raises AttributeError for input that does not match.', 'Store the match, check it, then read the group.')
      if (js && /\.match\([^)]*\)\s*\[/.test(l))
        add(i, 'Bug risk', 'medium', 'likely', 'No-match case is not handled', 'match returns null when the pattern does not match.',
          'Indexing null throws TypeError for input that does not match.', 'Check the result first, or use optional chaining: text.match(re)?.[1].')
      if (js && /\.find\([^;]*\)\s*\.(?!\.)[\w$]/.test(l) && !/\.find\([^;]*\)\s*\?\./.test(l))
        add(i, 'Bug risk', 'medium', 'possible', 'Missing item is not handled', 'find returns undefined when nothing matches.',
          'Reading a property of undefined throws TypeError.', 'Check the result, or use ?. and a fallback.')

      // ---------------- performance and unnecessary work
      if ((js && /\.sort\([^;]*\)\s*\[\s*0\s*\]/.test(l)) || (py && /\bsorted\([^;]*\)\s*\[\s*(?:0|-1)\s*\]/.test(l) && !ownAt('sorted', i)) ||
          (ext === 'swift' && /\.sorted\(\)\.(first|last)\b/.test(l)))
        add(i, 'Performance', 'low', 'likely', 'Full sort for one item', 'The whole collection is ordered just to pick one value.' + (js ? ' Array.sort also changes the original array.' : ''),
          'Sorting is O(n log n); one pass is O(n), and an in-place sort can surprise other code using the array.', 'Use a single pass to find the minimum or maximum if you only need one result. Check ties, ordering and empty input.')
      if (js && /\.filter\([^;]*\.(?:includes|indexOf)\(/.test(l))
        add(i, 'Performance', 'low', 'possible', 'Nested search inside filter', 'Each item is looked up in another array with includes or indexOf.',
          'That is O(n × m): fine for 10 items, slow for 10,000.', 'Build a Set once, then use set.has(item).')
      else if (inLoop && js && /\.(?:includes|indexOf)\(/.test(l))
        add(i, 'Performance', 'low', 'possible', 'Linear search inside a loop', 'includes/indexOf scans the whole array on every pass of the loop.',
          'The loop becomes O(n²) as the data grows.', 'Build a Set before the loop and use has().')
      if (inLoop && py && /\bif\s+(?:not\s+)?\w+\s+(?:not\s+)?in\s+(\w+)\s*:/.test(l)) {
        const name = /\bin\s+(\w+)\s*:/.exec(l)[1]
        if (new RegExp('^\\s*' + name + '\\s*=\\s*(?:\\[|list\\()', 'm').test(lines.join('\n')))
          add(i, 'Performance', 'low', 'possible', 'List membership inside a loop', name + ' is a list, so each in check scans it from the start.',
            'Inside a loop this becomes O(n²) as the data grows.', 'Convert it once: ' + name + '_set = set(' + name + '), then test membership against the set.')
      }
      if (inLoop && ((py && /\.(?:pop\(\s*0\s*\)|insert\(\s*0\s*,)/.test(l)) || (js && /\.(?:shift|unshift)\(/.test(l))))
        add(i, 'Performance', 'low', 'possible', 'Front-of-list operation in a loop', 'Removing or inserting at the front shifts every other element.',
          'Repeated in a loop this is O(n²).', py ? 'Use collections.deque and popleft()/appendleft().' : 'Read with an index, or reverse once and use pop()/push().')
      if (inLoop && ((py && /\bre\.compile\(/.test(l)) || (js && /\bnew\s+RegExp\(/.test(l))))
        add(i, 'Performance', 'low', 'possible', 'Pattern rebuilt on every pass', 'The regular expression is compiled again on each iteration.',
          'This repeats work that only needs doing once.', 'Create the pattern once, before the loop.')
      if (inLoop && js && /\bawait\b/.test(l) && /\bfetch\(|\bawait\s+\w+\.(?:get|post|query|find)\(/.test(l))
        add(i, 'Performance', 'low', 'possible', 'Requests run one at a time', 'Each loop pass waits for the previous request to finish.',
          'Ten 200 ms requests take 2 seconds instead of about 200 ms.', 'If the requests are independent, start them together with Promise.all.')
      if (js && /JSON\.parse\(\s*JSON\.stringify\(/.test(l) && (builtin = 'JSON'))
        add(i, 'Performance', 'low', 'likely', 'Deep copy through JSON', 'Serialising to text and back copies the value slowly.',
          'Dates become strings, and Map, Set, undefined and functions are lost.', 'Use structuredClone(value) where it is available.',
          fix(i, /JSON\.parse\(\s*JSON\.stringify\(([^()]*)\)\s*\)/, (s, v) => v.trim() ? 'structuredClone(' + v.trim() + ')' : null))
      builtin = null
      if (py && /\blen\(\s*list\(|\blist\(([^()]*)\)\s*\[\s*0\s*\]/.test(l))
        add(i, 'Performance', 'low', 'likely', 'Whole list built to read one thing', 'A full list is created just to count it or read its first item.',
          'This uses memory proportional to the input for no reason.', 'Use next(iter(x)) for the first item, or sum(1 for _ in x) to count.')
      if (py && /\bin\s+\w+\.keys\(\)/.test(l))
        add(i, 'Cleanup', 'low', 'likely', 'Unnecessary .keys()', 'Membership and iteration on a dict already use its keys.',
          'The extra call adds noise and, in Python 2 style code, a copy.', 'Drop .keys().', fix(i, /(\bin\s+\w+)\.keys\(\)/, (s, head) => head))

      // ---------------- security
      if ((js && /(?:^|[^\w$.])eval\s*\(|\bnew\s+Function\s*\(/.test(l)) || (py && /(?:^|[^\w.])(?:eval|exec)\s*\(/.test(l)))
        add(i, 'Security', 'high', 'likely', 'Code built from text is executed', 'eval/exec runs a string as code.',
          'If any part of that string comes from a user, file or network, they can run their own code.', py ? 'Use ast.literal_eval for literals, or a dict of allowed operations.' : 'Use JSON.parse for data, or a lookup table of allowed functions.')
      // a fixed string literal (a quote in the original where the masked line shows Q) is safe; a name such as Q is not.
      // Closing braces or parentheses after it (`if (el) { el.innerHTML = "<b>x</b>"; }`) don't change that.
      const htmlTail = js && /\.(?:inner|outer)HTML\s*\+?=\s*(Q\s*)?;?[\s;})]*$/d.exec(lines[i])
      const htmlConstant = htmlTail && (!htmlTail.indices[1] || /["']/.test(raw[i][htmlTail.indices[1][0]] || ''))
      if (js && /\.(?:innerHTML|outerHTML)\s*\+?=/.test(l) && (/\.(?:inner|outer)HTML\s*\+?=.*\$\{/.test(r) || !htmlConstant))
        add(i, 'Security', 'high', 'likely', 'HTML built from a variable', 'innerHTML parses the assigned value as HTML.',
          'Text from users or the network can inject scripts (cross-site scripting).', 'Use textContent for text, or build elements with createElement.')
      if (/^(jsx|tsx)$/.test(ext) && /dangerouslySetInnerHTML/.test(l))
        add(i, 'Security', 'medium', 'possible', 'Raw HTML inserted into the page', 'dangerouslySetInnerHTML skips React’s escaping.',
          'Unsanitised content can run scripts in your users’ browsers.', 'Render text normally, or sanitise the HTML with a vetted library first.')
      if (/\b(?:execute|executemany|query|raw)\s*\(/.test(l) && /\b(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(r) &&
          ((py && (/\bf['"]/.test(r) || /Q\s*%\s*[\w(]/.test(l) || /Q\s*\+|\+\s*Q|\.format\(/.test(l))) || (js && (/`[^`]*\$\{/.test(r) || /Q\s*\+\s*[\w$]|[\w$]\s*\+\s*Q/.test(l)))))
        add(i, 'Security', 'high', 'likely', 'SQL built with string formatting', 'Values are pasted into the SQL text instead of passed as parameters.',
          'A crafted value can change the query (SQL injection) and read or delete data.', py ? 'Use placeholders: cursor.execute("... WHERE id = %s", (user_id,)).' : 'Use placeholders: db.query("... WHERE id = $1", [userId]).')
      if (py && /\bsubprocess\.\w+\([^)]*shell\s*=\s*True/.test(l))
        add(i, 'Security', 'high', 'likely', 'Shell command with shell=True', 'The command string is interpreted by a shell.',
          'If any part comes from input, characters like ; or $( ) run extra commands.', 'Pass a list of arguments and drop shell=True: subprocess.run(["ls", path]).')
      if (py && /\bos\.system\(|\bos\.popen\(/.test(l))
        add(i, 'Security', 'medium', 'likely', 'Command run through the shell', 'os.system passes the whole string to a shell.',
          'Untrusted parts of the string can run extra commands, and failures are hard to detect.', 'Use subprocess.run with a list of arguments.')
      if (js && /(?:^|[^.\w$]|child_process\.)(?:exec|execSync)\s*\(\s*(?:`[^`]*\$\{|[^,)]*\+)/.test(r) && /(?:^|[^.\w$]|child_process\.)exec(?:Sync)?\s*\(/.test(l))
        add(i, 'Security', 'high', 'likely', 'Shell command built from a variable', 'exec runs this string through a shell.',
          'Input containing ; or $( ) can run other commands.', 'Use execFile or spawn with an argument array.')
      if (py && /\byaml\.load\(/.test(l) && !/Loader\s*=\s*yaml\.(?:Safe|CSafe)Loader/.test(l))
        add(i, 'Security', 'high', 'likely', 'Unsafe YAML loading', 'yaml.load can construct arbitrary Python objects from the document.',
          'A crafted YAML file can run code when it is loaded.', 'Use yaml.safe_load.', /\bLoader\s*=/.test(l) ? '' : fix(i, /\byaml\.load\(/, () => 'yaml.safe_load('))
      if (py && /\bpickle\.loads?\(|\bmarshal\.loads?\(/.test(l))
        add(i, 'Security', 'medium', 'possible', 'Untrusted data could be unpickled', 'Unpickling can run code embedded in the data.',
          'Only safe if the data was produced by you and never leaves your control.', 'For data from outside, use JSON or another format without code.')
      if (py && /\bverify\s*=\s*False\b/.test(l))
        add(i, 'Security', 'medium', 'likely', 'Certificate checks disabled', 'verify=False accepts any TLS certificate.',
          'Anyone on the network path can read or alter the traffic.', 'Remove verify=False, or point verify at the right certificate bundle.')
      if ((py && /\bhashlib\.(?:md5|sha1)\(/.test(l)) || (js && /createHash\(\s*Q\s*\)/.test(l) && /createHash\(\s*['"](?:md5|sha1)['"]/.test(r)))
        add(i, 'Security', 'low', 'possible', 'Weak hash', 'MD5 and SHA-1 are broken for security uses.',
          'Fine for cache keys; unsafe for passwords or signatures.', 'For passwords use bcrypt, scrypt or argon2; for integrity use SHA-256.')
      if (/(?:password|passwd|secret|api_?key|token|private_?key)\w*['"]?\s*[:=]\s*Q/i.test(l) && /[:=]\s*['"][^'"\s]{6,}['"]/.test(r) && !/test|example|sample|fixture|mock/i.test(path) && !/^\s*(?:async\s+)?(?:def|function)\b/.test(l))
        add(i, 'Security', 'high', 'likely', 'Secret written in the code', 'A password, key or token appears as a string literal.',
          'Anyone who can read the repository can use it, and it stays in Git history.', 'Load it from an environment variable or a secrets manager, and rotate the exposed value.')
      if ((js && /Math\.random\(\)/.test(l) || py && /\brandom\.(?:random|randint|choice)\(/.test(l)) && /token|password|secret|salt|otp|nonce|session/i.test(l))
        add(i, 'Security', 'medium', 'likely', 'Predictable random value for a secret', 'This random generator is not designed to be unpredictable.',
          'Tokens made with it can be guessed.', py ? 'Use the secrets module, for example secrets.token_urlsafe().' : 'Use crypto.getRandomValues or crypto.randomUUID().')
      if (js && /\bdocument\.write\(/.test(l))
        add(i, 'Security', 'medium', 'likely', 'document.write', 'document.write inserts raw HTML and blocks page parsing.',
          'With dynamic content it is an injection risk, and after load it wipes the page.', 'Create elements and set textContent instead.')

      // ---------------- variable usage and cleanup
      if (py && /^(list|dict|str|sum|max|min|len|set|map|filter|open)\s*=[^=]/.test(l))
        add(i, 'Cleanup', 'low', 'likely', 'Built-in name replaced', l.split('=')[0].trim() + ' now hides Python’s built-in of the same name.',
          'Later calls like ' + l.split('=')[0].trim() + '(...) in this scope fail or behave differently.', 'Pick a more specific name.')
      if (js && /^console\.(?:log|debug)\(/.test(l) && !/test|spec|script|cli|bin\//i.test(path))
        add(i, 'Cleanup', 'low', 'possible', 'Debug output left in', 'console.log in application code.',
          'Logs can expose data in the user’s console and add noise.', 'Remove it, or route it through a logger that can be switched off.')
      if (/^(?:raise NotImplementedError\b|(?:todo!|unimplemented!|TODO)\(\))/.test(l) ||
          (/^(?:throw\s+(?:new\s+)?(?:Error|Exception)|fatalError)\(\s*Q/.test(l) && /\(\s*["'](?:not implemented|todo)\b/i.test(r)))
        add(i, 'Cleanup', 'medium', 'likely', 'Unfinished implementation', 'This path still signals an unfinished operation at runtime.',
          'A user who reaches it gets an error instead of a result.', 'Complete the operation or hide its entry point until it is ready. Test its caller too.')
      if (js && /^(?:export )?(?:let|var|const) (?:mock|dummy|fake|placeholder)[_A-Z]\w*\s*=/.test(l) && !/test|fixtures?|stories|example|spec/i.test(path))
        add(i, 'Cleanup', 'low', 'possible', 'Possible placeholder data', 'A fixture-style name appears in application code.',
          'Example data can reach real users.', 'Check whether the UI still displays example data. Test loading, empty and failed responses.')
      if (js && /\b(?:total|subtotal)\b/i.test(l) && /\.reduce\(\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*=>\s*\1\s*\+\s*\2\.price\s*,\s*0\s*\)/.test(l) && lines.some(x => /\bquantity\s*:\s*number\b/.test(x)))
        add(i, 'Bug risk', 'high', 'possible', 'Check the order quantity', 'This file declares a quantity field, but this total only adds each price once.',
          'Two of the same item would be charged once.', 'If price is per unit, multiply by quantity. Test two units at 10 each and expect 20.')

      // ---------------- feature ideas
      if (js && /\blocalStorage\.setItem\(/.test(l))
        add(i, 'Feature', 'info', 'possible', 'Offer a restore option', 'This view saves data locally. A returning user might want to resume their work.', '',
          'If you do not already offer it, preview the saved state and let the user restore or discard it. Handle stale data.')
      if (js && /\bawait\s+fetch\s*\(/.test(l))
        add(i, 'Feature', 'info', 'possible', 'Let users retry a failed request', 'This call waits for a network response. A temporary failure could interrupt the task.', '',
          'For a read-only request, consider a retry button that preserves inputs and shows a loading state.')
      // UI files only: a filter() in backend code is not a list a user is looking at.
      if (js && /\.(?:jsx|tsx)$/.test(path) && /\.filter\(/.test(l))
        add(i, 'Feature', 'info', 'possible', 'Help users reset filters', 'A filtered list may have no matching results.', '',
          'If this list powers a view, consider showing active filters and a clear-all action when it is empty.')
      if (/^(jsx|tsx)$/.test(ext) && /\bonSubmit\s*=/.test(l) && !/disabled\s*=/.test(text))
        add(i, 'Feature', 'info', 'possible', 'Prevent double submission', 'This form has no disabled state while it submits.', '',
          'Disable the submit button while the request runs and show progress.')

      // ---------------- repeated block within the same file
      if (!duplicateLocal && l.length > 8 && i + 6 <= lines.length) {
        const part = lines.slice(i, i + 6).map(s => s.trim())
        if (part.filter(s => s.length > 10).length >= 4) {
          const key = raw.slice(i, i + 6).map(s => s.trim()).join('\n')
          const other = local.get(key)
          if (other === undefined) local.set(key, i)
          else if (i - other >= 6) {
            duplicateLocal = true
            add(i, 'Cleanup', 'low', 'confirmed', 'Repeated block in this file', 'These six lines also appear at line ' + (other + 1) + '.',
              'When one copy is fixed, the other is easy to forget.', 'Extract a helper and call it from both places.')
          }
        }
      }
    }

    // Logic and complexity from block structure (docs/structure.js).
    if (globalThis.PerchStructure && syntaxOk && (js || py || java)) {
      for (const n of PerchStructure.analyze(lines, raw, py ? 'py' : java ? 'java' : 'js'))
        add(n.line, n.kind, n.severity, n.certainty, n.title, n.reason, n.why, n.action, n.suggestion, n.rule)
    }
    // Semantics on a real syntax tree (docs/semantic.js): reachability, missing returns, constant
    // values, async and void results, values overwritten unread. Facts about exported functions go
    // to the project summary for checks across files.
    if (globalThis.PerchSemantic && syntaxOk) {
      if (js && globalThis.babelParser && text.length <= 400000) {
        try { notes.facts = PerchSemantic.analyzeJs(text, ext, add) } catch { notes.facts = null }
      } else if (py) PerchSemantic.analyzePython(lines, add)
    }
    // Rules about a JavaScript built-in: drop the finding where the name is a local binding on that
    // line (function f(parseInt) {...}), using scope resolution on the syntax tree. Without a tree,
    // fall back to any declaration of the name in the file.
    const scoped = notes.facts && notes.facts.builtins
    // No syntax tree ran: the line-based fallbacks stand in for the tree checks.
    if (!scoped) for (const n of fallbacks) {
      if (notes.length >= 40) break
      const per = (counts.get(n.rule) || 0) + 1
      counts.set(n.rule, per)
      if (per <= 5) notes.push(n)
    }
    for (let k = notes.length - 1; k >= 0; k--) {
      const n = notes[k]
      if (!n.builtin) continue
      const b = scoped && scoped[n.builtin], at = n.line - 1
      if (scoped ? b && b.local.includes(at) && !b.global.includes(at) : own(n.builtin)) notes.splice(k, 1)
      else delete n.builtin
    }
    checkFixes(notes, raw, ext, py, js, syntaxOk)
    return notes
  }

  // Whole-line suggestions ({line}) are only shown when they change the line and, where a parser is
  // available, the file still parses with the line replaced. Anything else is dropped rather than
  // shown as a correction. At most 12 per file are checked (each check parses the file once).
  function checkFixes(notes, raw, ext, py, js, syntaxOk) {
    let budget = 12
    for (const n of notes) {
      const s = n.suggestion
      if (!s || typeof s !== 'object') continue
      n.suggestion = ''
      const k = n.line - 1, line = typeof s.line === 'string' ? s.line : null
      if (line === null || raw[k] === undefined || line === raw[k] || /[\r\n]/.test(line) || !line.trim()) continue
      if (syntaxOk && (py || js)) {
        if (budget-- <= 0) continue
        const next = raw.slice(); next[k] = line
        if (py ? pythonSyntax(next).errors.length : (js && globalThis.babelParser && (jsSyntax(next.join('\n'), ext) || tsSyntax(next.join('\n'), ext)))) continue
      }
      n.suggestion = line
    }
  }

  function splitArgs(text) {
    const parts = []
    let depth = 0, start = 0
    for (let k = 0; k < text.length; k++) {
      const ch = text[k]
      if ('([{'.includes(ch)) depth++
      else if (')]}'.includes(ch)) depth--
      else if (ch === ',' && depth === 0) { parts.push(text.slice(start, k)); start = k + 1 }
    }
    parts.push(text.slice(start))
    return parts.map(s => s.trim()).filter(Boolean)
  }

  function rank(a, b) {
    return (SEVERITY[a.severity] - SEVERITY[b.severity]) || (CERTAINTY[a.certainty] - CERTAINTY[b.certainty]) ||
      (b.confidence || 0) - (a.confidence || 0) || (a.order - b.order)
  }

  function hash(text) {
    let h = 0x811c9dc5
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
    return (h >>> 0).toString(36) + ':' + text.length
  }

  // Two identities per finding. `id` is unique in one review and is used to
  // select and navigate. `fingerprint` is used to remember a dismissal: file,
  // rule, enclosing function, the code on the line and which occurrence of that
  // code it is, without the line number, so edits elsewhere keep it.
  const SCOPE_HEAD = /^(\s*)(?:(?:export|default|async|public|private|protected|static|final|abstract|override)\s+)*(?:def|class|function\*?|interface|enum)\s+([A-Za-z_$][\w$]*)|^(\s*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]*)?=>|[A-Za-z_$][\w$]*\s*=>)|^(\s*)(?:(?:public|private|protected|static|final|abstract|synchronized|async|override|get|set)\s+)*(?:[\w<>\[\],.?]+\s+)?([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?::[^{;]*)?\{?\s*$/
  const NOT_SCOPE = /^(?:if|for|while|switch|catch|return|else|do|try|with|new|typeof|await|elif|except)$/
  function scopeOf(rawLines, line) {
    const names = []
    let limit = Infinity
    const own = rawLines[line] || ''
    if (own.trim()) limit = own.match(/^\s*/)[0].length
    for (let i = line - 1; i >= 0 && limit > 0; i--) {
      const l = rawLines[i]
      if (!l.trim()) continue
      const ind = l.match(/^\s*/)[0].length
      if (ind >= limit) continue
      const m = SCOPE_HEAD.exec(l)
      const name = m && (m[2] || m[4] || m[6])
      if (name && !NOT_SCOPE.test(name)) names.unshift(name)
      limit = ind
    }
    return names.join('.')
  }
  function identify(notes, linesOf) {
    const occurrences = new Map(), ids = new Map()
    const ordered = notes.map((n, k) => [n, k]).sort((a, b) => a[0].path < b[0].path ? -1 : a[0].path > b[0].path ? 1 : a[0].line - b[0].line || a[1] - b[1])
    for (const [n] of ordered) {
      const rawLines = linesOf(n.path)
      const code = (rawLines[n.line - 1] || '').trim().replace(/\s+/g, ' ')
      const base = [n.path, n.rule || n.title, scopeOf(rawLines, n.line - 1), code].join('\u0000')
      const k = occurrences.get(base) || 0
      occurrences.set(base, k + 1)
      n.fingerprint = hash(base + '\u0000' + k)
      const idBase = [n.path, n.line, n.rule || n.title, n.title].join('\u0000'), j = ids.get(idBase) || 0
      ids.set(idBase, j + 1)
      n.id = hash(idBase + '\u0000' + j)
    }
    return notes
  }

  // A session keeps per-file results, so unchanged files are not analysed again.
  function session() {
    const cache = new Map(), split = new Map()
    function review(sources) {
      const notes = [], seen = new Map()
      let limited = false, analyzed = 0, reused = 0, order = 0
      const live = new Set()
      for (const {path, text} of sources) {
        live.add(path)
        const h = hash(text)
        let entry = cache.get(path)
        if (CONFIG.test(path)) {
          // tsconfig.json / jsconfig.json: read for module paths, never reviewed as code.
          if (!entry || entry.h !== h) { entry = {h, notes: [], blocks: [], summary: null, config: readConfig(path, text)}; cache.set(path, entry) }
          continue
        }
        if (!entry || entry.h !== h) {
          const ext = path.split('.').pop().toLowerCase()
          const raw = text.split(/\r\n?|\n/)
          const lines = clean(raw, ext === 'py')
          const blocks = []
          for (let i = 0; i + 6 <= lines.length && blocks.length < 4000; i++) {
            const l = lines[i].trim()
            if (l.length <= 8 || lines.slice(i, i + 6).filter(s => s.trim().length > 10).length < 4) continue
            blocks.push([i, raw.slice(i, i + 6).map(s => s.trim()).join('\n')])
          }
          const fileNotes = analyzeFile(path, text)
          const broken = fileNotes.some(n => n.rule === 'python-syntax' || n.rule === 'js-syntax')
          const summary = globalThis.PerchProject && !broken ? PerchProject.summarize(path, lines, raw) : null
          if (summary && fileNotes.facts) summary.facts = fileNotes.facts
          entry = {h, notes: fileNotes, blocks, summary}
          cache.set(path, entry)
          analyzed++
        } else reused++
        for (const n of entry.notes) notes.push({...n, order: order++})
        if (entry.notes.length >= 40) limited = true
        let reported = false
        for (const [i, key] of entry.blocks) {
          if (seen.size >= 30000) break
          const other = seen.get(key)
          if (!other) seen.set(key, {path, line: i + 1})
          else if (other.path !== path && !reported) {
            reported = true
            notes.push({path, line: i + 1, kind: 'Cleanup', severity: 'low', certainty: 'confirmed', rule: 'duplicate-across-files',
              title: 'Repeated block across files', reason: 'Six lines also appear in ' + other.path + ' at line ' + other.line + '.',
              why: 'When one copy changes, the other can drift out of step.',
              action: 'Compare both uses. If they should change together, extract a shared helper and test each caller.', suggestion: '', order: order++})
          }
        }
      }
      for (const path of cache.keys()) if (!live.has(path)) cache.delete(path)
      // Cross-file pass over the cached summaries of every live file.
      let project = null
      if (globalThis.PerchProject) {
        const configs = [...live].map(p => cache.get(p) && cache.get(p).config).filter(Boolean)
        const result = PerchProject.link([...live].map(p => cache.get(p) && cache.get(p).summary).filter(Boolean), {configs})
        const perFile = new Map()
        for (const n of result.notes) {
          const key = n.path + '\n' + n.rule, count = (perFile.get(key) || 0) + 1
          perFile.set(key, count)
          if (count <= 5) notes.push({...n, order: order++})
        }
        project = result.stats
      }
      notes.sort(rank)
      // Every file is read (cross-file checks need them all); the list keeps the 300 most important.
      if (notes.length > 300) { notes.length = 300; limited = true }
      for (const n of notes) delete n.order
      // Split lines are kept per file version, so unchanged files are not split again.
      const textOf = new Map(sources.map(x => [x.path, x.text]))
      for (const p of split.keys()) if (!live.has(p)) split.delete(p)
      identify(notes, p => {
        const text = textOf.get(p) || '', entry = cache.get(p), h = entry ? entry.h : hash(text)
        let got = split.get(p)
        if (!got || got.h !== h) { got = {h, lines: text.split(/\r\n?|\n/)}; split.set(p, got) }
        return got.lines
      })
      return {notes, limited, analyzed, reused, project}
    }
    return {review, clear: () => { cache.clear(); split.clear() }, sizes: () => ({cache: cache.size, split: split.size})}
  }

  const shared = session()
  function review(sources) { return session().review(sources) }
  // TypeScript and jsconfig project files. Only compilerOptions.baseUrl and paths are used, from the
  // file itself (an "extends" chain is not followed). The text is JSON with comments and trailing commas.
  const CONFIG = /(?:^|\/)[tj]sconfig(?:\.[\w.-]+)?\.json$/i
  function readConfig(path, text) {
    let out = '', i = 0, inString = false
    while (i < text.length) {
      const c = text[i]
      if (inString) { out += c; if (c === '\\') { out += text[i + 1] || ''; i += 2; continue } if (c === '"') inString = false; i++; continue }
      if (c === '"') { inString = true; out += c; i++; continue }
      if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue }
      if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 2; continue }
      out += c; i++
    }
    try {
      const o = (JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')) || {}).compilerOptions || {}
      const paths = {}
      if (o.paths && typeof o.paths === 'object') for (const [k, v] of Object.entries(o.paths)) if (Array.isArray(v)) paths[k] = v.filter(x => typeof x === 'string')
      if (typeof o.baseUrl !== 'string' && !Object.keys(paths).length) return null
      return {dir: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', baseUrl: typeof o.baseUrl === 'string' ? o.baseUrl : null, paths}
    } catch { return null }
  }
  function machine(lines, ext) {
    const py = ext === 'py'
    if (!py && !jsTypes.test(ext) && ext !== 'java') return []
    return PerchPairs.inspect(clean(lines, py), PerchModel, py ? 'py' : ext === 'java' ? 'java' : 'js', lines)
  }
  // For JavaScriptCore: analyse one file, reusing cached results by content.
  function file(path, text) { return shared.review([{path, text}]).notes.filter(n => n.rule !== 'duplicate-across-files') }
  // checkFix: for tests, the check applied to every whole-line suggestion before it is shown.
  const checkFix = (path, text, line, suggestion) => {
    const ext = (path.match(/\.([^.]+)$/) || [])[1] || '', raw = text.split(/\r\n?|\n/), py = ext === 'py', js = /^(?:[mc]?js|jsx|tsx?)$/.test(ext)
    const n = {line, suggestion: {line: suggestion}}
    checkFixes([n], raw, ext, py, js, true)
    return n.suggestion
  }
  return {clean, pythonSyntax, analyzeFile, session, review, machine, file, rank, checkFix}
})()
