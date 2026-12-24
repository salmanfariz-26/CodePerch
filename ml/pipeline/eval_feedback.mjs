// Compare ways of learning from a user's feedback, on real findings and
// SIMULATED users. There is no real feedback data: this measures how fast each
// method adapts to a user whose tastes are known, not how real people behave.
//
// Findings: the engine's own findings on the real corpus (ml/data/raw),
// grouped by project; ideas (kind Feature) are left out.
// Users: each has a hidden usefulness p in [0, 1] for every rule, drawn
// independently of the finding's certainty or severity (so no strategy gets a
// head start from knowing how the truth was made). It has a population part
// per rule, a personal part, and each user dislikes or likes some kinds.
// Protocol: 15 reviews per user, each of a random project. The user reads the
// top 8 findings and gives feedback on each with probability 0.6: helpful with
// probability p, otherwise "not correct" or "intended".
// Measures, before each review's feedback: NDCG@8 with p as the gain, the mean
// p of the top 5, and safety (pinned findings, confirmed or high severity,
// pushed out of the top 8 compared with the engine's order).
//
//   node ml/pipeline/eval_feedback.mjs [--users 300]
import {readFileSync, writeFileSync, existsSync} from 'node:fs'
import {createRequire} from 'node:module'
const ROOT = new URL('../../', import.meta.url).pathname
globalThis.acorn = createRequire(import.meta.url)('../../docs/vendor/acorn.js')
for (const f of ['pairs', 'model', 'structure', 'project', 'vendor/babel-parser', 'semantic', 'engine', 'feedback']) await import('../../docs/' + f + '.js')
const F = globalThis.PerchFeedback

const args = process.argv.slice(2)
const USERS = Number(args[args.indexOf('--users') + 1]) || 300
const SESSIONS = 15, TOP = 8

// Seeded randomness.
function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
const rand = mulberry32(36)
const normal = () => { let u = 0, v = 0; while (!u) u = rand(); while (!v) v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) }
const clamp = x => Math.min(0.98, Math.max(0.02, x))

// ---- real findings, by project
const index = readFileSync(ROOT + 'ml/data/raw/index.jsonl', 'utf8').trim().split('\n').map(JSON.parse)
const byProject = new Map(), seen = new Set()
for (const r of index) {
  if (seen.has(r.file)) continue
  seen.add(r.file)
  const path = ROOT + 'ml/data/raw/files/' + r.file
  if (!existsSync(path)) continue
  const text = readFileSync(path, 'utf8')
  if (text.length > 128000) continue
  const notes = PerchEngine.review([{path: r.file + (r.lang === 'python' ? '.py' : '.java'), text}]).notes.filter(n => n.kind !== 'Feature')
  if (!byProject.has(r.project)) byProject.set(r.project, [])
  byProject.get(r.project).push(...notes)
}
const projects = [...byProject.values()].filter(list => list.length >= 6).map(list => list.slice(0, 60))
const allRules = new Map()
for (const list of projects) for (const n of list) allRules.set(n.rule || n.title, n)

// ---- strategies: each scores a finding from feedback so far; pinned findings keep their exact slots
const ruleOf = n => n.rule || n.title
function order(list, scoreOf) {
  const free = list.map((n, i) => ({n, i})).filter(x => !F.exempt(x.n)).map(x => ({...x, s: scoreOf(x.n)})).sort((a, b) => b.s - a.s || a.i - b.i)
  let k = 0
  return list.map(n => F.exempt(n) ? n : free[k++].n)
}
const strategies = {
  'engine order (baseline)': () => ({rank: list => list, learn() {}}),
  'vote ratio per rule': () => {
    const c = new Map()
    return {rank: list => order(list, n => { const v = c.get(ruleOf(n)); return v ? (v.up + 1) / (v.up + v.down + 2) : 0.5 }),
      learn(n, y) { const v = c.get(ruleOf(n)) || {up: 0, down: 0}; if (y > 0) v.up += y; else v.down -= y; c.set(ruleOf(n), v) }}
  },
  'Beta posterior per rule': () => {
    const c = new Map()
    return {rank: list => order(list, n => { const v = c.get(ruleOf(n)) || {up: 0, down: 0}; return (F.prior(n) * 4 + v.up) / (4 + v.up + v.down) }),
      learn(n, y) { const v = c.get(ruleOf(n)) || {up: 0, down: 0}; if (y > 0) v.up += y; else v.down -= y; c.set(ruleOf(n), v) }}
  },
  'Beta posterior, rule + kind (shipped, docs/feedback.js)': () => {
    let state = F.empty(), t = Date.UTC(2027, 0, 1)
    return {rank: list => F.apply(state, list, 'p', t).notes.map(n => n),
      learn(n, y, verdict) { t += 36e5; state = F.record(state, n, verdict, t) }}
  },
  'Thompson sampling, rule + kind': () => {
    const c = new Map(), k = new Map()
    const beta = (a, b) => { const g = x => { let s = 0; for (let i = 0; i < Math.round(x * 4) + 1; i++) s -= Math.log(rand() || 1e-9); return s / 4 }; const x = g(a), z = g(b); return x / (x + z) }
    return {rank: list => order(list, n => { const r = c.get(ruleOf(n)) || {up: 0, down: 0}, q = k.get(n.kind) || {up: 0, down: 0}
        return beta(F.prior(n) * 4 + r.up + 0.5 * q.up, (1 - F.prior(n)) * 4 + r.down + 0.5 * q.down) }),
      learn(n, y) { for (const [m, key] of [[c, ruleOf(n)], [k, n.kind]]) { const v = m.get(key) || {up: 0, down: 0}; if (y > 0) v.up += y; else v.down -= y; m.set(key, v) } }}
  },
  'online logistic regression': () => {
    const w = new Map(), lr = 0.4, l2 = 0.01
    const feats = n => ['r:' + ruleOf(n), 'k:' + n.kind, 'c:' + n.certainty, 's:' + n.severity]
    const logit = p => Math.log(p / (1 - p))
    const predict = n => 1 / (1 + Math.exp(-(logit(F.prior(n)) + feats(n).reduce((s, f) => s + (w.get(f) || 0), 0))))
    return {rank: list => order(list, predict),
      learn(n, y) { const target = y > 0 ? 1 : y < -0.75 ? 0 : 0.25, g = predict(n) - target; for (const f of feats(n)) { const v = w.get(f) || 0; w.set(f, v - lr * (g + l2 * v)) } }}
  },
}

// ---- simulated users (the same users for every strategy)
const ruleBase = new Map([...allRules].map(([r]) => [r, clamp(0.55 + 0.2 * normal())]))
const kinds = [...new Set([...allRules.values()].map(n => n.kind))]
const users = Array.from({length: USERS}, () => {
  const taste = new Map(kinds.map(k => { const x = rand(); return [k, x < 0.25 ? 'dislike' : x < 0.4 ? 'like' : 'neutral'] }))
  const p = new Map([...ruleBase].map(([r, q]) => {
    const kind = allRules.get(r).kind, t = taste.get(kind)
    let v = q + 0.1 * normal()
    if (t === 'dislike') v *= 0.35; else if (t === 'like') v += (1 - v) * 0.5
    return [r, F.exempt(allRules.get(r)) ? 0.97 : clamp(v)]
  }))
  const plan = Array.from({length: SESSIONS}, () => Math.floor(rand() * projects.length))
  const draws = Array.from({length: SESSIONS * TOP * 2}, () => [rand(), rand(), rand()])
  return {p, plan, draws}
})

const dcg = gains => gains.reduce((s, g, i) => s + g / Math.log2(i + 2), 0)
const results = {}, perUser = {}
for (const [name, make] of Object.entries(strategies)) {
  const ndcg = Array.from({length: SESSIONS}, () => []), p5 = Array.from({length: SESSIONS}, () => []), unsafe = [0, 0]
  for (const u of users) {
    const s = make()
    let d = 0
    u.plan.forEach((pi, si) => {
      const list = projects[pi], ranked = s.rank(list)
      const gains = ranked.map(n => u.p.get(ruleOf(n)))
      const ideal = [...gains].sort((a, b) => b - a)
      ndcg[si].push(dcg(gains.slice(0, TOP)) / (dcg(ideal.slice(0, TOP)) || 1))
      p5[si].push(gains.slice(0, 5).reduce((a, b) => a + b, 0) / Math.min(5, gains.length))
      // safety: important findings that the engine shows in its top 8 must stay there
      const top = new Set(ranked.slice(0, TOP))
      for (const n of list.slice(0, TOP)) if (F.exempt(n)) { unsafe[1]++; if (!top.has(n)) unsafe[0]++ }
      for (const n of ranked.slice(0, TOP)) {
        const [a, b, c] = u.draws[d++ % u.draws.length]
        if (a > 0.6 || F.exempt(n)) continue
        const helpful = b < u.p.get(ruleOf(n))
        const verdict = helpful ? 'helpful' : c < 0.7 ? 'incorrect' : 'intentional'
        s.learn(n, helpful ? 1 : verdict === 'incorrect' ? -1 : -0.5, verdict)
      }
    })
  }
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length
  const ci = a => { const m = mean(a), sd = Math.sqrt(mean(a.map(x => (x - m) ** 2))); return 1.96 * sd / Math.sqrt(a.length) }
  const later = users.map((_, ui) => mean(ndcg.slice(1).map(col => col[ui])))
  perUser[name] = later
  results[name] = {
    ndcg_first_review: +mean(ndcg[0]).toFixed(4), ndcg_review_5: +mean(ndcg[4]).toFixed(4), ndcg_review_15: +mean(ndcg[14]).toFixed(4),
    ndcg_reviews_2_to_15: +mean(later).toFixed(4), ndcg_reviews_2_to_15_ci95: +ci(later).toFixed(4),
    top5_usefulness_reviews_2_to_15: +mean(p5.slice(1).flat()).toFixed(4),
    important_pushed_out_of_top8: unsafe[0] + ' of ' + unsafe[1],
  }
  console.error(name.padEnd(58), JSON.stringify(results[name]))
}
// Paired differences against the shipped method (same users, same draws).
const SHIPPED = 'Beta posterior, rule + kind (shipped, docs/feedback.js)'
const paired = {}
for (const name of Object.keys(perUser)) if (name !== SHIPPED) {
  const d = perUser[SHIPPED].map((x, i) => x - perUser[name][i]), m = d.reduce((a, b) => a + b, 0) / d.length
  const sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (d.length - 1))
  paired['shipped minus ' + name] = {mean: +m.toFixed(4), ci95: +(1.96 * sd / Math.sqrt(d.length)).toFixed(4), users_better: d.filter(x => x > 1e-9).length, users_worse: d.filter(x => x < -1e-9).length}
}
const out = {about: 'Simulated users on real findings; see the header of ml/pipeline/eval_feedback.mjs. Not real feedback data.',
  users: USERS, reviews_per_user: SESSIONS, top: TOP, projects: projects.length, findings: projects.reduce((s, l) => s + l.length, 0), rules: allRules.size, results, paired_ndcg_reviews_2_to_15: paired}
writeFileSync(ROOT + 'ml/results/feedback.json', JSON.stringify(out, null, 1))
console.log(JSON.stringify(out, null, 1))
