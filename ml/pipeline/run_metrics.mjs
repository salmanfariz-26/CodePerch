// Print per-function metrics from docs/structure.js for a JSON list of
// {path, text} files. Used by eval_rules.py to compare with Python's ast.
import {readFileSync} from 'node:fs'
import '../../docs/pairs.js'
import '../../docs/model.js'
import '../../docs/structure.js'
import '../../docs/project.js'
import '../../docs/engine.js'
const out = []
for (const f of JSON.parse(readFileSync(process.argv[2], 'utf8'))) {
  const py = f.path.endsWith('.py'), lang = py ? 'py' : f.path.endsWith('.java') ? 'java' : 'js'
  const lines = PerchEngine.clean(f.text.split(/\r\n?|\n/), py)
  const blocks = py ? PerchStructure.pythonBlocks(lines) : null, close = py ? null : PerchStructure.braceMap(lines)
  const fns = PerchStructure.findFunctions(lines, lang, blocks, close)
  for (const fn of fns) out.push({path: f.path, name: fn.name, line: fn.line + 1, ...PerchStructure.measure(fn, fns, lines, lang, blocks, close)})
}
process.stdout.write(JSON.stringify(out))
