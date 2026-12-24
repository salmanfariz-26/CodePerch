// Run the shipped review engine over a JSON list of {path, text} files and
// print findings as JSON. Used by eval_rules.py and benchmark.mjs.
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
// acorn is a UMD build: in Node it fills module.exports, in a worker it sets a global.
globalThis.acorn = createRequire(import.meta.url)('../../docs/vendor/acorn.js')
import '../../docs/pairs.js'
import '../../docs/model.js'
import '../../docs/structure.js'
import '../../docs/vendor/babel-parser.js'
import '../../docs/semantic.js'
import '../../docs/project.js'
import '../../docs/engine.js'
const files = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const out = []
for (const f of files) {
  for (const n of PerchEngine.analyzeFile(f.path, f.text)) out.push({path: f.path, line: n.line, rule: n.rule, title: n.title, certainty: n.certainty, kind: n.kind, reason: n.reason})
}
process.stdout.write(JSON.stringify(out))
