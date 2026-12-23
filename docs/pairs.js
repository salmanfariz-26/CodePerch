// Shared, dependency-free inference. Input is data only, never evaluated.
globalThis.PerchPairs = (() => {
  const aliases = new Map()
  for (const family of [
    'src source origin', 'dst dest destination target', 'qty quantity',
    'num number', 'idx index', 'len length', 'msg message', 'err error',
    'min minimum', 'max maximum', 'prev previous', 'lat latitude', 'lng lon longitude',
    'dir directory', 'addr address', 'buf buffer', 'params parameters', 'fn function',
    'req request', 'res response', 'pwd password', 'val value', 'obj object'
  ]) {
    for (const word of family.split(' ')) aliases.set(word, family.split(' ')[0])
  }
  function tokens(name) {
    return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
      .split(/[^a-z0-9]+/).filter(Boolean).map(t => aliases.get(t) || t)
  }
  function similarity(a, b) {
    const x = new Set(tokens(a)), y = new Set(tokens(b))
    let common = 0
    for (const word of x) if (y.has(word)) common++
    return 2 * common / Math.max(1, x.size + y.size)
  }
  function features([a,b,x,y]) {
    const ax = similarity(a,x), by = similarity(b,y)
    const ay = similarity(a,y), bx = similarity(b,x)
    return [1, ax, by, ay, bx, Math.min(ay,bx), Math.max(ax,by),
      similarity(a,b), similarity(x,y), Number(x === y)]
  }
  function probability(row, weights) {
    const z = features(row).reduce((s,v,i) => s + v * weights[i], 0)
    return 1 / (1 + Math.exp(-z))
  }
  // Handle simple two-parameter definitions and positional calls only.
  // Unique file-local definitions avoid guessing at overloads or imports.
  const ident = '[A-Za-z_$][A-Za-z0-9_$]*'
  const arg = ident + '(?:\\.' + ident + '){0,4}'
  const head = '(?:^|\\s)(?:function\\s+|def\\s+|(?:const|let|var)\\s+)(' + ident +
    ')\\s*(?:=\\s*(?:async\\s+)?)?\\(\\s*'
  const param = '(' + ident + ')(?:\\s*:\\s*[^,()=]{1,60})?\\s*'
  const definition = new RegExp(head + param + ',\\s*' + param + '\\)')
  const call = new RegExp('(?:^|[^.\\w$])(' + ident + ')\\(\\s*(' + arg + ')\\s*,\\s*(' + arg + ')\\s*\\)', 'g')
  function inspect(lines, model) {
    const signatures = new Map(), results = []
    lines.forEach((line, i) => {
      if (!/\b(function|def|const|let|var)\b/.test(line)) return
      const match = definition.exec(line)
      if (!match) return
      const [,name,a,b] = match
      if (/\b(?:const|let|var)\b/.test(match[0]) && !line.includes('=>')) return
      signatures.set(name, signatures.has(name) ? null : {a,b,index:i})
    })
    if (!signatures.size) return results
    lines.forEach((line,i) => {
      if (results.length >= 20 || !line.includes('(')) return
      for (const [,name,x,y] of line.matchAll(call)) {
        const sig = signatures.get(name)
        if (!sig || sig.index === i || x === y || /\b(?:true|false|null|undefined|None|True|False)\b/.test(x+' '+y)) continue
        const {a,b,index} = sig
        if (probability([a,b,x,y], model.weights) < model.threshold) continue
        results.push({line:i+1, title:'Arguments may be reversed', kind:'Bug risk', ml:true,
          reason:name+' expects ('+a+', '+b+') on line '+(index+1)+'. The names in this call appear to match the opposite order.',
          action:'Check that '+x+' belongs in the '+a+' position. Try distinct test values before switching the arguments.',
          suggestion:name+'('+y+', '+x+')'})
        break
      }
    })
    return results
  }
  return {features, probability, inspect}
})()
