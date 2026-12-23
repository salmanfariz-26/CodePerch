import '../docs/pairs.js'
import '../docs/model.js'
import '../docs/engine.js'
import {performance} from 'node:perf_hooks'
const sources = Array.from({length:100},(_,i)=>({path:i+'.js',text:
  Array.from({length:25},(_,j)=>{
    const id='entry'+i+'_'+j
    return ['function '+id+'(city, country) {','  return [city, country].join(", ")','}',
      'const val'+j+' = '+id+'(city, country)'].join('\n')
  }).join('\n')
}))
const times=[]
for(let i=0;i<33;i++){
  const start=performance.now()
  const result=PerchEngine.review(sources)
  if(result.notes.length||result.limited)throw new Error('Incomplete benchmark')
  if(i>=3)times.push(performance.now()-start)
}
times.sort((a,b)=>a-b)
console.log('100 JS files, 10000 lines, 2500 calls, 30 warm runs (engine only)',{medianMs:(times[14]+times[15])/2,p95Ms:times[28]})
