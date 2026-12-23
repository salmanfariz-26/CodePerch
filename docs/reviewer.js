importScripts('pairs.js','model.js','engine.js')
self.onmessage=({data})=>{
  const start=performance.now()
  const result=PerchEngine.review(data)
  self.postMessage({...result,elapsed:performance.now()-start})
}
