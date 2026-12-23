// Mask common quoted text and comments while preserving columns and line numbers.
globalThis.PerchEngine = (() => {
  function clean(lines, python) {
    let block = ''
    return lines.map(line => {
      let out = ''
      for (let i=0; i<line.length;) {
        if (block) {
          const end = line.indexOf(block, i)
          if (end < 0) return out
          out += ' '.repeat(end + block.length - i)
          i = end + block.length
          block = ''
        } else if (python ? line[i]==='#' : line.startsWith('//',i)) break
        else if (!python && line.startsWith('/*',i)) { block='*/'; i+=2; out+='  ' }
        else if (python && (line.startsWith('"""',i) || line.startsWith("'''",i))) {
          block=line.slice(i,i+3); i+=3; out+='   '
        } else if (line.charCodeAt(i)===96 && !python) {
          block=line[i++]; out+=' '
        } else if (line[i]==='"' || line[i]==="'") {
          const q=line[i], start=i++
          while (i<line.length) {
            if (line[i] === '\\') i+=2
            else if (line[i++]===q) break
          }
          out+='Q'.padEnd(i-start)
        } else out+=line[i++]
      }
      return out.trimEnd()
    })
  }
  const jsTypes = /^(js|ts|jsx|tsx|mjs|cjs)$/
  function machine(lines,ext) {
    if (ext!=='py' && !jsTypes.test(ext)) return []
    return PerchPairs.inspect(clean(lines,ext==='py'),PerchModel)
  }
  function review(sources) {
    const notes = [], ideas = new Set(), seen = new Map()
    let limited = false
    for (const {path,text} of sources) {
      if (notes.length >= 200) {limited=true; break}
      const ext=path.split('.').pop().toLowerCase(), js=jsTypes.test(ext), py=ext==='py'
      const raw=text.split(/\r\n?|\n/)
      const lines=clean(raw,py)
      const start=notes.length
      function add(i,kind,title,reason,action,suggestion='') {
        if (kind==='Feature') {
          if (ideas.has(title)) return
          ideas.add(title)
        }
        notes.push({path,line:i+1,kind,title,reason,action,suggestion})
      }
      if (js || py) {
        for (const note of PerchPairs.inspect(lines, PerchModel)) notes.push({...note,path})
      }
      let duplicate=false
      const qty=js && lines.some(l=>/\bquantity\s*:\s*number\b/.test(l))
      for (let i=0;i<lines.length;i++) {
        if (notes.length-start>=30 || notes.length>=200) {limited=true; break}
        const l=lines[i].trim()
        if (!l) continue
        const next=(lines[i+1] || '').trim()
        if ((js || ['swift','java','kt','cs'].includes(ext)) && /\bcatch\b/.test(l) && /\bcatch\s*(?:\([^)]*\)\s*)?\{\s*\}/.test(l+' '+next))
          add(i,'Bug risk','Silent error handling','An empty catch hides the failure from the caller. A failed load can look like a successful empty result.','Handle the expected error explicitly. Test what the caller sees when the input is invalid.')
        if (py && /^except\b[^:]*:\s*pass\s*$/.test(l.endsWith(':')?l+' '+next:l))
          add(i,'Bug risk','Exception discarded','The exception is swallowed without signalling what went wrong.','Handle the expected exception or let the caller decide how to recover.')
        if (py && /^(?:async )?def\s+\w+\s*\(.*=\s*(?:\[\]|\{\}|set\(\))\s*[,)]/.test(l))
          add(i,'Bug risk','Shared mutable default','Python reuses this default object across calls. A change in one call can affect the next.','Default to None and create the container inside the function. Test two consecutive calls.')
        if ((js && /\.sort\([^;]*\)\s*\[\s*0\s*\]/.test(l)) ||
            (py && /\bsorted\([^;]*\)\s*\[\s*(?:0|-1)\s*\]/.test(l)) ||
            (ext==='swift' && /\.sorted\(\)\.(first|last)\b/.test(l)))
          add(i,'Performance','Full sort for one item','The whole collection is ordered just to pick one value.'+(js?' Array.sort also changes the original array.':''),'Use a single pass to find the minimum or maximum if you only need one result. Check ties, ordering and empty input.')
        if (/^(jsx|tsx)$/.test(ext) && /\bkey\s*=\s*\{\s*(index|i|idx)\s*\}/.test(l))
          add(i,'Bug risk','Unstable list identity','A position key can attach state to the wrong row when items move.','Use a stable identifier from each record if the list can change order.')
        if (/^(?:raise NotImplementedError\b|(?:todo!|unimplemented!|TODO)\(\))/.test(l) ||
            (/^(?:throw\s+(?:new\s+)?(?:Error|Exception)|fatalError)\(\s*Q/.test(l) &&
             /\(\s*["'](?:not implemented|todo)\b/i.test(raw[i])))
          add(i,'Cleanup','Unfinished implementation','This path still signals an unfinished operation at runtime.','Complete the operation or hide its entry point until it is ready. Test its caller too.')
        if (js && /^(?:export )?(?:let|var|const) (?:mock|dummy|fake|placeholder)[_A-Z]\w*\s*=/.test(l) && !/test|fixtures?|stories|example|spec/i.test(path))
          add(i,'Cleanup','Possible placeholder data','A fixture-style name appears in application code.','Check whether the UI still displays example data. Test loading, empty and failed responses.')
        if (qty && /\b(?:total|subtotal)\b/i.test(l) && /\.reduce\(\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*=>\s*\1\s*\+\s*\2\.price\s*,\s*0\s*\)/.test(l))
          add(i,'Bug risk','Check the order quantity','This file declares a quantity field, but this total only adds each price once.','If price is per unit, multiply by quantity. Test two units at 10 each and expect 20.')
        if (js && /\blocalStorage\.setItem\(/.test(l))
          add(i,'Feature','Offer a restore option','This view saves data locally. A returning user might want to resume their work.','If you do not already offer it, preview the saved state and let the user restore or discard it. Handle stale data.')
        if (js && /\bawait\s+fetch\s*\(/.test(l))
          add(i,'Feature','Let users retry a failed request','This call waits for a network response. A temporary failure could interrupt the task.','For a read-only request, consider a retry button that preserves inputs and shows a loading state.')
        if ((js && /\.filter\(/.test(l)) || (py && /\bfilter\(/.test(l)))
          add(i,'Feature','Help users reset filters','A filtered list may have no matching results.','If this list powers a view, consider showing active filters and a clear-all action when it is empty.')
        if (!duplicate && l.length>8 && i+6<=lines.length && seen.size<30000) {
          const part=lines.slice(i,i+6).map(s=>s.trim())
          if (part.filter(s=>s.length>10).length<4) continue
          const key=raw.slice(i,i+6).map(s=>s.trim()).join('\n')
          const other=seen.get(key)
          if (!other) seen.set(key,{path,line:i+1})
          else if (other.path!==path) {
            duplicate=true
            add(i,'Cleanup','Repeated block across files','Six lines also appear in '+other.path+' at line '+other.line+'.','Compare both uses. If they should change together, extract a shared helper and test each caller.')
          }
        }
      }
    }
    return {notes,limited}
  }
  return {machine,review}
})()
