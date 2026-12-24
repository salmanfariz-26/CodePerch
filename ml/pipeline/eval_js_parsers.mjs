// Can one parser do the job of two? Plain JavaScript was parsed twice: by acorn for the syntax
// check and by @babel/parser for the semantic checks. This compares their syntax verdicts on real
// files (a node_modules folder given as PERCH_NPM; nothing is executed or kept) and on syntax errors
// injected into those files.
//
//   PERCH_NPM=<node_modules> node ml/pipeline/eval_js_parsers.mjs
import {readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join, dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
const require = createRequire(import.meta.url)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const acorn = require(join(ROOT, 'docs/vendor/acorn.js'))
require(join(ROOT, 'docs/vendor/babel-parser.js'))
require(join(ROOT, 'docs/semantic.js'))
const S = globalThis.PerchSemantic
const NPM = process.env.PERCH_NPM
if (!NPM) { console.error('Set PERCH_NPM to a node_modules folder.'); process.exit(2) }

function acornError(text, ext) {
  let first
  for (const sourceType of ext === 'cjs' ? ['script'] : ['module', 'script']) {
    try { acorn.parse(text, {ecmaVersion: 'latest', allowHashBang: true, allowAwaitOutsideFunction: true, locations: true, sourceType}); return null } catch (e) { first = first || e }
  }
  return {line: first.loc ? first.loc.line : 1, message: first.message}
}
const files = []
;(function walk(d) { let n = []; try { n = readdirSync(d) } catch { return }
  for (const x of n) { const p = join(d, x); let s; try { s = statSync(p) } catch { continue }
    if (s.isDirectory()) { if (x !== '.bin') walk(p) } else if (/\.(js|mjs|cjs)$/.test(x) && !/\.min\.js$/.test(x) && s.size < 400000) files.push(p) } })(NPM)
files.sort()
let seed = 41
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
const clean = {files: 0, lines: 0, both_ok: 0, both_error: 0, acorn_only_error: 0, babel_only_error: 0, same_line_when_both: 0}
const disagreements = []
let msAcorn = 0, msBabel = 0
for (const f of files) {
  const text = readFileSync(f, 'utf8'), ext = f.split('.').pop()
  clean.files++; clean.lines += text.split('\n').length
  let t = performance.now(); const a = acornError(text, ext); msAcorn += performance.now() - t
  t = performance.now(); const b = S.syntaxError(text, ext === 'cjs' ? 'cjs' : 'js'); msBabel += performance.now() - t
  if (!a && !b) clean.both_ok++
  else if (a && b) { clean.both_error++; if (a.line === b.line) clean.same_line_when_both++ }
  else { if (a) clean.acorn_only_error++; else clean.babel_only_error++; if (disagreements.length < 60) disagreements.push({file: f.slice(NPM.length + 1), acorn: a, babel: b}) }
}
// Injected: the same random edits as the TypeScript evaluation, on files both parsers accept.
const injected = {cases: 0, acorn_found: 0, babel_found: 0, acorn_within_1: 0, babel_within_1: 0, babel_missed_acorn_found: 0, acorn_missed_babel_found: 0}
const kinds = [[/\)/, ''], [/\}/, ''], [/:/, ' '], [/=>/, '='], [/,(?=\s*\w)/, ' '], [/\(/, ''], [/;/, ' ;;('], [/=/, '==='], [/\bconst\b/, 'const const']]
for (let tries = 0; injected.cases < 2000 && tries < 20000; tries++) {
  const f = files[Math.floor(rand() * files.length)], text = readFileSync(f, 'utf8'), ext = f.split('.').pop()
  if (acornError(text, ext) || S.syntaxError(text, 'js')) continue
  const lines = text.split('\n'), i = Math.floor(rand() * lines.length), l = lines[i]
  const [re, by] = kinds[Math.floor(rand() * kinds.length)]
  if (!re.test(l) || /^\s*(\/\/|\*)/.test(l) || l.length > 300) continue
  lines[i] = l.replace(re, by)
  const m = lines.join('\n')
  const a = acornError(m, ext), b = S.syntaxError(m, ext === 'cjs' ? 'cjs' : 'js')
  if (!a && !b) continue  // the edit happened to stay valid
  injected.cases++
  if (a) { injected.acorn_found++; if (Math.abs(a.line - (i + 1)) <= 1) injected.acorn_within_1++ }
  if (b) { injected.babel_found++; if (Math.abs(b.line - (i + 1)) <= 1) injected.babel_within_1++ }
  if (a && !b) { injected.babel_missed_acorn_found++; disagreements.push({injected: true, file: f.slice(NPM.length + 1), line: i + 1, before: l.trim().slice(0, 120), after: lines[i].trim().slice(0, 120), acorn: a}) }
  if (b && !a) injected.acorn_missed_babel_found++
}
const result = {about: 'acorn vs @babel/parser syntax verdicts on real JavaScript (see the header of ml/pipeline/eval_js_parsers.mjs).', clean, injected,
  ms_per_1000_lines: {acorn: +(msAcorn / (clean.lines / 1000)).toFixed(2), babel: +(msBabel / (clean.lines / 1000)).toFixed(2)}}
writeFileSync(join(ROOT, 'ml/results/js_parsers.json'), JSON.stringify(result, null, 1))
writeFileSync(join(ROOT, 'ml/results/js_parsers_sample.json'), JSON.stringify(disagreements, null, 1))
console.log(JSON.stringify(result, null, 1))
