// Background review worker. It stays alive between reviews and keeps a
// per-file cache, so only changed files are analysed again. The parser for
// plain JavaScript is loaded the first time a .js/.mjs/.cjs file arrives, and
// the TypeScript/JSX parser (513 KB) the first time any JS or TS file arrives.
importScripts('pairs.js', 'model.js', 'structure.js', 'project.js', 'semantic.js', 'engine.js')
let session = PerchEngine.session(), parser = false, tree = false
self.onmessage = ({data}) => {
  if (data.type === 'reset') { session = PerchEngine.session(); return }
  const start = performance.now()
  if (!parser && data.sources.some(s => /\.(?:m|c)?js$/i.test(s.path))) {
    try { importScripts('vendor/acorn.js'); parser = true } catch { parser = 'unavailable' }
  }
  if (!tree && data.sources.some(s => /\.(?:[mc]?js|jsx|tsx?)$/i.test(s.path))) {
    try { importScripts('vendor/babel-parser.js'); tree = true } catch { tree = 'unavailable' }
  }
  const result = session.review(data.sources)
  self.postMessage({...result, id: data.id, parser: parser === true, elapsed: performance.now() - start})
}
