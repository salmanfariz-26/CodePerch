// Background review worker. It stays alive between reviews and keeps a
// per-file cache, so only changed files are analysed again. The JavaScript,
// TypeScript and JSX parser (@babel/parser, 513 KB) is loaded the first time a
// JS or TS file arrives; acorn (249 KB) is loaded only if that fails.
importScripts('pairs.js', 'model.js', 'structure.js', 'project.js', 'semantic.js', 'engine.js')
let session = PerchEngine.session(), parser = false, tree = false
self.onmessage = ({data}) => {
  if (data.type === 'reset') { session = PerchEngine.session(); return }
  const start = performance.now()
  if (!tree && data.sources.some(s => /\.(?:[mc]?js|jsx|tsx?)$/i.test(s.path))) {
    try { importScripts('vendor/babel-parser.js'); tree = true; parser = true } catch { tree = 'unavailable' }
  }
  if (!parser && tree !== true && data.sources.some(s => /\.(?:m|c)?js$/i.test(s.path))) {
    try { importScripts('vendor/acorn.js'); parser = true } catch { parser = 'unavailable' }
  }
  const result = session.review(data.sources)
  // tree: whether @babel/parser loaded. Without it, TypeScript syntax and the checks on the syntax tree are skipped.
  self.postMessage({...result, id: data.id, parser: parser === true, tree: tree === true, elapsed: performance.now() - start})
}
