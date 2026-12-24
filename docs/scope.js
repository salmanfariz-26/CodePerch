globalThis.PerchScope = (() => {
  const omit=/^(?:\.|node_modules$|vendor$|out$|coverage$|dist$|build$|venv$|env$|__pycache__$|target$|generated$|pods$|deriveddata$)/i
  const accepts=path=>(/\.(?:[cm]?js|ts|[jt]sx|py|swift|java|cs|kt|rs)$/i.test(path)||/(?:^|\/)[tj]sconfig(?:\.[\w.-]+)?\.json$/i.test(path))
    && !/(credential|secret|password|private_key|token\.|config\.local|min\.js|bundle\.js|\.d\.ts$)/i.test(path)
  const sensitive=/\0|-----BEGIN [^\n]{0,20}PRIVATE KEY|\b(?:api[_-]?key|access[_-]?token|password|passwd|secret|authorization|private[_-]?key)\b.{0,10}[:=]|gh[pousr]_[\w]{16}|sk-[a-zA-Z0-9_-]{18}|AKIA[A-Z0-9]{16}/i
  async function collect(input, mode, previous=new Map()) {
    let visited=0, skipped=0, bytes=0, limited=false
    const cache=new Map(), sources=[], excludes=new Set()
    async function ignore(file) {
      if (!file) return
      if(file.size>16384) throw Error('.perchignore exceeds 16 KB. Select a narrower folder.')
      for(const line of (await file.text()).split(/\r?\n/)){
        const clean=line.trim().replace(/^\/+|\/+$/g,'')
        if(clean && !clean.startsWith('#')) excludes.add(clean)
      }
    }
    function excluded(path) {
      let prefix=''
      for (const part of path.split('/')) {
        prefix=prefix?prefix+'/'+part:part
        if (omit.test(part)||excludes.has(prefix)) return true
      }
      return false
    }
    async function add(path,get) {
      if (excluded(path)||!accepts(path)) return
      try {
        const f=await get()
        if (f.size>128000) {skipped++;return}
        if (bytes+f.size>4000000 || sources.length>=400) {limited=true;return}
        const stamp=f.lastModified+'-'+f.size
        const old=previous.get(path)
        const text=old?.stamp===stamp ? old.text : new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer())
        if (sensitive.test(text)||text.split(/\r?\n/).some(l=>l.length>1800) || text.split('\n').length>12000) {skipped++;return}
        cache.set(path,{stamp,text})
        bytes+=f.size
        sources.push({path,text})
      } catch { skipped++ }
    }
    async function walk(dir,prefix='') {
      for await(const handle of dir.values()) {
        if (++visited>12000 || limited) {limited=true;break}
        const path=prefix+handle.name
        if (handle.kind==='file') await add(path,()=>handle.getFile())
        else if (!excluded(path) && path.split('/').length<48) await walk(handle,path+'/')
      }
    }
    if (mode==='watch') {
      try { await ignore(await (await input.getFileHandle('.perchignore')).getFile()) }
      catch(e){if(e.name!=='NotFoundError') throw e}
      await walk(input)
    } else {
      const path=f=>mode==='folder'?f.webkitRelativePath.split('/').slice(1).join('/'):f.name
      if(mode==='folder') await ignore(input.find(f=>path(f)==='.perchignore'))
      for (const file of input) {
        if (++visited>12000 || limited) {limited=true;break}
        await add(path(file),()=>file)
      }
    }
    return {sources,cache,skipped,limited}
  }
  return {collect}
})()
