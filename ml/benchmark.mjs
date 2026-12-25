// Performance benchmark for the review engine: cold start, warm review,
// incremental re-review, model inference, memory and size. Compares an earlier
// engine (any git ref, v0.2 by default) with the current one on identical input.
//
//   node ml/benchmark.mjs [--base <git ref>]   prints JSON, writes ml/results/benchmark.json
//
// Input: 10,000 lines of real Python and Java from ml/data/raw when present
// (run the pipeline first), otherwise the repository's own JS sources. Each
// figure is a median of repeated runs; the machine is printed with the results.
import {execFileSync, spawnSync} from 'node:child_process'
import {readFileSync, writeFileSync, mkdirSync, existsSync, statSync} from 'node:fs'
import {cpus, totalmem, tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {fileURLToPath} from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const at = process.argv.indexOf('--base')
const BASE = at > 0 ? process.argv[at + 1] : 'fbf9d89'  // fbf9d89 is v0.2
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2 }
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d

// ---- input set: about 10,000 lines
function corpus() {
  const raw = join(ROOT, 'ml/data/raw/index.jsonl')
  const files = []
  let lines = 0
  if (existsSync(raw)) {
    const seen = new Set()
    for (const row of readFileSync(raw, 'utf8').trim().split('\n').map(JSON.parse)) {
      if (seen.has(row.file) || row.role !== 'corpus') continue
      seen.add(row.file)
      const text = readFileSync(join(ROOT, 'ml/data/raw/files', row.file), 'utf8')
      if (text.length > 128000 || text.split('\n').some(l => l.length > 1800)) continue
      files.push({path: row.file.replace('.txt', row.lang === 'python' ? '.py' : '.java'), text})
      lines += text.split('\n').length
      if (lines >= 10000) break
    }
    return {name: 'real Python and Java files from the fetched corpus', files, lines}
  }
  for (const f of ['docs/app.js', 'docs/engine.js', 'docs/pairs.js', 'docs/scope.js', 'docs/reviewer.js', 'docs/demo.js']) {
    const text = readFileSync(join(ROOT, f), 'utf8')
    for (let k = 0; lines < 10000; k++) { files.push({path: k + '-' + f.split('/').pop(), text}); lines += text.split('\n').length; if (k > 8) break }
  }
  return {name: 'repository JS sources (no corpus downloaded)', files, lines}
}

// ---- a child process measures one engine; the parent never loads either.
const CHILD = `
const {readFileSync} = require('node:fs'), {performance} = require('node:perf_hooks')
const [dir, inputFile, withAcorn] = process.argv.slice(1)
const heap0 = process.memoryUsage()
const t0 = performance.now()
if (withAcorn === '1') { globalThis.acorn = require(dir + '/acorn.js'); try { require(dir + '/babel-parser.js') } catch {} }
for (const f of ['pairs', 'model', 'structure', 'project', 'semantic', 'engine']) { try { require(dir + '/' + f + '.js') } catch (e) { if (f !== 'structure' && f !== 'project' && f !== 'semantic') throw e } }
const loaded = performance.now()
const files = JSON.parse(readFileSync(inputFile, 'utf8'))
const first = PerchEngine.review(files.slice(0, 1))
const firstDone = performance.now()
const warm = []
for (let i = 0; i < 7; i++) { const t = performance.now(); PerchEngine.review(files); warm.push(performance.now() - t) }
let incremental = null, reuse = null
if (PerchEngine.session) {
  const s = PerchEngine.session(), runs = []
  s.review(files)
  for (let i = 0; i < 7; i++) {
    const changed = files.map((f, k) => k === 0 ? {path: f.path, text: f.text + '\\n# edit ' + i} : f)
    const t = performance.now(); const r = s.review(changed); runs.push(performance.now() - t); reuse = [r.analyzed, r.reused]
  }
  incremental = runs
}
const notes = PerchEngine.review(files).notes.length
const heap1 = process.memoryUsage()
process.stdout.write(JSON.stringify({load: loaded - t0, first: firstDone - loaded, warm, incremental, reuse, notes,
  heapMB: (heap1.heapUsed - heap0.heapUsed) / 1048576, rssMB: heap1.rss / 1048576}))
`

function measure(dir, input, withAcorn) {
  const runs = []
  for (let i = 0; i < 5; i++) {
    const t = process.hrtime.bigint()
    const out = execFileSync(process.execPath, ['-e', CHILD, dir, input, withAcorn ? '1' : '0'], {encoding: 'utf8', maxBuffer: 1 << 26})
    runs.push({wall: Number(process.hrtime.bigint() - t) / 1e6, ...JSON.parse(out)})
  }
  const nodeOnly = median(Array.from({length: 5}, () => { const t = process.hrtime.bigint(); spawnSync(process.execPath, ['-e', '0']); return Number(process.hrtime.bigint() - t) / 1e6 }))
  return {
    processStartMs: round(nodeOnly),
    // Cold start: a fresh process, loading the scripts, then the first review.
    coldStartMs: round(nodeOnly + median(runs.map(r => r.load + r.first))),
    scriptLoadMs: round(median(runs.map(r => r.load))),
    firstFileMs: round(median(runs.map(r => r.first))),
    warmReviewMs: round(median(runs.flatMap(r => r.warm))),
    incrementalOneFileMs: runs[0].incremental ? round(median(runs.flatMap(r => r.incremental))) : null,
    incrementalAnalyzedReused: runs[0].reuse,
    heapAfterReviewMB: round(median(runs.map(r => r.heapMB)), 1),
    rssMB: round(median(runs.map(r => r.rssMB)), 1),
    notes: runs[0].notes,
  }
}

const set = corpus()
const scratch = join(tmpdir(), 'perch-bench-' + process.pid)
mkdirSync(join(scratch, 'old'), {recursive: true})
mkdirSync(join(scratch, 'new'), {recursive: true})
const input = join(scratch, 'input.json')
writeFileSync(input, JSON.stringify(set.files))
for (const f of ['pairs', 'model', 'engine']) {
  writeFileSync(join(scratch, 'old', f + '.js'), execFileSync('git', ['show', BASE + ':docs/' + f + '.js'], {cwd: ROOT}))
  writeFileSync(join(scratch, 'new', f + '.js'), readFileSync(join(ROOT, 'docs', f + '.js')))
}
for (const f of ['structure', 'project', 'semantic']) writeFileSync(join(scratch, 'new', f + '.js'), readFileSync(join(ROOT, 'docs', f + '.js')))
writeFileSync(join(scratch, 'new', 'acorn.js'), readFileSync(join(ROOT, 'docs/vendor/acorn.js')))
writeFileSync(join(scratch, 'new', 'babel-parser.js'), readFileSync(join(ROOT, 'docs/vendor/babel-parser.js')))

// ---- model inference, in this process
globalThis.PerchModel = undefined
await import(join(ROOT, 'docs/pairs.js'))
await import(join(ROOT, 'docs/model.js'))
const {features, score} = globalThis.PerchPairs
const names = [['city', 'country', 'country', 'city'], ['source', 'target', 'dst', 'src'], ['width', 'height', 'box.getWidth()', 'h']]
let sink = 0
for (let i = 0; i < 20000; i++) { const [p, q, x, y] = names[i % 3]; sink += score(features(p, q, x, y, 2), globalThis.PerchModel) }
const per = []
for (let r = 0; r < 7; r++) {
  const t = process.hrtime.bigint()
  for (let i = 0; i < 100000; i++) { const [p, q, x, y] = names[i % 3]; sink += score(features(p, q, x, y, 2), globalThis.PerchModel) }
  per.push(Number(process.hrtime.bigint() - t) / 1e5)
}

const size = f => statSync(join(ROOT, f)).size
const result = {
  machine: {cpu: cpus()[0].model, cores: cpus().length, memoryGB: Math.round(totalmem() / 2 ** 30), node: process.version, platform: process.platform},
  input: {source: set.name, files: set.files.length, lines: set.lines},
  model: {kind: globalThis.PerchModel.kind, featureAndScoreMicroseconds: round(median(per) / 1000, 3), checksum: Math.round(sink) > 0},
  sizeBytes: {
    model: size('docs/model.js'), pairs: size('docs/pairs.js'), engine: size('docs/engine.js'), structure: size('docs/structure.js'), project: size('docs/project.js'), semantic: size('docs/semantic.js'), acorn: size('docs/vendor/acorn.js'), babelParser: size('docs/vendor/babel-parser.js'),
    base: ['pairs', 'model', 'engine'].reduce((s, f) => s + statSync(join(scratch, 'old', f + '.js')).size, 0),
  },
  baseRef: BASE,
  base: measure(join(scratch, 'old'), input, false),
  current: measure(join(scratch, 'new'), input, false),
  currentWithParser: measure(join(scratch, 'new'), input, true),
}
mkdirSync(join(ROOT, 'ml/results'), {recursive: true})
writeFileSync(join(ROOT, 'ml/results/benchmark.json'), JSON.stringify(result, null, 1))
console.log(JSON.stringify(result, null, 1))
