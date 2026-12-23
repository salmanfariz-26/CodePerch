import assert from 'node:assert/strict'
import '../docs/pairs.js'
import '../docs/model.js'
import '../docs/engine.js'
import '../docs/scope.js'
import '../docs/demo.js'
const {review}=PerchEngine
const findings=(path,text)=>review([{path,text}]).notes
const demo=review(sample).notes
assert.equal(demo.length,7)
assert.equal(demo[0].line,9)
assert.equal(demo[0].suggestion,'shippingLabel(city, country)')
assert.equal(demo.filter(n=>n.ml).length,1)
const py='def draw(radius, angle):\n    pass\ndraw(angle, radius)'
assert.equal(findings('a.py',py)[0].line,3)
const js='function draw(radius, angle) {}\n'
for(const suffix of ['draw(radius,angle)','draw(unknown,other)','//draw(angle,radius)',
 'other.draw(angle,radius)','"draw(angle, radius)"','/*\ndraw(angle,radius)\n*/',
 js+'draw(angle,radius)','draw(angle, angle)','draw(angle,radius, color)']){
  assert.deepEqual(findings('test.ts',js+suffix),[])
}
assert.deepEqual(findings('sample.py','"""\ndef f(a=[]):\n"""\n# x=sorted(l)[0]'),[])
assert.equal(findings('a.py','def f(a=[]):\n    return sorted(a)[0]').length,2)
assert.equal(findings('a.js','try{} catch (err) {\n}')[0].line,1)
assert.equal(findings('a.ts','try{} catch(err){ log(err) }').length,0)
assert.equal(findings('test.ts','const mockRows = []').length,0)
assert.equal(findings('a.ts',sample[1].text.replace('item.price,','item.price * item.quantity,')).some(n=>n.title.includes('quantity')),false)
const text=Array.from({length:8},(_,i)=>'const value'+i+' = make('+i+')').join('\n')
assert.equal(review([{path:'a.js',text},{path:'b.js',text}]).notes.length,1)
const file=(path,text)=>Object.assign(new File([text],path),{webkitRelativePath:'project/'+path})
const set=[file('.perchignore','ignore\nprivate.py'),file('ignore/a.py',py),file('private.py',py),file('node_modules/a.ts',js),
 file('a.py',py),file('a.txt',js),file('b.js','password = "sample"'),file('.git/demo.ts',js),file('binary.py','a\0b'),file('large.py','a'.repeat(128001))]
const {sources,skipped}=await PerchScope.collect(set,'folder')
assert.deepEqual(sources,[{path:'a.py',text:py}])
assert.equal(skipped,3)
let reads=0, content=py
const handle={getFileHandle(){throw {name:'NotFoundError'}},async *values(){
 yield {kind:'file',name:'draw.py',getFile:()=>({lastModified:1,size:content.length,arrayBuffer:()=>{reads++;return new TextEncoder().encode(content)}})}
}}
const first=await PerchScope.collect(handle,'watch')
await PerchScope.collect(handle,'watch',first.cache)
assert.equal(reads,1)
content+='\n'
const saved=await PerchScope.collect(handle,'watch',first.cache)
assert.equal(reads,2)
assert.equal(saved.sources[0].text,content)
assert.ok((await PerchScope.collect(Array.from({length:401},(_,i)=>file(i+'.py',py)),'folder')).limited)
console.log('Web checks passed')
