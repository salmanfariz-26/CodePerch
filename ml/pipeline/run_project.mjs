// Runs the cross-file pass on whole projects and on single-file mutations of
// them, for ml/pipeline/eval_project.py. Input: a JSON file with
// {projects: [{name, files: [{path, text}]}], mutations: [{project, path, text, line, rule}]}.
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
globalThis.acorn = createRequire(import.meta.url)('../../docs/vendor/acorn.js')
import '../../docs/pairs.js'
import '../../docs/model.js'
import '../../docs/structure.js'
import '../../docs/vendor/babel-parser.js'
import '../../docs/semantic.js'
import '../../docs/project.js'
import '../../docs/engine.js'
const CROSS = new Set(['import-missing', 'cross-file-arg-count', 'import-cycle'])
const input = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const out = {projects: [], mutations: []}
for (const p of input.projects) {
  const session = PerchEngine.session()
  let t = performance.now()
  const first = session.review(p.files)
  const full = performance.now() - t
  // Every summary again, with the resolution trace, outside the session.
  const summaries = p.files.map(f => {
    const raw = f.text.split(/\r\n?|\n/)
    return PerchProject.summarize(f.path, PerchEngine.clean(raw, f.path.endsWith('.py')), raw)
  })
  t = performance.now()
  const linked = PerchProject.link(summaries, {trace: true})
  const linkMs = performance.now() - t
  const notes = first.notes.filter(n => CROSS.has(n.rule) || (n.rule === 'ml-argument-order' && n.related))
  // Re-review after editing one file: only that file is read again.
  const edited = p.files.map((f, i) => i === 0 ? {...f, text: f.text + '\n'} : f)
  t = performance.now(); const again = session.review(edited); const incremental = performance.now() - t
  const lines = p.files.reduce((s, f) => s + f.text.split('\n').length, 0)
  out.projects.push({name: p.name, files: p.files.length, lines, stats: first.project, fullMs: full, linkMs, incrementalMs: incremental, analyzed: again.analyzed,
    notes: notes.map(n => ({path: n.path, line: n.line, rule: n.rule, title: n.title, reason: n.reason, certainty: n.certainty})), trace: linked.trace})
  // Mutations of this project: review with one file replaced, then put it back.
  for (const m of input.mutations.filter(m => m.project === p.name)) {
    const files = p.files.map(f => f.path === m.path ? {path: f.path, text: m.text} : f)
    const r = session.review(files)
    const hit = r.notes.some(n => n.path === m.path && n.line === m.line && n.rule === m.rule)
    const any = r.notes.some(n => n.path === m.path && n.line === m.line && (CROSS.has(n.rule)))
    out.mutations.push({id: m.id, project: p.name, kind: m.kind, hit, any})
  }
  session.review(p.files)
}
process.stdout.write(JSON.stringify(out))
