// Argument-order model: shared, dependency-free inference for the web worker,
// Node checks and JavaScriptCore on macOS. Input is data only, never evaluated.
// The feature code mirrors ml/pipeline/names.py exactly; tests compare both.
globalThis.PerchPairs = (() => {
  const aliases = new Map()
  for (const family of [
    'src source origin', 'dst dest destination target', 'qty quantity', 'num number',
    'idx index', 'len length', 'msg message', 'err error', 'min minimum', 'max maximum',
    'prev previous', 'lat latitude', 'lng lon longitude', 'dir directory', 'addr address',
    'buf buffer', 'params parameters', 'fn function func', 'req request', 'res response',
    'pwd password', 'val value', 'obj object', 'cnt count', 'pos position', 'col column',
    'str string', 'ctx context', 'cfg config configuration', 'img image', 'btn button',
    'w width', 'h height', 'expected exp', 'actual act'
  ]) {
    const words = family.split(' ')
    const canonical = words.reduce((a, b) => b.length > a.length ? b : a)  // the full word, so short names still form trigrams
    for (const w of words) aliases.set(w, canonical)
  }
  const stop = new Set(['get','set','is','the','a','an','this','self','m','p','my','new','to'])
  const literal = new Set(['true','false','null','None','True','False','undefined'])
  const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/
  const GETTER = /^((?:[A-Za-z_$][A-Za-z0-9_$]*\.)*[A-Za-z_$][A-Za-z0-9_$]*)\(\s*\)$/

  function argName(expr) {
    let e = expr.trim()
    for (const prefix of ['this.', 'self.']) if (e.startsWith(prefix)) e = e.slice(prefix.length)
    const m = GETTER.exec(e)
    if (m) e = m[1]
    return IDENT.test(e) && !literal.has(e) ? e : ''
  }
  function tokens(name) {
    const spaced = name.split('.').slice(-2).join(' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    return spaced.toLowerCase().split(/[^a-z0-9]+/).filter(t => t && !stop.has(t)).map(t => aliases.get(t) || t)
  }
  function dice(x, y) {
    if (!x.size || !y.size) return 0
    let common = 0
    for (const v of x) if (y.has(v)) common++
    return 2 * common / (x.size + y.size)
  }
  const tokSim = (a, b) => dice(new Set(tokens(a)), new Set(tokens(b)))
  function grams(name) {
    const s = '^' + tokens(name).join('') + '$', out = new Set()
    if (s.length > 3) for (let i = 0; i + 3 <= s.length; i++) out.add(s.slice(i, i + 3))
    return out
  }
  const chrSim = (a, b) => dice(grams(a), grams(b))
  function prefixSim(a, b) {
    const x = tokens(a).join(''), y = tokens(b).join('')
    if (x.length < 2 || y.length < 2) return 0
    return x.startsWith(y) || y.startsWith(x) ? 1 : 0
  }
  function features(p, q, xExpr, yExpr, arity = 2) {
    const x = argName(xExpr), y = argName(yExpr)
    const px = tokSim(p, x), qy = tokSim(q, y), py = tokSim(p, y), qx = tokSim(q, x)
    const cpx = chrSim(p, x), cqy = chrSim(q, y), cpy = chrSim(p, y), cqx = chrSim(q, x)
    const pre = (prefixSim(p, y) + prefixSim(q, x)) - (prefixSim(p, x) + prefixSim(q, y))
    return [1, px, qy, py, qx, cpx, cqy, cpy, cqx, (py + qx) - (px + qy), (cpy + cqx) - (cpx + cqy),
      Math.min(py, qx), Math.max(px, qy), tokSim(p, q), x && y ? tokSim(x, y) : 0,
      xExpr.trim() === yExpr.trim() ? 1 : 0, x && y ? 1 : 0, x && y ? 0 : 1, pre, arity > 2 ? 1 : 0]
  }
  const sigmoid = z => 1 / (1 + Math.exp(-z))
  // Raw model score in [0, 1]. Supports the three kinds train_models.py can export.
  function score(f, model) {
    if (model.kind === 'logistic') return sigmoid(f.reduce((s, v, i) => s + v * model.weights[i], 0))
    if (model.kind === 'mlp') {
      let z = model.b2
      for (let h = 0; h < model.b1.length; h++) {
        let a = model.b1[h]
        for (let i = 1; i < f.length; i++) a += f[i] * model.W1[i - 1][h]
        if (a > 0) z += a * model.W2[h]
      }
      return sigmoid(z)
    }
    if (model.kind === 'trees') {
      let z = model.base
      for (const tree of model.trees) {
        let n = tree[0]
        while (!n[4]) n = tree[f[n[0] + 1] <= n[1] ? n[2] : n[3]]
        z += n[5]
      }
      return sigmoid(z)
    }
    throw Error('Unknown model kind')
  }
  function confidence(s, model) {
    const c = Math.min(Math.max(s, 1e-6), 1 - 1e-6)
    return sigmoid(model.platt[0] * Math.log(c / (1 - c)) + model.platt[1])
  }
  // Empirical false alarms: of N argument pairs from correct calls in projects the model never
  // trained on, how many scored at least this high? Returns {count, of}.
  function falseAlarms(s, model) {
    const table = model.false_alarms || []
    if (!table.length) return null
    // Each row is [the k-th highest score among those pairs, k, N]. The count of
    // pairs at or above s is the largest k whose score is >= s.
    const of = table[0][2]
    let count = 0
    for (const [score, k] of table) if (score >= s) count = k
    if (count === table[table.length - 1][1] && s <= table[table.length - 1][0]) count = Math.max(count, Math.round(of * 0.001))
    return {count, of}
  }

  // ---- definitions and calls, per language. Lines arrive with strings and
  // comments masked (same columns), raw lines are used to read argument text.
  const ident = '[A-Za-z_$][A-Za-z0-9_$]*'
  const keywords = new Set('if for while switch catch return new else try do throw function typeof await yield super print elif with and or not in is lambda'.split(' '))
  const jsDef = [
    new RegExp('(?:^|[\\s;{}(])(?:async\\s+)?function\\s*\\*?\\s+(' + ident + ')\\s*(?:<[^>]*>)?\\(([^()]*)\\)'),
    new RegExp('(?:^|\\s)(?:export\\s+)?(?:const|let|var)\\s+(' + ident + ')\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:function\\s*)?\\(([^()]*)\\)\\s*(?::[^=]+)?(?:=>|\\{)'),
    new RegExp('^\\s*(?:(?:public|private|protected|static|async|override|readonly)\\s+)*(' + ident + ')\\s*(?:<[^>]*>)?\\(([^()]*)\\)\\s*(?::\\s*[^{=]+)?\\{\\s*$')
  ]
  const pyDef = new RegExp('^\\s*(?:async\\s+)?def\\s+(' + ident + ')\\s*\\(([^()]*(?:\\([^()]*\\)[^()]*)*)\\)')
  const javaDef = new RegExp('^\\s*(?:(?:public|private|protected|static|final|synchronized|abstract|native|default)\\s+)*' +
    '(?:<[^>]*>\\s*)?(?:([A-Za-z_$][\\w$.]*(?:\\s*<[^;{}()]*?>)?(?:\\s*\\[\\s*\\])*)\\s+)?(' + ident + ')\\s*\\(([^()]*)\\)\\s*(?:throws\\s+[\\w$.,\\s]+)?\\{?\\s*$')
  function splitTop(text, angles) {
    const parts = []
    let depth = 0, start = 0
    for (let k = 0; k < text.length; k++) {
      const ch = text[k]
      if ('([{'.includes(ch) || (angles && ch === '<')) depth++
      else if (')]}'.includes(ch) || (angles && ch === '>')) depth--
      else if (ch === ',' && depth === 0) { parts.push(text.slice(start, k)); start = k + 1 }
    }
    parts.push(text.slice(start))
    return parts.map(s => s.trim()).filter(Boolean)
  }
  function paramList(text, lang) {
    const out = []
    for (const raw of splitTop(text, lang !== 'py')) {
      let p = raw.replace(/@\w+(\([^)]*\))?\s*/g, '')
      if (lang === 'py') {
        if (p.startsWith('*') || p === '/') break
        p = p.split(/[:=]/)[0].trim()
        if (!out.length && (p === 'self' || p === 'cls')) continue
      } else if (lang === 'java') {
        if (p.includes('...')) return []
        const ids = p.match(/[A-Za-z_$][\w$]*/g) || []
        if (ids.length < 2) return []
        p = ids[ids.length - 1]
      } else {
        if (p.startsWith('...') || /^[{[]/.test(p)) return []
        p = p.replace(/^(?:public|private|protected|readonly)\s+/, '').split(/[?:=]/)[0].trim()
      }
      if (!new RegExp('^' + ident + '$').test(p)) return []
      out.push(p)
    }
    return out
  }
  function definitions(lines, lang) {
    const found = new Map()
    lines.forEach((line, i) => {
      if (!line.includes('(')) return
      let name, plist
      if (lang === 'py') { const m = pyDef.exec(line); if (m) [, name, plist] = m }
      else if (lang === 'java') {
        const m = javaDef.exec(line)
        if (m && !keywords.has(m[2]) && !(m[1] && keywords.has(m[1])) && m[1] !== 'new' && m[1] !== 'return') [, , name, plist] = m
      } else for (const re of jsDef) {
        const m = re.exec(line)
        if (m && !keywords.has(m[1])) { [, name, plist] = m; break }
      }
      if (!name) return
      const params = paramList(plist, lang)
      if (params.length < 2) return
      const key = lang === 'java' ? name + '/' + params.length : name
      found.set(key, found.has(key) ? null : {params, index: i})
    })
    return found
  }
  const callRe = new RegExp('(?:^|[^.\\w$])(?:(?:this|self)\\.)?(' + ident + ')\\s*\\(', 'g')
  function closeParen(line, open) {
    let depth = 0
    for (let k = open; k < line.length; k++) {
      if (line[k] === '(') depth++
      else if (line[k] === ')' && --depth === 0) return k
    }
    return -1
  }
  // Score one call against a parameter list; a finding-shaped object or null.
  // where: how to name the definition in the reason, e.g. "on line 3" or "in a/b.py, line 3".
  function judge(name, params, args, where, model) {
    if (args.length < 2 || args.length > params.length) return null
    if (args.some(a => a.startsWith('*') || a.startsWith('...') || /^\w+\s*=[^=]/.test(a))) return null
    let best = null, pairs = 0
    for (let a = 0; a < args.length && pairs < 6; a++) for (let b = a + 1; b < args.length && pairs < 6; b++, pairs++) {
      if (args[a].trim() === args[b].trim()) continue
      const s = score(features(params[a], params[b], args[a], args[b], params.length), model)
      if (s >= model.threshold && (!best || s > best.s)) best = {s, a, b}
    }
    if (!best) return null
    const {a, b} = best, p = params[a], q = params[b], x = args[a].trim(), y = args[b].trim()
    const swapped = args.map(s => s.trim()); swapped[a] = y; swapped[b] = x
    const alarms = falseAlarms(best.s, model)
    return {title: 'Arguments may be reversed', kind: 'Bug risk', ml: true,
      certainty: 'possible', score: Math.round(best.s * 10000) / 10000, falseAlarms: alarms,
      confidence: alarms ? 1 - alarms.count / alarms.of : best.s,
      reason: name + ' expects (' + params.join(', ') + ') ' + where + '. This call passes ' + x + ' as ' + p +
        ' and ' + y + ' as ' + q + ', but the names match the other way round.',
      why: 'Swapped arguments usually run without an error, so the wrong value travels silently into ' + p + ' and ' + q + '.',
      action: 'Check that ' + x + ' belongs in the ' + p + ' position. A test with two clearly different values will show it.',
      suggestion: name + '(' + swapped.join(', ') + ')'}
  }
  function inspect(lines, model, lang = 'js', raw = lines) {
    const defs = definitions(lines, lang), results = []
    if (!defs.size) return results
    lines.forEach((line, i) => {
      if (results.length >= 20 || !line.includes('(')) return
      for (const m of line.matchAll(callRe)) {
        const name = m[1], open = m.index + m[0].length - 1
        if (keywords.has(name)) continue
        const close = closeParen(line, open)
        if (close < 0) continue
        const args = splitTop(raw[i].slice(open + 1, close), false)
        const sig = defs.get(lang === 'java' ? name + '/' + args.length : name)
        if (!sig || sig.index === i) continue
        if (lines.slice(Math.max(0, i - 8), i + 1).some(x => /\bdef\s+__r[a-z]+__\s*\(/.test(x))) continue  // reflected operator: swapped on purpose
        const note = judge(name, sig.params, args, 'on line ' + (sig.index + 1), model)
        if (!note) continue
        results.push({line: i + 1, ...note})
        break
      }
    })
    return results
  }
  return {argName, tokens, features, score, confidence, falseAlarms, inspect, judge, paramList, splitTop}
})()
