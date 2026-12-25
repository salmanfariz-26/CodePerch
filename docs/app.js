'use strict'
const $=id=>document.getElementById(id)
const shapes={
  shield:'M12 3 4 6v6q0 6 8 10 8-4 8-10V6z M8.5 12l2.5 2.5 5-5',
  github:'M9 22v-4c-5 1-5-2-7-3m14 7v-4a4 4 0 0 0-1-3c3-.5 6-1.5 6-6a5 5 0 0 0-1.5-4 5 5 0 0 0-.2-3L15 3.5a12 12 0 0 0-6 0L5 2a5 5 0 0 0 0 3 5 5 0 0 0-1.5 4q0 5 6 6a4 4 0 0 0-1 3',
  float:'M20 9V4H3v15h6 M12 12h10v9H12z M6 7l3 3m-3 0h3V7',
  paste:'M8 5H5v16h14V5h-3 M8 3h8v5H8z M9 13h6m-6 4h4',
  folder:'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z M2 10h20',
  more:'M5 12h.4m6.4 0h.4m6.4 0h.4',file:'M5 3h9l5 5v13H5z M14 3v6h5',
  refresh:'M20 10a8 8 0 1 0-1 7 M20 4v6h-6', close:'M6 6l12 12M6 18 18 6',
  filter:'M3 8h4m4 0h10M3 16h10m4 0h4 M7 6h4v4H7z M13 14h4v4h-4z',
  lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 11v5m0-9v.1',
  risk:'M12 3 2 20h20z M12 9v4m0 3v.25',
  speed:'M13 2 4 14h7l-1 8 10-12h-8z',
  cleanup:'M4 18l10-10 5 5-8 8H7z M16 10l6-7M4 7h6M7 4v6 M16 20h5',
  logic:'M6 3v18 M6 12h5a7 7 0 0 0 7-7V3 M18 21v-5',
  complexity:'M3 3h18v18H3z M7 7h10v10H7z M11 11h2v2h-2z',
  feature:'M9 17q0-2-2-4a7 7 0 1 1 10 0q-2 2-2 4z M10 21h4',
  check:'M4 12l5 5L20 6',error:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M9 9l6 6m0-6-6 6',
  security:'M12 3 4 6v6q0 6 8 10 8-4 8-10V6z M12 9v4m0 3v.25',copy:'M8 8h13v13H8z M4 16H3V3h13v1',
  left:'M15 6l-6 6 6 6',right:'M9 6l6 6-6 6'
}
function icon(name,size=17){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
  const path=document.createElementNS(svg.namespaceURI,'path')
  for(const [k,v] of Object.entries({width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':name==='more'?3:1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(k,v)
  path.setAttribute('d',shapes[name]);svg.append(path)
  return svg
}
for(const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon,el.dataset.icon==='github'?21:17))
function el(tag,cls='',label=''){
  const e=document.createElement(tag)
  e.className=cls;e.textContent=label
  return e
}
function button(label,shape,action,short=false){
  const b=el('button',short?'icon':'quiet',short?'':label)
  b.title=label;b.setAttribute('aria-label',label);b.prepend(icon(shape));b.onclick=action
  return b
}
const colors={Error:'error',Security:'security',Logic:'logic','Bug risk':'risk',Performance:'speed',Complexity:'complexity',Cleanup:'cleanup',Feature:'feature'}
const certainty={confirmed:'Confirmed',likely:'Likely',possible:'Possible'}
const explain={confirmed:'The language or runtime rejects this. It is not a matter of style.',
  likely:'A well-known mistake pattern. It is occasionally intentional.',
  possible:'Worth a look. Context this review cannot see may make it fine.'}
// Dismissals persist in this browser only, as hashes of file, rule and line text.
const digest=t=>{let h=0x811c9dc5;for(let i=0;i<t.length;i++)h=Math.imul(h^t.charCodeAt(i),0x01000193);return (h>>>0).toString(36)}
// Dismissals are kept per workspace: the workspace id (random per folder, 'demo', or a session id)
// plus the finding's fingerprint hash (file, rule, enclosing function, code, occurrence). Session
// workspaces (pasted code, selected files) are never saved, so a dismissal there can't reach another
// project. Older keys had no workspace and could belong to any project, so they are not carried over.
function stored(){try{localStorage.removeItem('perch-dismissed');localStorage.removeItem('perch-dismissed-v2');return new Set(JSON.parse(localStorage.getItem('perch-dismissed-v3')||'[]'))}catch{return new Set()}}
function persist(){try{localStorage.setItem('perch-dismissed-v3',JSON.stringify([...muted].filter(k=>!k.startsWith(PerchFeedback.SESSION)).slice(-2000)))}catch{}}
let handle=null, cache=new Map(), epoch=0, worker, busy=false, paused=false, pip=null
let notes=[], sources=[], muted=stored(), ideas=false, active='', visible=[], request=0
// Feedback stays in this browser: rule names, counts and fingerprint hashes, never code (docs/feedback.js).
let prefs=PerchFeedback.load((()=>{try{return localStorage.getItem('perch-feedback-v1')}catch{return null}})())
function keep(){try{localStorage.setItem('perch-feedback-v1',PerchFeedback.save(prefs))}catch{}}
// Workspace identity for hidden rules. A folder opened through the folder picker gets a random id,
// kept with its handle in IndexedDB and matched again with isSameEntry, so two folders called "src"
// never share settings and no path is stored. Pasted code, selected files and folders read through
// the file input have no durable identity: they get a session id, which feedback.js never saves.
const uid=()=>crypto.randomUUID?crypto.randomUUID():[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join('')
let workspace=PerchFeedback.SESSION+uid(), reasons=new Map()
const project=()=>workspace
function folderStore(){
  return new Promise((ok,no)=>{
    const r=indexedDB.open('perch-workspaces',1)
    r.onupgradeneeded=()=>r.result.createObjectStore('folders',{keyPath:'id'})
    r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)
  })
}
const ask=q=>new Promise((ok,no)=>{q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)})
async function folderId(dir){
  const db=await folderStore()
  try{
    const known=await ask(db.transaction('folders').objectStore('folders').getAll())
    let id=null
    for(const f of known) if(await f.handle.isSameEntry(dir).catch(()=>false)){id=f.id;break}
    const store=db.transaction('folders','readwrite').objectStore('folders')
    id=id||'folder:'+uid()
    store.put({id,handle:dir,used:Date.now()})
    // Keep the 100 most recently used folders.
    for(const f of known.sort((a,b)=>b.used-a.used).slice(99)) if(f.id!==id) store.delete(f.id)
    return id
  }finally{db.close()}
}
const key=n=>n.id||digest(JSON.stringify([n.path,n.line,n.title]))  // selection and navigation
const mark=n=>project()+'\u0001'+(n.fingerprint||key(n))  // dismissal, scoped to this workspace
function notice(message=''){$('notice').textContent=message;$('notice').hidden=!message}
function navigate(dir){
  if(!visible.length)return
  active=key(visible[(visible.findIndex(n=>key(n)===active)+dir+visible.length)%visible.length])
  render()
  document.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'})
}
function render(){
  const base=notes.filter(n=>!muted.has(mark(n)))
  const remaining=PerchFeedback.apply(prefs,base,project()).notes
  const count=remaining.filter(n=>n.kind==='Feature').length
  $('ideas').querySelector('span').textContent=count
  $('issues').querySelector('span').textContent=remaining.length-count
  $('ideas').setAttribute('aria-pressed',ideas);$('issues').setAttribute('aria-pressed',!ideas)
  $('filter').parentElement.hidden=ideas
  $('filter').parentElement.classList.toggle('active',$('filter').selectedIndex>0)
  const shown=n=>ideas?n.kind==='Feature':n.kind!=='Feature' &&
    (!$('filter').selectedIndex || $('filter').value===n.kind || ($('filter').value==='ML only' && n.ml) ||
     ($('filter').value==='Confirmed only' && n.certainty==='confirmed'))
  visible=remaining.filter(shown)
  // Movement is explained against the engine's order of exactly the findings on screen.
  const kept=new Set(remaining), why=PerchFeedback.explain(prefs,base.filter(n=>kept.has(n)&&shown(n)),visible)
  reasons=new Map(visible.map((n,i)=>[n,why[i]]))
  const current=visible.find(n=>key(n)===active)||visible[0]
  active=current?key(current):''
  const list=$('list'), scroll=list.scrollTop
  list.replaceChildren()
  for(const n of visible){
    const color=colors[n.kind]
    const b=el('button','note'), glyph=el('span','glyph '+color), text=el('div')
    glyph.append(icon(color,18))
    text.append(el('strong','',n.title),el('small','',n.path.split('/').pop()+' · '+n.line+(n.certainty&&n.kind!=='Feature'?' · '+certainty[n.certainty]:'')+(reasons.get(n)?.demoted?' · Lower for you':'')))
    b.append(glyph,text)
    if(n.ml)b.append(el('span','machine','ML'))
    b.setAttribute('aria-current',n===current)
    b.onclick=()=>{active=key(n);render();if(innerWidth<781)$('detail').scrollIntoView({block:'nearest'})}
    list.append(b)
  }
  list.scrollTop=scroll
  const hidden=notes.length-remaining.length
  $('restore').hidden=!hidden
  $('restore').textContent='Show hidden findings ('+hidden+')'
  detail($('detail'),current)
  if(pip && !pip.closed) detail(pip.document.querySelector('article'),current)
}
function highlight(div,line){
  for(const s of line.split(/(\b(?:function|export|return|type|const|let|def|try|catch|except|class|throw|new|import|from|if|else|async|await|number|string|boolean|void)\b|"[^"]*"|'[^']*')/g).entries()){
    const [i,t]=s
    if(i%2) div.append(el('span',/^['"]/.test(t)?'str':/^(number|string|boolean|void)$/.test(t)?'type':'kw',t))
    else div.append(t)
  }
}
function detail(panel,n){
  panel.replaceChildren()
  if(!n){
    const empty=el('div','empty')
    empty.append(icon('shield',32),el('h2','',!sources.length?'Ready for code':ideas?'No ideas here':'No matching findings'),
      el('p','',!sources.length?'Paste code, open a project or load the sample.':'These checks cover specific patterns. Keep testing your code.'))
    panel.append(empty);return
  }
  const head=el('div','head'), copy=button('Copy note','copy',async()=>{
    const text=[n.path+':'+n.line,n.title,n.reason,n.action,n.suggestion,...(n.related||[]).map(r=>'See '+r.path+':'+r.line)].filter(Boolean).join('\n')
    try{await navigator.clipboard.writeText(text);copy.textContent='Copied'}
    catch{window.prompt('Copy this note',text)}
    setTimeout(()=>copy.replaceChildren(icon('copy'),'Copy note'),1500)
  })
  head.append(icon('file'),el('span','path',n.path+'  ·  Line '+n.line),copy)
  const body=el('div','content'), tags=el('div','badges'), color=colors[n.kind], tag=el('span','tag '+color,n.kind)
  tag.prepend(icon(color,14));tags.append(tag)
  if(n.certainty && n.kind!=='Feature'){const c=el('span','certainty '+n.certainty,certainty[n.certainty]);c.title=explain[n.certainty];tags.append(c)}
  if(n.ml)tags.append(el('span','machine','ML prediction'))
  body.append(tags,el('h2','',n.title),el('p','',n.reason))
  if(n.why){const w=el('p','why');w.append(el('b','','Why it matters. '),n.why);body.append(w)}
  if(n.ml && n.falseAlarms){
    const f=n.falseAlarms, rate=f.count?'about '+f.count+' in '+f.of.toLocaleString():'none of '+f.of.toLocaleString()
    body.append(el('p','evidence','Model evidence: '+rate+' argument pairs from correct calls, in projects the model never trained on, scored this high. It reads names only, so check the meaning.'))
  }
  const moved=reasons.get(n)
  if(moved?.reason){
    const p=el('p','personal',moved.reason+' '), how=el('button','link','Your feedback')
    how.onclick=openPrefs;p.append(how);body.append(p)
  }
  const src=el('div','source')
  const lines=sources.find(s=>s.path===n.path).text.split(/\r\n?|\n/)
  const start=Math.max(0,Math.min(n.line-4,lines.length-7))
  for(let i=start;i<Math.min(start+7,lines.length);i++){
    const div=el('div','line'+(i+1===n.line?' hit':''))
    div.append(el('b','',i+1));highlight(div,lines[i]);src.append(div)
  }
  const apply=el('h3','apply',ideas?'How to try it':'Suggested fix')
  apply.prepend(icon(ideas?'feature':'check'))
  body.append(src)
  // The other file this finding depends on: the definition, the module or the next import in a cycle.
  for(const r of (n.related||[]).slice(0,2)){
    const file=sources.find(s=>s.path===r.path)
    if(!file)continue
    const rl=file.text.split(/\r\n?|\n/), box=el('div','source linked'), from=Math.max(0,Math.min(r.line-2,rl.length-5))
    const cap=el('p','linked-cap');cap.append(icon('file',15),el('span','',r.label+'  ·  Line '+r.line))
    for(let i=from;i<Math.min(from+5,rl.length);i++){
      const div=el('div','line'+(i+1===r.line?' hit':''));div.append(el('b','',i+1));highlight(div,rl[i]);box.append(div)
    }
    body.append(cap,box)
  }
  body.append(apply,el('p','',n.action))
  if(n.suggestion)body.append(el('div','patch',n.suggestion))
  const bottom=el('div','bottom'), tools=el('div','tools')
  tools.append(button('Previous','left',()=>navigate(-1),true),el('span','',(visible.indexOf(n)+1)+' of '+visible.length),button('Next','right',()=>navigate(1),true))
  bottom.append(verdicts(n),tools)
  panel.append(head,body,bottom)
}
// Helpful / Not correct / Intended, plus hiding one finding or the whole rule in this project.
function verdicts(n){
  const box=el('div','verdicts'), chosen=PerchFeedback.verdictOf(prefs,n), pinned=PerchFeedback.exempt(n)
  box.setAttribute('role','group');box.setAttribute('aria-label','Feedback on this finding')
  for(const [v,label] of [['helpful','Helpful'],['incorrect','Not correct'],['intentional','Intended']]){
    const b=el('button','verdict '+v,label)
    b.setAttribute('aria-pressed',chosen===v)
    b.title=pinned?'Saved. Confirmed and high-severity findings keep their place whatever the feedback.':'Saved in this browser. Changes how findings from this rule are ranked.'
    b.onclick=()=>{prefs=PerchFeedback.record(prefs,n,chosen===v?null:v);keep();render()}
    box.append(b)
  }
  const wrap=el('div','hide'), toggle=el('button','verdict','Hide'), menu=el('div','hide-menu')
  toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-haspopup','true');menu.hidden=true
  const close=()=>{menu.hidden=true;toggle.setAttribute('aria-expanded','false')}
  toggle.onclick=e=>{e.stopPropagation();menu.hidden=!menu.hidden;toggle.setAttribute('aria-expanded',!menu.hidden);if(!menu.hidden)menu.querySelector('button').focus()}
  const one=el('button','','Hide this one');one.onclick=()=>{muted.add(mark(n));persist();render()}
  const lasting=!project().startsWith(PerchFeedback.SESSION)
  const rule=el('button','',pinned?'This rule can\u2019t be hidden':lasting?'Hide this rule in this project':'Hide this rule until you close this page')
  rule.disabled=pinned
  if(pinned)rule.title='Confirmed and high-severity findings are always shown.'
  rule.onclick=()=>{prefs=PerchFeedback.hideRule(prefs,project(),n.rule||n.title);keep();render()}
  menu.append(one,rule)
  menu.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();close();toggle.focus()}}
  menu.addEventListener('focusout',e=>{if(!wrap.contains(e.relatedTarget))close()})
  wrap.append(toggle,menu);box.append(wrap)
  return box
}
function openPrefs(){
  const s=PerchFeedback.summary(prefs), list=$('learned'), hiddenHere=s.hiddenRules[project()]||[]
  list.replaceChildren()
  if(project().startsWith(PerchFeedback.SESSION))list.append(el('p','quiet-note','Pasted code and selected files have no lasting project identity, so rules hidden here are forgotten when you close this page. Open a folder with Open folder to keep them.'))
  if(!s.rules.length&&!hiddenHere.length){list.append(el('p','quiet-note','No feedback yet. Mark a finding Helpful, Not correct or Intended and it shows up here.'))}
  if(s.rules.length){
    const t=el('table'), head=el('tr')
    for(const h of ['Rule','Helpful','Not correct','Intended'])head.append(el('th','',h))
    t.append(head)
    for(const r of s.rules.slice(0,12)){const row=el('tr');row.append(el('td','',r.rule),el('td','',String(r.helpful)),el('td','',String(r.incorrect)),el('td','',String(r.intentional)));t.append(row)}
    list.append(t)
  }
  if(hiddenHere.length){
    list.append(el('h3','',project().startsWith(PerchFeedback.SESSION)?'Hidden until you close this page':'Hidden in this project'))
    for(const r of hiddenHere){
      const row=el('div','row'), show=el('button','','Show again')
      show.onclick=()=>{prefs=PerchFeedback.hideRule(prefs,project(),r,false);keep();render();openPrefs()}
      row.append(el('span','',r),show);list.append(row)
    }
  }
  const reset=$('forget');reset.textContent='Reset learned preferences';reset.dataset.armed=''
  if(!$('prefs').open)$('prefs').showModal()
}
$('forget').onclick=()=>{
  const b=$('forget')
  if(!b.dataset.armed){b.dataset.armed='1';b.textContent='Reset now? This can\u2019t be undone';return}
  prefs=PerchFeedback.empty();keep();render();openPrefs()
  $('prefs-status').textContent='Learned preferences were reset. Findings are back in the original order.'
}
function watchLabel(){
  $('watch').hidden=!handle
  $('watch').textContent=paused?'Resume':'Watching'
  $('watch').title=paused?'Resume automatic review':'Pause automatic review'
}
function reset(name, demo=false){
  // A new workspace keeps the worker (and its loaded scripts) but empties its file cache.
  epoch++;handle=null;busy=false;paused=false
  workspace=demo?'demo':PerchFeedback.SESSION+uid()
  cache.clear();sources=[];notes=[];active='';ideas=false;worker?.postMessage({type:'reset'})
  $('filter').selectedIndex=0;$('name').textContent=name;$('sample').hidden=!demo
  $('code').value='';$('metrics').textContent='Reading locally…'
  watchLabel();notice();render()
}
function failure(err){
  busy=false;paused=true;cache.clear();sources=[];notes=[];worker?.terminate();worker=null;render();watchLabel()
  $('metrics').textContent='Review paused'
  notice('Could not finish this review. '+err.message+' Select the project again or try pasting a smaller sample.')
}
function analyze(input,skipped=0,partial=false){
  busy=true
  const token=epoch, id=++request
  if(!worker)worker=new Worker('reviewer.js')
  worker.onerror=e=>{if(epoch===token) failure(e)}
  worker.onmessage=({data})=>{
    if(epoch!==token||data.id!==id)return
    busy=false
    sources=input
    const files=new Map(input.map(s=>[s.path,s.text.split(/\r\n?|\n/)]))
    notes=data.notes.map(n=>({...n,code:files.get(n.path)[n.line-1]}))
    const count=[...files.values()].reduce((sum,l)=>sum+l.length,0)
    $('metrics').textContent=[input.length+(input.length===1?' file':' files'),count.toLocaleString()+' lines',
      (data.elapsed<1?'<1':Math.round(data.elapsed))+' ms analysis',data.project&&data.project.resolved?data.project.resolved.toLocaleString()+(data.project.resolved===1?' import':' imports')+' linked':'',data.reused?data.reused+' unchanged':'',skipped?skipped+' skipped':''].filter(Boolean).join('  ·  ')
    const scripts=input.some(s=>/\.(?:[mc]?js|jsx|tsx?)$/i.test(s.path))
    notice(partial||data.limited?'Partial review. A scan limit was reached. Choose a smaller folder.':
      !input.length?'No supported source files could be read. See How it works for limits and exclusions.':
      scripts&&!data.tree?'The JavaScript and TypeScript parser didn\'t load, so syntax errors and code-flow checks were skipped for those files. Reload the page to try again.':'')
    render()
  }
  worker.postMessage({id,sources:input})
}
async function load(input,mode,refresh=false){
  const token=epoch
  busy=true
  try{
    const next=await PerchScope.collect(input,mode,cache)
    if(epoch!==token)return
    const unchanged=refresh && sources.length>0 && sources.length===next.sources.length &&
      next.sources.every((s,i)=>sources[i].path===s.path && sources[i].text===s.text)
    cache=next.cache
    if(unchanged){busy=false;return}
    analyze(next.sources,next.skipped,next.limited)
  } catch(e){if(epoch===token)failure(e)}
}
$('open').onclick=async()=>{
  if(!window.showDirectoryPicker){$('folder').click();return}
  try{
    const dir=await window.showDirectoryPicker({mode:'read'})
    reset(dir.name);handle=dir;watchLabel();load(dir,'watch')
    const token=epoch
    folderId(dir).then(id=>{if(epoch===token){workspace=id;render()}}).catch(()=>{})  // stays session-scoped if storage fails
  }catch(e){if(e.name!=='AbortError')$('folder').click()}
}
$('watch').onclick=()=>{paused=!paused;watchLabel();if(!paused&&!busy)load(handle,'watch',true)}
setInterval(()=>{if(handle && !paused && !busy)load(handle,'watch',true)},5000)
for(const id of ['folder','upload']){
  $(id).onchange=()=>{
    const files=Array.from($(id).files)
    $(id).value=''
    if(!files.length)return
    const folder=id==='folder'
    if(!folder && new Set(files.map(f=>f.name)).size!==files.length){
      notice('Some files share a name. Open their parent folder instead.');return
    }
    reset(folder?files[0].webkitRelativePath.split('/')[0]:(files.length===1?files[0].name:'Selected files'))
    load(files,id)
  }
}
$('paste').onclick=()=>{$('input').showModal();$('code').focus()}
$('run').onclick=()=>{
  const text=$('code').value
  if(!text.trim()||new Blob([text]).size>128000 || text.split('\n').length>12000 || text.split('\n').some(l=>l.length>1800)){
    $('code').setCustomValidity('Enter code up to 128 KB, 12,000 lines and 1,800 characters per line.')
    $('code').reportValidity();return
  }
  $('input').close();reset('Pasted code')
  analyze([{path:'snippet.'+$('language').value,text}])
}
$('code').oninput=()=>$('code').setCustomValidity('')
$('input').onclose=()=>{$('code').value='';$('code').setCustomValidity('')}
$('files').onclick=()=>$('upload').click()
$('more').onclick=()=>{$('menu').hidden=!$('menu').hidden;$('more').setAttribute('aria-expanded',!$('menu').hidden)}
document.addEventListener('click',e=>{
  if(!$('more').contains(e.target)&&!$('menu').hidden)$('more').click()
  for(const m of document.querySelectorAll('.hide-menu:not([hidden])'))if(!m.parentElement.contains(e.target)){m.hidden=true;m.previousSibling.setAttribute('aria-expanded','false')}
})
$('clear').onclick=()=>{reset('New review');$('metrics').textContent='No files selected'}
$('try').onclick=()=>{reset('Checkout demo',true);analyze(sample)}
$('issues').onclick=()=>{ideas=false;render()}
$('ideas').onclick=()=>{ideas=true;render()}
$('filter').onchange=render
$('restore').onclick=()=>{
  const ids=new Set(notes.map(mark));for(const k of [...muted])if(ids.has(k))muted.delete(k)
  persist()
  // Rules hidden in this project come back too.
  if(prefs.hiddenRules[project()]){prefs={...prefs,hiddenRules:{...prefs.hiddenRules}};delete prefs.hiddenRules[project()];keep()}
  render()
}
$('learn').onclick=()=>{$('more').click();$('prefs-status').textContent='';openPrefs()}
$('about').onclick=$('how').onclick=()=>$('info').showModal()
for(const close of document.querySelectorAll('.close'))close.onclick=()=>close.closest('dialog').close()
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!$('menu').hidden)$('more').click()
  if(e.key==='Escape')for(const m of document.querySelectorAll('.hide-menu:not([hidden])'))m.hidden=true
  if(document.querySelector('dialog[open]')||e.target.tagName==='SELECT')return
  if(e.key==='ArrowLeft')navigate(-1)
  if(e.key==='ArrowRight')navigate(1)
})
$('float').hidden=!window.documentPictureInPicture
$('float').onclick=async()=>{
  if(pip && !pip.closed){pip.close();return}
  try{
    pip=await documentPictureInPicture.requestWindow({width:420,height:575})
    const link=pip.document.createElement('link')
    link.rel='stylesheet';link.href=new URL('style.css',location.href).href
    pip.document.head.append(link)
    pip.document.body.className='float'
    pip.document.body.append(el('article'))
    pip.addEventListener('pagehide',()=>{pip=null},{once:true})
    render()
  }catch{notice('This browser could not open the floating window. You can still review here.')}
}
$('try').click()
