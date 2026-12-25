// Checks docs/semantic.js against the TypeScript compiler, which is used here
// only as an independent oracle (it is not shipped). Nothing is executed.
//
// Corpus: TypeScript sources (not .d.ts) under $PERCH_NPM, a node_modules
// folder that also holds typescript, plus any folders in $PERCH_TS_DIRS (colon
// separated; reported only as aggregate counts, never sampled into git).
// Oracle: one TypeScript program per package with strict, noImplicitReturns
// and allowUnreachableCode: false, and no module resolution (imports are any).
//
// 1. Clean code: every finding of ours vs TypeScript's diagnostic for the same
//    thing on the same line (7027 unreachable, 7030 missing return, 2367/2678
//    no-overlap comparison, 2801 Promise condition, 1345 void condition).
// 2. Injected bugs, kept only when TypeScript reports them: a return inserted
//    before a statement (unreachable), the final return removed from a function
//    that returns on every path (missing return), and syntax breaks.
// 3. Syntax: files where Babel reports an error and TypeScript's parser does not.
//
//   node ml/pipeline/eval_semantic.mjs
import {readFileSync, writeFileSync, readdirSync, statSync, existsSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join, relative} from 'node:path'
const ROOT = new URL('../../', import.meta.url).pathname
const require = createRequire(import.meta.url)
require('../../docs/vendor/babel-parser.js')
require('../../docs/semantic.js')
const S = globalThis.PerchSemantic
const NPM = process.env.PERCH_NPM
if (!NPM) { console.error('Set PERCH_NPM to a node_modules folder that contains typescript and TypeScript sources.'); process.exit(2) }
const ts = require(join(NPM, 'typescript'))

function walk(dir, out = []) {
  let names = []
  try { names = readdirSync(dir) } catch { return out }
  for (const n of names) {
    const p = join(dir, n)
    let st; try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) { if (n !== '.git' && !(n === 'node_modules' && dir !== NPM)) walk(p, out) }
    else if (/\.(ts|tsx)$/.test(n) && !/\.d\.ts$/.test(n) && st.size < 400000) out.push(p)
  }
  return out
}
const packages = new Map()
for (const f of walk(NPM)) {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(f.slice(NPM.length - 'node_modules'.length))
  const pkg = m ? m[1] : 'other'
  if (pkg === 'typescript') continue
  if (!packages.has(pkg)) packages.set(pkg, [])
  packages.get(pkg).push(f)
}
const own = (process.env.PERCH_TS_DIRS || '').split(':').filter(Boolean)
for (const [i, d] of own.entries()) packages.set('private project ' + (i + 1), walk(d))

const CODES = {7027: 'unreachable-code', 7030: 'missing-return', 2367: 'constant-comparison', 2678: 'constant-comparison', 2801: 'promise-misuse', 1345: 'void-result', 2454: 'uninitialized', 18047: 'null-dereference', 2531: 'null-dereference'}
const options = {noEmit: true, strict: true, noImplicitReturns: true, allowUnreachableCode: false, noResolve: true, skipLibCheck: true, types: [],
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve, allowJs: false, noLib: false}

function ourFindings(text, ext) {
  const out = []
  S.analyzeJs(text, ext, (i, kind, sev, cert, title, reason, why, action, sugg, rule) => out.push({line: i + 1, rule, title}))
  return out
}
// TypeScript reports 7030 at the function; we compare by the function's first line.
function fnStart(sf, pos) {
  let best = null
  ;(function visit(n) {
    if (pos < n.getFullStart() || pos > n.end) return
    if (ts.isFunctionLike(n) && n.body) best = n
    ts.forEachChild(n, visit)
  })(sf)
  return best ? sf.getLineAndCharacterOfPosition(best.getStart(sf)).line + 1 : null
}
function oracle(files) {
  const program = ts.createProgram(files, options)
  const out = new Map()
  for (const f of files) {
    const sf = program.getSourceFile(f)
    if (!sf) continue
    const syntax = program.getSyntacticDiagnostics(sf)
    const diags = syntax.length ? [] : program.getSemanticDiagnostics(sf)
    const found = []
    for (const d of diags) {
      const rule = CODES[d.code]
      if (!rule || d.start === undefined) continue
      let line = sf.getLineAndCharacterOfPosition(d.start).line + 1
      if (d.code === 7030) line = fnStart(sf, d.start) || line
      found.push({line, rule, code: d.code})
    }
    out.set(f, {syntax: syntax.length, found})
  }
  return out
}
// Our missing-return line is the function's last line; map it to the first line for comparison.
function ourComparable(text, ext) {
  const r = S.parse(text, ext)
  const starts = []
  if (r && r.ast) (function visit(n) {
    if (!n || typeof n.type !== 'string') return
    if (/Function|Method/.test(n.type) && n.body && n.loc) starts.push([n.loc.start.line, n.body.loc.end.line])
    for (const k in n) { if (k === 'loc') continue; const v = n[k]; if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v.type === 'string') visit(v) }
  })(r.ast)
  return ourFindings(text, ext).map(f => {
    if (f.rule !== 'missing-return') return f
    const s = starts.filter(([a, b]) => b === f.line).sort((x, y) => y[0] - x[0])[0]
    return {...f, line: s ? s[0] : f.line}
  })
}

const results = {clean: {}, injected: {}, syntax: {files: 0, ts_errors: 0, babel_errors: 0, babel_only: 0, ts_only: 0}, files: 0, lines: 0, packages: 0}
const tally = (rule) => results.clean[rule] || (results.clean[rule] = {agree: 0, ours_only: 0, ts_only: 0})
const samples = {ours_only: [], ts_only: []}
const t0 = Date.now()
let ourMs = 0
for (const [pkg, files] of packages) {
  if (!files.length) continue
  results.packages++
  const truth = oracle(files)
  const priv = pkg.startsWith('private')
  for (const f of files) {
    const text = readFileSync(f, 'utf8'), ext = f.endsWith('.tsx') ? 'tsx' : 'ts'
    const t = truth.get(f)
    if (!t) continue
    results.files++; results.lines += text.split('\n').length
    // Syntax agreement on the unchanged file.
    const a = performance.now()
    const be = S.syntaxError(text, ext)
    results.syntax.files++
    if (t.syntax) results.syntax.ts_errors++
    if (be) results.syntax.babel_errors++
    if (be && !t.syntax) { results.syntax.babel_only++; if (!priv) samples.ours_only.push({pkg, file: relative(NPM, f), line: be.line, rule: 'syntax', note: be.message}) }
    if (!be && t.syntax) results.syntax.ts_only++
    if (t.syntax || be) continue
    const ours = ourComparable(text, ext)
    ourMs += performance.now() - a
    for (const rule of new Set([...Object.values(CODES)])) {
      const mine = new Set(ours.filter(x => x.rule === rule).map(x => x.line)), theirs = new Set(t.found.filter(x => x.rule === rule).map(x => x.line))
      const c = tally(rule)
      for (const l of mine) { if (theirs.has(l)) c.agree++; else { c.ours_only++; if (!priv) samples.ours_only.push({pkg, file: relative(NPM, f), line: l, rule}) } }
      for (const l of theirs) if (!mine.has(l)) { c.ts_only++; if (!priv) samples.ts_only.push({pkg, file: relative(NPM, f), line: l, rule}) }
    }
    // Rules with no TypeScript counterpart: count them for reading.
    for (const x of ours) if (!Object.values(CODES).includes(x.rule)) {
      const c = tally(x.rule); c.ours_only++
      if (!priv) samples.ours_only.push({pkg, file: relative(NPM, f), line: x.line, rule: x.rule})
    }
  }
}

// ---- injected bugs, each confirmed by TypeScript before it counts
function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 } }
const rand = rng(37)
// Injections may use private projects too; only counts are kept from them.
const third = [...packages].flatMap(([, f]) => f)
function tsDiagnose(name, text) {
  const host = ts.createCompilerHost(options)
  const get = host.getSourceFile
  host.getSourceFile = (fn, lang, ...rest) => fn === name ? ts.createSourceFile(fn, text, lang, true) : get.call(host, fn, lang, ...rest)
  host.fileExists = fn => fn === name || ts.sys.fileExists(fn)
  host.readFile = fn => fn === name ? text : ts.sys.readFile(fn)
  const p = ts.createProgram([name], options, host)
  const sf = p.getSourceFile(name)
  return {syntax: p.getSyntacticDiagnostics(sf), semantic: p.getSyntacticDiagnostics(sf).length ? [] : p.getSemanticDiagnostics(sf), sf}
}
function mutate(kind, text) {
  const r = S.parse(text, 'ts')
  if (!r || !r.ast) return null
  const spots = []
  ;(function visit(n, fn) {
    if (!n || typeof n.type !== 'string') return
    if (kind === 'unreachable' && fn && n.type === 'BlockStatement' && n.body.length >= 2) {
      const i = Math.floor(rand() * (n.body.length - 1))
      const s = n.body[i + 1]
      if (s.type === 'ExpressionStatement' || s.type === 'VariableDeclaration' && s.kind !== 'var') spots.push({at: s.start, insert: 'return;\n', line: s.loc.start.line + 1, expect: 'unreachable-code'})
    }
    if (kind === 'missing-return' && /^(FunctionDeclaration|ClassMethod|FunctionExpression|ArrowFunctionExpression)$/.test(n.type) && n.body && n.body.type === 'BlockStatement' && !n.returnType) {
      const last = n.body.body[n.body.body.length - 1]
      const own = []
      ;(function rs(m) { if (!m || typeof m.type !== 'string') return; if (m !== n && /Function|ClassMethod|ClassBody/.test(m.type)) return; if (m.type === 'ReturnStatement') own.push(m); for (const k in m) { if (k === 'loc') continue; const v = m[k]; if (Array.isArray(v)) v.forEach(rs); else if (v && typeof v.type === 'string') rs(v) } })(n.body)
      if (last && last.type === 'ReturnStatement' && last.argument && own.length >= 2 && own.every(x => x.argument)) spots.push({from: last.start, to: last.end, line: n.loc.start.line, expect: 'missing-return'})
    }
    for (const k in n) { if (k === 'loc') continue; const v = n[k]; const next = /Function|ClassMethod/.test(n.type) ? n : fn; if (Array.isArray(v)) v.forEach(c => visit(c, next)); else if (v && typeof v.type === 'string') visit(v, next) }
  })(r.ast, null)
  if (kind === 'drop-await' || kind === 'drop-init') {
    // const x = await f() whose x is then tested or read: drop the await.
    // let x = <expr> whose x is read as an object or passed to a call later: drop the initializer.
    const tree = S.analyzeTree(r.ast)
    for (const d of tree.decls) {
      const dec = d.declarator
      if (!dec || dec.id !== d.node || !dec.init || d.writes || d.captured) continue
      const decl = tree.parents.get(dec)
      // drop-init needs a declared type: without one TypeScript infers an evolving any and reports 7034, not 2454
      if (!decl || decl.declarations.length !== 1 || (kind === 'drop-await' ? !!dec.id.typeAnnotation : !dec.id.typeAnnotation)) continue
      const up = tree.parents.get(decl)
      if (!up || !/^(BlockStatement|Program)$/.test(up.type)) continue
      const uses = d.refs.filter(x => !x.write).map(x => ({x, p: tree.parents.get(x.node)}))
      if (kind === 'drop-await' && d.kind === 'const' && dec.init.type === 'AwaitExpression') {
        const u = uses.find(({x, p}) => p && ((p.type === 'MemberExpression' && p.object === x.node && !p.computed && !/^(then|catch|finally)$/.test(p.property.name || '')) || (p.type === 'IfStatement' && p.test === x.node) || (p.type === 'UnaryExpression' && p.operator === '!')))
        if (u) spots.push({from: dec.init.start, to: dec.init.argument.start, line: u.x.node.loc.start.line, expect: 'promise-misuse', codes: [2801, 2339]})
      }
      if (kind === 'drop-init' && d.kind === 'let' && uses.length) {
        const first = uses.slice().sort((a, b) => a.x.node.start - b.x.node.start)[0]
        const p = first.p
        if (p && ((p.type === 'MemberExpression' && p.object === first.x.node) || (p.type === 'CallExpression' && p.arguments.includes(first.x.node))))
          spots.push({from: dec.id.end, to: dec.init.end, line: first.x.node.loc.start.line, expect: 'uninitialized', codes: [2454]})
      }
    }
  }
  if (!spots.length) return null
  const s = spots[Math.floor(rand() * spots.length)]
  const out = s.insert ? text.slice(0, s.at) + s.insert + text.slice(s.at) : text.slice(0, s.from) + text.slice(s.to)
  return {text: out, line: s.line, expect: s.expect, codes: s.codes}
}
function syntaxBreak(text) {
  const lines = text.split('\n')
  for (let tries = 0; tries < 20; tries++) {
    const i = Math.floor(rand() * lines.length), l = lines[i]
    const kinds = [[/\)/, ''], [/\}/, ''], [/:/, ' '], [/=>/, '='], [/,(?=\s*\w)/, ' ']]
    const [re, by] = kinds[Math.floor(rand() * kinds.length)]
    if (!re.test(l) || /^\s*(\/\/|\*)/.test(l)) continue
    lines[i] = l.replace(re, by)
    return {text: lines.join('\n'), line: i + 1}
  }
  return null
}
const misses = []
for (const kind of ['unreachable', 'missing-return', 'syntax', 'drop-await']) {
  const r = results.injected[kind] = {confirmed_by_typescript: 0, found: 0, same_line: 0, rejected: 0}
  let attempts = 0
  while (r.confirmed_by_typescript < 200 && attempts++ < 3000) {
    const f = third[Math.floor(rand() * third.length)], text = readFileSync(f, 'utf8')
    if (f.endsWith('.tsx')) continue
    if (!f.includes('/node_modules/') && rand() < 0.75) continue  // keep injections mostly third-party
    const m = kind === 'syntax' ? syntaxBreak(text) : mutate(kind, text)
    if (!m) continue
    const name = f.replace(/\.ts$/, '.__perch__.ts')
    const d = tsDiagnose(name, m.text)
    if (kind === 'syntax') {
      if (!d.syntax.length) { r.rejected++; continue }
      r.confirmed_by_typescript++
      const e = S.syntaxError(m.text, 'ts')
      if (e) { r.found++; if (Math.abs(e.line - m.line) <= 1) r.same_line++ }
      continue
    }
    if (d.syntax.length) { r.rejected++; continue }
    const codes = m.codes || [kind === 'unreachable' ? 7027 : 7030]
    const hit = d.semantic.filter(x => codes.includes(x.code)).map(x => x.code === 7030 ? fnStart(d.sf, x.start) : d.sf.getLineAndCharacterOfPosition(x.start).line + 1)
    if (!hit.includes(m.line)) { r.rejected++; continue }
    r.confirmed_by_typescript++
    const ours = ourComparable(m.text, 'ts').filter(x => x.rule === m.expect).map(x => x.line)
    if (ours.length) r.found++
    if (ours.includes(m.line)) r.same_line++
    else if (f.startsWith(NPM)) misses.push({kind, file: relative(NPM, f), line: m.line, text: m.text.split('\n').slice(Math.max(0, m.line - 25), m.line + 3).join('\n')})
  }
  r.recall_same_line = +(r.same_line / Math.max(1, r.confirmed_by_typescript)).toFixed(3)
}

// ---- injected by construction (no independent oracle exists for these two)
// Dead store: after a real `let x = <expr>;`, insert `x = <expr>;` so the first value is overwritten unread.
// Void result: in a real local function whose result is used as a value, drop the values from its returns.
function construct(kind, text) {
  const r = S.parse(text, 'ts')
  if (!r || !r.ast) return null
  const spots = []
  if (kind === 'past-end' || kind === 'precedence') {
    // past-end: x[x.length - 1] -> x[x.length], or for (let i = x.length - 1; ...; i--) -> x.length.
    // precedence: mid = (a + b) / 2 -> a + b / 2, for names that say they hold a middle or average.
    const src = n => text.slice(n.start, n.end)
    const minusOneOfLength = (e, obj) => e && e.type === 'BinaryExpression' && e.operator === '-' && e.right.type === 'NumericLiteral' && e.right.value === 1 &&
      e.left.type === 'MemberExpression' && !e.left.computed && e.left.property.name === 'length' && /^(Identifier|ThisExpression|MemberExpression)$/.test(e.left.object.type) && (!obj || src(e.left.object) === src(obj))
    ;(function visit(n) {
      if (!n || typeof n.type !== 'string') return
      if (kind === 'past-end') {
        if (n.type === 'MemberExpression' && n.computed && minusOneOfLength(n.property, n.object)) spots.push({from: n.property.left.end, to: n.property.end, line: n.loc.start.line, expect: 'index-past-end'})
        if (n.type === 'ForStatement' && n.init && n.init.type === 'VariableDeclaration' && n.init.declarations.length === 1 && minusOneOfLength(n.init.declarations[0].init) &&
            n.update && n.update.type === 'UpdateExpression' && n.update.operator === '--' && n.test && n.test.type === 'BinaryExpression' && n.test.operator === '>=' && n.test.right.type === 'NumericLiteral' && n.test.right.value === 0) {
          const name = n.init.declarations[0].id.name, arr = src(n.init.declarations[0].init.left.object)
          if (text.slice(n.body.start, n.body.end).includes(arr + '[' + name + ']')) spots.push({from: n.init.declarations[0].init.left.end, to: n.init.declarations[0].init.end, line: n.loc.start.line, expect: 'index-past-end'})
        }
      }
      if (kind === 'precedence') {
        const e = n.type === 'VariableDeclarator' && n.id.type === 'Identifier' ? n.init : n.type === 'AssignmentExpression' && n.left.type === 'Identifier' ? n.right : null
        const name = n.type === 'VariableDeclarator' ? n.id && n.id.name : n.left && n.left.name
        if (e && /mid|middle|avg|average|center|centre|half/i.test(name || '') && e.type === 'BinaryExpression' && e.operator === '/' && e.right.type === 'NumericLiteral' && e.right.value === 2 &&
            e.left.type === 'BinaryExpression' && e.left.operator === '+' && e.left.extra && e.left.extra.parenthesized && /^(Identifier|MemberExpression)$/.test(e.left.right.type)) {
          const open = text.lastIndexOf('(', e.left.start), close = text.indexOf(')', e.left.end)
          spots.push({edits: [[close, close + 1, ''], [open, open + 1, '']], line: n.loc.start.line, expect: 'operator-precedence'})
        }
      }
      for (const k in n) { if (k === 'loc') continue; const v = n[k]; if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v.type === 'string') visit(v) }
    })(r.ast)
    if (!spots.length) return null
    const s = spots[Math.floor(rand() * spots.length)]
    let out = text
    for (const [a, b, by] of s.edits || [[s.from, s.to, '']]) out = out.slice(0, a) + by + out.slice(b)
    return {text: out, line: s.line, expect: s.expect}
  }
  if (kind === 'null-init' || kind === 'no-init') {
    // let x = <expr>; immediately followed by a statement that reads x.<prop>: start x at null instead.
    ;(function visit(n) {
      if (!n || typeof n.type !== 'string') return
      if (n.type === 'BlockStatement') for (let i = 0; i + 1 < n.body.length; i++) {
        const s = n.body[i], next = n.body[i + 1]
        if (s.type !== 'VariableDeclaration' || s.kind !== 'let' || s.declarations.length !== 1) continue
        const dec = s.declarations[0]
        if (dec.id.type !== 'Identifier' || !dec.init || dec.id.typeAnnotation) continue
        const name = dec.id.name
        let hit = null
        ;(function f(m) { if (hit || !m || typeof m.type !== 'string' || /Function/.test(m.type)) return; if (m.type === 'MemberExpression' && !m.optional && m.object.type === 'Identifier' && m.object.name === name) hit = m; for (const k in m) { if (k === 'loc') continue; const v = m[k]; if (Array.isArray(v)) v.forEach(f); else if (v && typeof v.type === 'string') f(v) } })(next.type === 'ExpressionStatement' || next.type === 'VariableDeclaration' || next.type === 'ReturnStatement' ? next : null)
        if (hit) spots.push(kind === 'null-init' ? {from: dec.init.start, to: dec.init.end, insert: 'null', line: hit.loc.start.line, expect: 'null-dereference'} : {from: dec.id.end, to: dec.init.end, insert: '', line: hit.loc.start.line, expect: 'uninitialized'})
      }
      for (const k in n) { if (k === 'loc') continue; const v = n[k]; if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v.type === 'string') visit(v) }
    })(r.ast)
    if (!spots.length) return null
    const s = spots[Math.floor(rand() * spots.length)]
    return {text: text.slice(0, s.from) + s.insert + text.slice(s.to), line: s.line, expect: s.expect}
  }
  const tree = kind === 'void-result' ? S.analyzeTree(r.ast) : null
  ;(function visit(n, inFn) {
    if (!n || typeof n.type !== 'string') return
    if (kind === 'dead-store' && inFn && n.type === 'VariableDeclaration' && n.kind === 'let' && n.declarations.length === 1 && n.declarations[0].id.type === 'Identifier' &&
        n.declarations[0].init && /^(CallExpression|BinaryExpression|MemberExpression|AwaitExpression|NewExpression)$/.test(n.declarations[0].init.type)) {
      const d = n.declarations[0]
      spots.push({at: n.end, insert: '\n' + d.id.name + ' = ' + text.slice(d.init.start, d.init.end) + ';', line: n.loc.start.line, expect: 'dead-store'})
    }
    for (const k in n) { if (k === 'loc') continue; const v = n[k]; const f = inFn || /Function|ClassMethod/.test(n.type); if (Array.isArray(v)) v.forEach(c => visit(c, f)); else if (v && typeof v.type === 'string') visit(v, f) }
  })(r.ast, false)
  if (kind === 'void-result') {
    // local function declarations with value returns and at least one call used as `const y = f(...)`
    for (const d of tree.decls) {
      if (d.kind !== 'function' || d.node.type !== 'FunctionDeclaration' || d.node.async || d.node.generator || d.writes || d.node.returnType) continue
      const rets = []
      ;(function rs(m) { if (!m || typeof m.type !== 'string') return; if (m !== d.node && /Function|ClassMethod|ClassBody/.test(m.type)) return; if (m.type === 'ReturnStatement' && m.argument) rets.push(m); for (const k in m) { if (k === 'loc') continue; const v = m[k]; if (Array.isArray(v)) v.forEach(rs); else if (v && typeof v.type === 'string') rs(v) } })(d.node.body)
      if (!rets.length) continue
      const use = d.refs.find(x => { const c = tree.parents.get(x.node); const p = c && tree.parents.get(c); return c && c.type === 'CallExpression' && c.callee === x.node && p && p.type === 'VariableDeclarator' && p.init === c })
      if (!use) continue
      spots.push({rets, line: use.node.loc.start.line, expect: 'void-result'})
    }
  }
  if (!spots.length) return null
  const s = spots[Math.floor(rand() * spots.length)]
  if (s.insert) return {text: text.slice(0, s.at) + s.insert + text.slice(s.at), line: s.line, expect: s.expect}
  let out = text
  for (const ret of [...s.rets].sort((a, b) => b.start - a.start)) out = out.slice(0, ret.start) + 'return;' + out.slice(ret.end)
  return {text: out, line: s.line, expect: s.expect}
}
for (const kind of ['dead-store', 'void-result', 'null-init', 'no-init', 'past-end', 'precedence']) {
  const r = results.injected[kind] = {by_construction: 0, found: 0, same_line: 0}
  let attempts = 0
  while (r.by_construction < 200 && attempts++ < 4000) {
    const f = third[Math.floor(rand() * third.length)]
    if (f.endsWith('.tsx') || (!f.includes('/node_modules/') && rand() < 0.75)) continue
    const m = construct(kind, readFileSync(f, 'utf8'))
    if (!m || S.syntaxError(m.text, 'ts')) continue
    r.by_construction++
    const ours = ourFindings(m.text, 'ts').filter(x => x.rule === m.expect).map(x => x.line)
    if (ours.length) r.found++
    if (ours.includes(m.line)) r.same_line++
    else if (f.startsWith(NPM)) misses.push({kind, file: relative(NPM, f), line: m.line, text: m.text.split('\n').slice(Math.max(0, m.line - 12), m.line + 6).join('\n')})
  }
  r.recall_same_line = +(r.same_line / Math.max(1, r.by_construction)).toFixed(3)
}

results.seconds = Math.round((Date.now() - t0) / 1000)
results.our_ms_per_1000_lines = +(ourMs / (results.lines / 1000)).toFixed(2)
writeFileSync(join(ROOT, 'ml/results/semantic.json'), JSON.stringify(results, null, 1))
// Samples quote third-party code locations; they stay out of git (see .gitignore).
writeFileSync(join(ROOT, 'ml/results/semantic_sample.json'), JSON.stringify({ours_only: samples.ours_only.slice(0, 400), ts_only: samples.ts_only.slice(0, 400), misses}, null, 1))
console.log(JSON.stringify(results, null, 1))
