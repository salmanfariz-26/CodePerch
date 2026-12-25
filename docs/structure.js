// Logic and complexity analysis for Python, JavaScript/TypeScript and Java.
// Dependency-free, shared by the web worker, Node and JavaScriptCore.
//
// Input: `lines` from PerchEngine.clean (strings masked to Q plus spaces and
// comments removed, columns kept) and the matching `raw` lines. Literal text
// is read from `raw` at the columns a pattern matched in `lines`.
// Output: notes {line (0-based), kind, severity, certainty, title, reason,
// why, action, suggestion, rule, metrics?}. The engine adds path and limits.
globalThis.PerchStructure = (() => {
  const LOOP_LIMIT = 40  // lines of a loop body read when looking for patterns

  // ---------------------------------------------------------------- blocks
  // Python: a block runs from its header to the last line indented deeper.
  // Lines that continue an open bracket belong to the line that opened it.
  function pythonBlocks(lines) {
    const n = lines.length, depth = new Array(n).fill(0), indent = new Array(n).fill(-1)
    let d = 0
    for (let i = 0; i < n; i++) {
      depth[i] = d
      if (lines[i].trim()) indent[i] = lines[i].match(/^\s*/)[0].replace(/\t/g, '        ').length
      for (const c of lines[i]) { if ('([{'.includes(c)) d++; else if (')]}'.includes(c)) d = Math.max(0, d - 1) }
    }
    const statement = i => indent[i] >= 0 && depth[i] === 0
    // headerEnd: the line whose trailing colon closes a (possibly multi-line) header
    const headerEnd = i => {
      for (let k = i; k < Math.min(n, i + 12); k++) if (/:\s*$/.test(lines[k]) && (k === i || depth[k + 1 < n ? k + 1 : k] === 0)) return k
      return i
    }
    const end = new Array(n).fill(-1), stack = []
    let last = -1
    for (let i = 0; i < n; i++) {
      if (!statement(i)) { if (indent[i] >= 0) last = i; continue }
      while (stack.length && indent[i] <= indent[stack[stack.length - 1]]) end[stack.pop()] = last
      stack.push(i)
      last = i
    }
    while (stack.length) end[stack.pop()] = last
    return {statement, indent, headerEnd, end: i => Math.max(end[i], headerEnd(i))}
  }

  // Brace languages: the matching close for every '{', keyed by "line:col".
  function braceMap(lines) {
    const close = new Map(), stack = []
    lines.forEach((l, i) => {
      for (let c = 0; c < l.length; c++) {
        if (l[c] === '{') stack.push(i + ':' + c)
        else if (l[c] === '}' && stack.length) close.set(stack.pop(), i)
      }
    })
    return close
  }
  // The body span of a header on line i: its trailing '{', a '{' opening the
  // next line, or a single statement.
  function braceBody(lines, close, i) {
    const t = lines[i].trimEnd()
    if (t.endsWith('{')) return close.get(i + ':' + (t.length - 1)) ?? lines.length - 1
    const next = lines[i + 1] || ''
    if (/^\s*\{/.test(next)) return close.get((i + 1) + ':' + next.indexOf('{')) ?? lines.length - 1
    return /\)\s*\S/.test(t.replace(/^.*?\(/, '(').replace(/\([^()]*\)/, '()')) ? i : Math.min(i + 1, lines.length - 1)
  }

  // Bracket depth at the start of each line: > 0 means the line continues an
  // open call or literal. Braces count only in Python, where they never open blocks.
  // In brace languages a line ending in ; { or } closes the statement, which keeps
  // lambdas and anonymous classes passed as arguments from reading as one long call.
  function openDepth(lines, py) {
    const out = new Array(lines.length).fill(0)
    let d = 0
    lines.forEach((l, i) => {
      out[i] = d
      for (const c of l) {
        if (c === '(' || c === '[' || (py && c === '{')) d++
        else if (c === ')' || c === ']' || (py && c === '}')) d = Math.max(0, d - 1)
      }
      if (!py && /[;{}]\s*$/.test(l)) d = 0
    })
    return out
  }

  // ---------------------------------------------------------------- loops
  const PY_FOR = /^\s*(?:async\s+)?for\s+(.+?)\s+in\s+(.+?)\s*:\s*(?:#.*)?$/
  function loopVars(text) { return (text.match(/[A-Za-z_$][\w$]*/g) || []).filter(v => !/^(?:const|let|var|final|int|long|var|auto)$/.test(v)) }
  function collection(expr) {
    let e = expr.trim()
    if (/^(?:list|tuple|sorted|set|dict|copy\.copy|copy\.deepcopy)\(|\.copy\(\)$|\[:\]$|^new\s|^\[\.\.\./.test(e)) return ''  // iterating a copy
    const len = /\b(?:len\(\s*([\w.]+)\s*\)|([\w$.]+)\.(?:length|size\(\)))/.exec(e)
    if (len) return len[1] || len[2]
    e = e.replace(/^(?:enumerate|reversed|sorted|list|tuple|iter)\((.*)\)$/, '$1').replace(/\.(?:items|keys|values|entries)\(\)$/, '')
    return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(e) ? e : ''
  }
  function findLoops(lines, lang, py, close) {
    const loops = []
    lines.forEach((l, i) => {
      let vars = null, over = '', index = false
      if (lang === 'py') {
        const m = PY_FOR.exec(l)
        if (m) { vars = loopVars(m[1]); over = collection(m[2]); index = /^range\(/.test(m[2].trim()) }
        else if (/^\s*while\b.*:\s*$/.test(l)) vars = []
      } else {
        let m
        if ((m = /\bfor\s*\(\s*(?:const|let|var|final\s+)?\s*(?:[\w$<>[\],.?]+\s+)?([\w$]+|\[[^\]]*\]|\{[^}]*\})\s+(?:of|in)\s+([^)]+)\)/.exec(l)))
          { vars = loopVars(m[1]); over = collection(m[2]) }
        else if ((m = /\bfor\s*\(\s*(?:final\s+)?[\w$<>[\],.?]+\s+([\w$]+)\s*:\s*([^)]+)\)/.exec(l)))  // Java for-each
          { vars = [m[1]]; over = collection(m[2]) }
        else if ((m = /\bfor\s*\(\s*(?:let|var|int|long|size_t)?\s*([\w$]+)\s*=[^;]*;\s*\1\s*<=?\s*([^;]+);/.exec(l)))
          { vars = [m[1]]; over = collection(m[2]); index = true }
        else if (/\bfor\s*\(/.test(l) || /^\s*(?:\}\s*)?while\s*\(/.test(l)) vars = []
        else if (l.includes('.forEach(') && (m = /([\w$.]+)\.forEach\(\s*(?:async\s*)?(?:\(([^)]*)\)|([\w$]+))\s*=>/.exec(l)))
          { vars = loopVars(m[2] || m[3] || ''); over = collection(m[1]) }
      }
      if (!vars) return
      const end = py ? py.end(i) : braceBody(lines, close, i)
      loops.push({line: i, end, vars, over, index})
    })
    return loops
  }

  // ---------------------------------------------------------------- functions
  const JS_FN = [
    /\bfunction\s*\*?\s*([\w$]+)\s*(?:<[^>]*>)?\(/,
    /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b[^(]*)?\(?[^=]*?\)?\s*(?::[^=]+)?=?>?\s*\{\s*$/,
    /^\s*(?:(?:public|private|protected|static|async|override|readonly|get|set)\s+)*\*?([\w$]+)\s*(?:<[^>]*>)?\([^;]*\)\s*(?::\s*[^{;]+)?\{\s*$/,
  ]
  const JAVA_FN = /^\s*(?:@\w+\s+)*(?:(?:public|private|protected|static|final|synchronized|abstract|default|native)\s+)*(?:<[^>]*>\s*)?(?:[\w$.]+(?:<[^;{}()]*>)?(?:\[\])*\s+)?([\w$]+)\s*\([^;]*\)\s*(?:throws\s+[\w$.,\s]+)?\{\s*$/
  const opens = /\{\s*$/
  const NOT_FN = new Set('if for while switch catch return function new else do try synchronized with'.split(' '))
  function findFunctions(lines, lang, py, close) {
    const fns = []
    lines.forEach((l, i) => {
      let name = ''
      if (lang === 'py') { const m = /^\s*(?:async\s+)?def\s+(\w+)/.exec(l); if (m) name = m[1] }
      else if (lang === 'java') { const m = JAVA_FN.exec(l); if (m && !NOT_FN.has(m[1]) && !/=|\bnew\b|\breturn\b/.test(l)) name = m[1] }
      else for (const re of JS_FN) {
        // The second and third patterns end in "{": test that first, since on long lines that do not
        // end in "{" the second one backtracks for a long time (hundreds of ms on one large file).
        if (re !== JS_FN[0] && !opens.test(l)) continue
        const m = re.exec(l)
        if (m && !NOT_FN.has(m[1]) && !/^\s*(?:\}|else\b)/.test(l)) { name = m[1]; break }
      }
      if (!name) return
      const end = py ? py.end(i) : braceBody(lines, close, i)
      if (end > i) fns.push({name, line: i, end})
    })
    return fns
  }

  // ---------------------------------------------------------------- metrics
  const PY_DECISION = /\b(?:if|elif|for|while|except|and|or)\b|^\s*case\b/g
  const C_DECISION = /\b(?:if|for|while|case|catch)\b|&&|\|\||\?\?|\?(?![.?:])/g
  const PY_CONTROL = /^\s*(?:if|for|while|try|with|match|async\s+for|async\s+with)\b/
  const C_CONTROL = /^\s*(?:if|for|while|switch|try|do)\b|\.forEach\(/
  function measure(fn, fns, lines, lang, py, close) {
    // Lines of nested functions count towards those functions, not this one.
    const nested = fns.filter(g => g !== fn && g.line > fn.line && g.end <= fn.end)
    const own = i => !nested.some(g => i >= g.line && i <= g.end)
    let decisions = 0, depth = 0
    const open = []
    for (let i = fn.line + 1; i <= fn.end; i++) {
      if (!own(i)) continue
      const l = lines[i]
      decisions += (l.match(lang === 'py' ? PY_DECISION : C_DECISION) || []).length
      while (open.length && open[open.length - 1] < i) open.pop()
      if ((lang === 'py' ? PY_CONTROL : C_CONTROL).test(l)) {
        open.push(py ? py.end(i) : braceBody(lines, close, i))
        depth = Math.max(depth, open.length)
      }
    }
    let code = 0
    for (let i = fn.line; i <= fn.end; i++) if (own(i) && lines[i].trim()) code++
    return {complexity: decisions + 1, depth, lines: code}
  }

  // ---------------------------------------------------------------- notes
  const PY_PURE = /^(?:[\w$.\])]+\.(?:strip|lstrip|rstrip|upper|lower|casefold|removeprefix|removesuffix)\(.*\)|(?:sorted|reversed)\(.*\))$/
  const JS_PURE = /^[\w$.\])]+\.(?:trim|trimStart|trimEnd|toUpperCase|toLowerCase|replace|replaceAll|concat|slice|padStart|padEnd|toFixed)\(.*\)\s*;?$/
  const JAVA_PURE = /^[\w$.\])]+\.(?:trim|toUpperCase|toLowerCase|substring)\(.*\)\s*;$/
  function analyze(lines, raw, lang) {
    if (!['py', 'js', 'java'].includes(lang)) return []
    const notes = []
    const add = (i, kind, severity, certainty, title, reason, why, action, suggestion = '', rule = title, extra = {}) =>
      notes.push({line: i, kind, severity, certainty, title, reason, why, action, suggestion, rule, ...extra})
    const py = lang === 'py' ? pythonBlocks(lines) : null
    const close = py ? null : braceMap(lines)
    const loops = findLoops(lines, lang, py, close)
    const fns = findFunctions(lines, lang, py, close)
    const depthAt = openDepth(lines, lang === 'py')
    // The keyword of the nearest Python block header above line i (class, def, try...).
    const enclosing = i => {
      if (lang !== 'py' || !py) return ''
      const own = py.indent[i]
      for (let k = i - 1; k >= 0; k--)
        if (py.statement(k) && py.indent[k] >= 0 && py.indent[k] < own) return (/^\s*(?:async\s+)?(\w+)/.exec(lines[k]) || [])[1] || ''
      return ''
    }
    const statementStart = k => { while (k > 0 && depthAt[k] > 0) k--; return k }
    const word = v => new RegExp('(?<![\\w$.])' + v.replace(/[$.]/g, '\\$&') + '(?![\\w$])')

    // -- functions: size, branching, nesting; exponential recursion
    for (const fn of fns) {
      const m = measure(fn, fns, lines, lang, py, close)
      const parts = []
      if (m.complexity >= 16) parts.push(m.complexity + ' decision points (cyclomatic complexity ' + m.complexity + ')')
      if (m.depth >= 5) parts.push('blocks nested ' + m.depth + ' levels deep')
      if (m.lines > 120) parts.push(m.lines + ' lines of code')
      if (parts.length)
        add(fn.line, 'Complexity', m.complexity >= 26 || m.depth >= 7 ? 'medium' : 'low', 'likely', 'Complex function',
          fn.name + ' has ' + parts.join(', ') + '.',
          'Every decision point is another path to test. Functions this size hide bugs in rarely taken branches and are hard to change safely.',
          'Split independent steps into named helpers, return early for edge cases to flatten the nesting, and test each branch.',
          '', 'complex-function', {metrics: m})

      // f(n - 1) + f(n - 2) without a cache grows exponentially.
      let mentions = 0, shrinking = 0
      for (let i = fn.line + 1; i <= fn.end && mentions < 2; i++) {
        const l = lines[i]
        for (let k = l.indexOf(fn.name); k >= 0 && mentions < 2; k = l.indexOf(fn.name, k + 1)) mentions++
      }
      if (mentions >= 2) {
        const self = new RegExp('(?:^|[^\\w$.])(?:(?:self|this)\\.)?' + fn.name.replace(/\$/g, '\\$') + '\\s*\\(([^()]*)\\)', 'g')
        for (let i = fn.line + 1; i <= fn.end; i++)
          for (const c of lines[i].matchAll(self)) if (/[\w$\]]\s*-\s*[12]\b/.test(c[1])) shrinking++
      }
      const above = shrinking >= 2 ? lines.slice(Math.max(0, fn.line - 3), fn.line).join(' ') : ''
      const body = shrinking >= 2 ? lines.slice(fn.line, fn.end + 1).join(' ') : ''
      if (shrinking >= 2 && !/@(?:functools\.)?(?:lru_)?cache\b|@memo|\bmemo\b|\bcache\b|\bdp\b|\btable\b/i.test(above + ' ' + body))
        add(fn.line, 'Complexity', 'medium', 'likely', 'Exponential recursion', fn.name + ' calls itself more than once with n - 1 and n - 2 and keeps no cache, so the same values are computed again and again.',
          'The work roughly doubles with every step of n: about O(2^n). An input of 40 can take minutes.',
          lang === 'py' ? 'Add @functools.cache above the function, or build the answer bottom-up in a loop: about O(n).' : 'Cache results in a Map keyed by the argument, or build the answer bottom-up in a loop: about O(n).',
          '', 'exponential-recursion')
    }

    // -- loops: nested lookups, deep nesting, reused variables, mutation
    const flaggedNest = new Set()
    for (const inner of loops) {
      const outers = loops.filter(o => o !== inner && o.line < inner.line && o.end >= inner.end)
      if (!outers.length) continue
      const outer = outers[outers.length - 1]
      // Reused loop variable.
      for (const o of outers) {
        const same = inner.vars.find(v => o.vars.includes(v) && v !== '_')
        const sharedIterator = inner.over && inner.over === o.over  // both loops drain one iterator, on purpose
        if (same && !sharedIterator && !/\blet\b|\bconst\b/.test(lines[inner.line]))
          add(inner.line, 'Logic', 'medium', 'likely', 'Loop variable reused', 'This loop reuses ' + same + ', which the loop on line ' + (o.line + 1) + ' is already using.',
            'The inner loop overwrites the outer value, so the outer loop continues from the wrong place or reads the wrong item.',
            'Give the inner loop its own variable name.', '', 'loop-variable-reused')
      }
      // Nested lookup: an equality between an outer and an inner loop value.
      if (outer.vars.length && inner.vars.length && !flaggedNest.has(outer.line)) {
        const ov = outer.vars.map(word), iv = inner.vars.map(word)
        for (let i = inner.line; i <= Math.min(inner.end, inner.line + LOOP_LIMIT); i++) {
          const l = lines[i]
          if (!/==|\.equals\(/.test(l) || l.includes('%') || !/^\s*(?:\}\s*)?(?:(?:else\s+)?if|elif|while)\b|\?|\breturn\b/.test(l) || !ov.some(r => r.test(l)) || !iv.some(r => r.test(l))) continue
          const sides = []
          for (const m of l.matchAll(/([^()=!<>&|,:]+?)\s*(?:===?|\.equals\()\s*([^()=!<>&|,:]+)/g)) sides.push([m[1].replace(/^\s*(?:if|elif|while|return|and|or|not)\b/, ''), m[2].replace(/\b(?:and|or)\b.*$/, '')])
          const has = (txt, rs) => rs.some(r => r.test(txt))
          if (!sides.some(([a, b]) => (has(a, ov) && !has(a, iv) && has(b, iv) && !has(b, ov)) || (has(a, iv) && !has(a, ov) && has(b, ov) && !has(b, iv)))) continue
          const same = outer.over && outer.over === inner.over
          const cost = same ? 'O(n²)' : 'O(n × m)'
          flaggedNest.add(outer.line)
          add(inner.line, 'Complexity', 'low', 'possible', 'Nested loop lookup, ' + cost,
            (same ? 'Every item of ' + outer.over + ' is compared with every other item' : 'For each item of the outer loop, the inner loop scans ' + (inner.over || 'a collection') + ' again') + ' to find a match (line ' + (i + 1) + ').',
            'The work grows with the product of the two sizes: 10,000 items means about ' + (same ? '50 million' : '100 million') + ' comparisons.',
            lang === 'py' ? 'Build a set or dict keyed by the compared value once, then look each item up: about O(n + m).'
              : lang === 'java' ? 'Build a HashSet or HashMap keyed by the compared value once, then look each item up: about O(n + m).'
                : 'Build a Set or Map keyed by the compared value once, then look each item up: about O(n + m).',
            '', 'nested-loop-lookup', {estimate: cost})
          break
        }
      }
      if (outers.length >= 2 && inner.over && outers.every(o => o.over) && !flaggedNest.has('d' + outers[0].line)) {
        flaggedNest.add('d' + outers[0].line)
        add(inner.line, 'Complexity', 'info', 'possible', 'Three nested loops, O(n³)', 'This loop runs inside two other loops (lines ' + outers.map(o => o.line + 1).join(' and ') + ').',
          'Doubling the input makes this part about eight times slower.', 'Check whether one level can become a lookup table or a precomputed sum. Matrix-style work may genuinely need all three.',
          '', 'triple-nested-loop', {estimate: 'O(n³)'})
      }
    }
    for (const loop of loops) {
      if (!loop.over || !/^[\w$]+(?:\.[\w$]+)?$/.test(loop.over)) continue
      const target = loop.over.replace(/[$.]/g, '\\$&')
      const mutate = new RegExp('(?<![\\w$.])' + target + '\\s*\\.\\s*(remove|append|insert|pop|clear|extend|add|discard|splice|push|shift|unshift|delete|put)\\s*\\(|\\bdel\\s+' + target + '\\s*\\[')
      for (let i = loop.line + 1; i <= Math.min(loop.end, loop.line + LOOP_LIMIT); i++) {
        const m = mutate.exec(lines[i])
        if (!m) continue
        const after = lines.slice(i, Math.min(i + 3, loop.end + 1)).join(' ')  // only inside the loop
        if (/\b(?:break|return|throw|raise)\b/.test(after)) break  // changing then leaving is safe
        if (loop.index && loop.vars[0] && new RegExp('(?<![\\w$.])' + loop.vars[0] + '\\s*(?:[-+]=|=[^=]|--|\\+\\+)|(?:--|\\+\\+)' + loop.vars[0] + '\\b').test(lines.slice(loop.line + 1, loop.end + 1).join('\n'))) break
        const grow = /^(append|insert|extend|add|push|unshift|put)$/.test(m[1] || '')
        add(i, 'Logic', 'high', 'likely', 'Collection changed while looping over it', 'This line changes ' + loop.over + ' inside the loop over ' + loop.over + ' (line ' + (loop.line + 1) + ').',
          grow ? 'Adding items can make the loop run forever or skip work.'
            : lang === 'java' ? 'Java throws ConcurrentModificationException, or an index loop skips the item after each removal.'
              : lang === 'py' && /\.(?:keys|items|values)\(\)|^\s*for\s+\w+\s+in\s+\w+\s*:/.test(lines[loop.line]) && /pop|del/.test(m[0]) ? 'Removing while iterating skips the next item, and for a dict Python raises RuntimeError.'
                : 'Removing items shifts the rest, so the item after each removal is skipped.',
          lang === 'py' ? 'Loop over a copy (for x in list(items)) or build a new collection with a comprehension.'
            : lang === 'java' ? 'Use an Iterator and iterator.remove(), or removeIf().'
              : 'Build a new array with filter(), or loop backwards when removing by index.',
          '', 'mutate-while-iterating')
        break
      }
    }

    // -- line patterns
    const ifChains = new Map()  // indentation -> conditions seen in the current if/elif chain
    let switchIndent = -1, caseOpen = -1, caseBody = false
    const finallyEnds = []
    lines.forEach((l, i) => {
      const t = l.trim(), r = raw[i] || ''
      if (!t) return
      const code = r.slice(0, l.length)  // raw text without the comment, same columns
      const indentNow = l.match(/^\s*/)[0].length
      const text = (m, k) => code.slice(m.indices[k][0], m.indices[k][1]).trim()
      // Suggestion: the original line with the connective inside match m replaced (found on the masked
      // line, applied at the same columns of the raw line, so strings and comments are kept).
      // The search starts after the first value (group 2): a masked string is Q plus spaces, and those
      // spaces must not be read as the spaces around the connective.
      // No suggestion when another connective shares the line: precedence would change what the rest means.
      const swapJoin = (m, re, repl) => { if (/&&|\|\||\b(?:and|or)\b/.test(l.slice(0, m.indices[0][0]) + ' ' + l.slice(m.indices[0][1]))) return ''; const g = m.indices[2], s = g ? g[0] + r.slice(g[0], g[1]).trimEnd().length : m.indices[0][0], e = m.indices[0][1], c = re.exec(l.slice(s, e)); return c ? {line: r.slice(0, s + c.index) + repl + r.slice(s + c.index + c[0].length)} : '' }

      // Condition always true: x == 'a' or 'b'
      // A Q in the masked line is a string only where the original line has a quote at that column;
      // otherwise it is a real name such as Q or Qty.
      const isLiteral = (m, k) => !!m.indices[k] && (l[m.indices[k][0]] !== 'Q' || /["']/.test(r[m.indices[k][0]] || ''))
      const orConst = lang === 'py' ? /==\s*[^\s=]+\s+or\s+(Q\s*|-?\d+(?:\.\d+)?\b)(?=\s*(?:or\b|and\b|:|\)|$))/dg
        : /[!=]==?\s*[^\s|&=]+\s*\|\|\s*(Q\s*|-?\d+(?:\.\d+)?\b)(?=\s*(?:\|\||&&|\)|$))/dg
      if ((t.includes(' or ') || t.includes('||')) && /\b(?:if|elif|while)\b|\breturn\b|\?/.test(t) && [...l.matchAll(orConst)].some(m => isLiteral(m, 1))) {
        const v = /([\w$.]+)\s*===?\s*/.exec(t)
        add(i, 'Logic', 'high', 'likely', 'Condition is always true', 'The part after ' + (lang === 'py' ? 'or' : '||') + ' is a plain value, not a comparison, so it is always truthy.',
          'The branch runs for every input, not only for the values you listed.',
          lang === 'py' ? 'Compare each value, or use membership: ' + (v ? v[1] : 'x') + ' in (…).' : 'Compare each value, or use [ … ].includes(' + (v ? v[1] : 'x') + ').',
          '', 'always-true-or')
      }
      // x != 'a' or x != 'b' is always true; x == 'a' and x == 'b' is always false. In JavaScript the first
      // operand must not follow typeof: typeof x === 'number' && x === 0 compares two different things.
      {
        const ne = lang === 'py' ? /(?<![\w.])([\w.]+)\s*!=\s*(Q *|-?\d+(?:\.\d+)?)\s+or\s+\1\s*!=\s*(Q *|-?\d+(?:\.\d+)?)(?![\w.])/d : /(?<![\w$.])(?<!\btypeof\s+)([\w$.]+)\s*!==?\s*(Q *|-?\d+(?:\.\d+)?)\s*\|\|\s*\1\s*!==?\s*(Q *|-?\d+(?:\.\d+)?)(?![\w$.])/d
        const m = (t.includes('!=') && (t.includes(' or ') || t.includes('||'))) ? ne.exec(l) : null
        // Only two different literal values are certain to differ (x != a or x != b is false when a == b == x).
        // text() reads the original line, so strings compare by their real contents; isLiteral keeps names such as Qa out.
        if (m && text(m, 2) !== text(m, 3) && isLiteral(m, 2) && isLiteral(m, 3))
          add(i, 'Logic', 'high', 'likely', 'Condition is always true', m[1] + ' cannot equal both values at once, so one of the two "not equal" checks is always true.',
            'The branch runs for every value, including the two you meant to exclude.', 'Use ' + (lang === 'py' ? 'and' : '&&') + ' to require both, or a membership test.',
            swapJoin(m, lang === 'py' ? /\s+or\s+/ : /\s*\|\|\s*/, lang === 'py' ? ' and ' : ' && '), 'always-true-not-equal')
        const eq = lang === 'py' ? /(?<![\w.])([\w.]+)\s*==\s*(Q\s*|-?\d+(?:\.\d+)?)\s+and\s+\1\s*==\s*(Q\s*|-?\d+(?:\.\d+)?)(?![\w.])/d
          : /(?<![\w$.])(?<!\btypeof\s+)([\w$.]+)\s*===?\s*(Q\s*|-?\d+(?:\.\d+)?)\s*&&\s*\1\s*===?\s*(Q\s*|-?\d+(?:\.\d+)?)(?![\w$.])/d
        const e = (t.includes('==') && (t.includes(' and ') || t.includes('&&'))) ? eq.exec(l) : null
        if (e && text(e, 2) !== text(e, 3) && isLiteral(e, 2) && isLiteral(e, 3))
          add(i, 'Logic', 'high', 'likely', 'Condition is always false', e[1] + ' cannot equal two different values at once.',
            'This branch can never run.', 'Use ' + (lang === 'py' ? 'or' : '||') + ' if either value should match.',
            swapJoin(e, lang === 'py' ? /\s+and\s+/ : /\s*&&\s*/, lang === 'py' ? ' or ' : ' || '), 'always-false-and')
      }
      // A length is never negative.
      {
        const m = /[<>]=?\s*0/.test(t) ? /(?:\blen\([^()]*\)|[\w$)\]]\.(?:length|size\(\)|count\(\)))\s*(<\s*0|>=\s*0)(?![\d.])/.exec(t) : null
        if (m)
          add(i, 'Logic', 'medium', 'likely', m[1].startsWith('<') ? 'Condition is always false' : 'Condition is always true', 'A length or size is never negative, so "' + m[1].replace(/\s+/g, ' ') + '" never changes the result.',
            m[1].startsWith('<') ? 'This check can never pass, so the empty case it was meant to catch is not handled.' : 'This check always passes, so it does not guard anything.',
            'To test for an empty collection, compare with == 0 or use its emptiness check.', '', 'length-sign')
      }
      // JavaScript: 0 < x < 10 compares a boolean with 10.
      if (lang === 'js' && (t.match(/ [<>]=? /g) || []).length >= 2 && /(?<![\w$.])[\w$.]+\s+(?:<|<=|>|>=)\s+[\w$.]+\s+(?:<|<=|>|>=)\s+[\w$.]+/.test(t) && !/\bextends\b|\bimplements\b/.test(t))
        add(i, 'Logic', 'high', 'likely', 'Chained comparison', 'JavaScript compares left to right: a < b < c becomes (true or false) < c.',
          'true counts as 1 and false as 0, so the range check gives the wrong answer for many values.', 'Write two comparisons joined with &&: a < b && b < c.', '', 'chained-comparison')
      // typeof can only return a fixed set of strings.
      if (lang === 'js' && r.includes('typeof')) {
        const m = /typeof\s+[\w$.[\]]+\s*[!=]==?\s*(['"])([^'"]*)\1|(['"])([^'"]*)\3\s*[!=]==?\s*typeof\b/.exec(r)
        const valid = ['undefined', 'object', 'boolean', 'number', 'string', 'function', 'symbol', 'bigint']
        const got = m && (m[2] ?? m[4])
        if (got !== null && got !== undefined && !valid.includes(got)) {
          const best = valid.map(v => [v, [...v].filter((c, k) => got[k] === c).length]).sort((a, b) => b[1] - a[1])[0][0]
          add(i, 'Logic', 'high', 'confirmed', 'typeof never returns this', 'typeof returns one of ' + valid.join(', ') + '. "' + got + '" is not one of them.',
            'The comparison is always false (or always true with !==), so the check never works.', 'Compare with "' + best + '".',
            {line: (at => r.slice(0, at) + best + r.slice(at + got.length))(m.index + m[0].indexOf(m[1] ?? m[3]) + 1)}, 'typeof-value')
        }
      }
      // Repeated condition in one if/elif chain.
      {
        let cond = null, starts = false
        if (lang === 'py') {
          const m = /^(\s*(if|elif)\s+)(.*):\s*$/.exec(l)
          if (m) { cond = code.slice(m[1].length, m[1].length + m[3].length); starts = m[2] === 'if' }
        } else {
          const m = /^\s*(\}\s*)?(else\s+)?if\s*\(/.exec(l)
          if (m) {
            const open = l.indexOf('(', m.index + m[0].length - 1)
            let depth = 0, end = -1
            for (let k = open; k < l.length; k++) { if (l[k] === '(') depth++; else if (l[k] === ')' && --depth === 0) { end = k; break } }
            if (end > 0) { cond = code.slice(open + 1, end); starts = !m[2] }
          }
        }
        const level = indentNow
        if (cond !== null) {
          const key = cond.replace(/\s+/g, ' ').trim()
          if (starts) ifChains.set(level, new Map([[key, i]]))
          else {
            const chain = ifChains.get(level)
            if (chain && chain.has(key) && !/\(/.test(key) && !/^(?:True|False|true|false|0|1|None|null)$/.test(key))
              add(i, 'Logic', 'medium', 'likely', 'Repeated condition', 'This condition already appears on line ' + (chain.get(key) + 1) + ' in the same if chain.',
                'Only the first matching branch runs, so this branch can never be reached.', 'Change it to the case you meant, or merge the two branches.', '', 'repeated-condition')
            else if (chain) chain.set(key, i)
          }
        } else if (!/^(?:\}|else\b|elif\b|\{)/.test(t)) {
          for (const k of [...ifChains.keys()]) if (k >= level) ifChains.delete(k)
        }
      }
      // switch: a case that runs into the next one.
      if (lang !== 'py') {
        if (/^switch\s*\(/.test(t)) { switchIndent = indentNow; caseOpen = -1 }
        else if (switchIndent >= 0 && indentNow <= switchIndent && /^\}/.test(t)) switchIndent = -1
        else if (switchIndent >= 0 && /^(?:case\b.*|default\s*):/.test(t)) {
          if (caseOpen >= 0 && caseBody) {
            let k = i - 1
            while (k > caseOpen && !lines[k].trim()) k--
            k = statementStart(k)
            const lastLine = lines[k].trim(), before = (lines[statementStart(Math.max(caseOpen, k - 1))] || '').trim()
            const ends = s => /^(?:break|return|throw|continue)\b|\b(?:break|return|throw|continue)\b[^;]*;?\s*\}?\s*$|process\.exit|System\.exit/.test(s)
            const noted = raw.slice(caseOpen, i).some(x => /fall\s*-?\s*s?\s*through|no break|intentional/i.test(x))
            if (!ends(lastLine) && !(lastLine === '}' && ends(before)) && !noted)
              add(i, 'Logic', 'medium', 'likely', 'Case falls through', 'The case above this line has no break, return or throw, so execution continues into this case.',
                'Both cases run for the first value, which is rarely intended.', 'Add break at the end of the previous case, or a "falls through" comment if it is deliberate.', '', 'switch-fallthrough')
          }
          caseOpen = i
          caseBody = t.replace(/^(?:case\b.*?|default\s*):/, '').replace(/^\s*\{/, '').trim().length > 0
        } else if (switchIndent >= 0 && caseOpen >= 0 && !/^\}?$/.test(t)) caseBody = true
      }
      // Self-assignment.
      {
        const m = t.includes('=') && !depthAt[i] ? /^((?:self\.|this\.)?[\w$]+(?:\.[\w$]+)*)\s*=\s*([\w$.]+)\s*;?$/.exec(t) : null
        const next = m ? (lines.slice(i + 1, i + 4).find(x => x.trim()) || '').trim() : ''
        // Python `Name = Name` at module or class level re-exports a name on purpose.
        const reexport = () => lang === 'py' && (/^[A-Z]/.test(m[1]) || !/^\s/.test(l) || ['class', 'try'].includes(enclosing(i)))
        if (m && m[1] === m[2] && !/^[-+*/%&|^.?:]/.test(next) && !reexport())
          add(i, 'Logic', 'low', 'likely', 'Value assigned to itself', m[1] + ' is assigned its own value.',
            'Nothing changes, so the value you meant to store, often a parameter with a similar name, is lost.', 'Assign the value you meant, for example self.name = name.', '', 'self-assignment')
      }
      // Result thrown away: strings are immutable, sorted() returns a new list.
      {
        const pure = lang === 'py' ? PY_PURE : lang === 'java' ? JAVA_PURE : JS_PURE
        const prev = (lines.slice(Math.max(0, i - 3), i).reverse().find(x => x.trim()) || '').trim()
        const continued = /[-+*/%&|^=,(?.]$|\\$/.test(prev) || /^[.?:]/.test(t)
        if (!depthAt[i] && !continued && (t.endsWith(')') || t.endsWith(';'))) if (pure.test(t) && !/inplace\s*=\s*True/.test(t) && !/^(?:return|await|yield)\b/.test(t))
          add(i, 'Logic', 'medium', 'likely', 'Result is discarded', 'This call returns a new value and leaves the original unchanged, but the result is not stored.',
            'The code reads as if it changes the value, yet nothing happens.', lang === 'py' && /^sorted\(/.test(t) ? 'Assign the result, or use list.sort() to sort in place.' : 'Assign the result back, for example name = name.strip().',
            '', 'discarded-result')
        if (lang === 'js' && !depthAt[i] && /^[\w$.\])]+\.map\(.*\)\s*;?$/.test(t) && !/^(?:return|await)\b/.test(t))
          add(i, 'Logic', 'low', 'possible', 'map result unused', 'map builds a new array, but this one is thrown away.',
            'If the callback is only for its side effects, the new array is wasted work and the intent is unclear.', 'Use forEach for side effects, or store the mapped array.', '', 'unused-map')
      }
      // Exact equality with a decimal.
      {
        const m = t.includes('=') && /\d\.\d/.test(t) ? /[!=]==?\s*-?\d+\.\d*[1-9]\b|\b\d+\.\d*[1-9]\s*[!=]==?/.exec(t) : null
        // Only in conditions: in a test assert an exact expected value is usually deliberate.
        const condition = /^(?:\}\s*)?(?:(?:else\s+)?if|elif|while|return)\b|\?/.test(t) && !/\bassert/i.test(t)
        if (m && condition && !/\bversion\b/i.test(t))
          add(i, 'Logic', 'low', 'possible', 'Exact comparison with a decimal', 'Values like 0.1 cannot be stored exactly in binary floating point.',
            '0.1 + 0.2 == 0.3 is false, so a computed value may never match exactly.', lang === 'py' ? 'Use math.isclose(a, b), or compare whole units such as cents.' : 'Compare with a tolerance, such as Math.abs(a - b) < 1e-9, or use whole units such as cents.',
            '', 'float-equality')
      }
      // return or break inside finally hides exceptions.
      if (lang === 'py' ? /^finally\s*:/.test(t) : /^(?:\}\s*)?finally\s*\{/.test(t))
        finallyEnds.push(py ? py.end(i) : braceBody(lines, close, i))
      while (finallyEnds.length && finallyEnds[finallyEnds.length - 1] < i) finallyEnds.pop()
      if (finallyEnds.length && /^(?:return|break|continue)\b/.test(t) && !/^finally/.test(t))
        add(i, 'Logic', 'medium', 'likely', 'Exit inside finally', t.split(/\W/)[0] + ' inside finally replaces any exception raised in the try block.',
          'Errors vanish without a trace, and the function reports success.', 'Move the ' + t.split(/\W/)[0] + ' after the try statement.', '', 'finally-exit')
    })
    return notes
  }

  return {analyze, pythonBlocks, braceMap, findLoops, findFunctions, measure}
})()
