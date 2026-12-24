// Local feedback learning. Everything stays on the device: the state holds
// rule and kind names, verdicts, timestamps and fingerprint hashes, never
// source code, file contents or paths.
//
// Model: for each rule, a Beta distribution over "this rule's findings are
// useful to me", starting from the same neutral prior for every rule, so with
// no feedback every score ties and the engine's order is kept exactly. Votes
// on other rules of the same kind (Cleanup, Performance...) count at half
// weight. Each vote fades from its own timestamp (half-life 120 days). Ranking
// uses the posterior mean. Chosen over raw ratios, Thompson sampling and online
// logistic regression by ml/pipeline/eval_feedback.mjs.
//
// The stored votes are the only source of truth: rule and kind weights are
// recomputed from them, so changing or undoing a vote removes exactly what it
// contributed, however long ago it was given.
//
// Guarantees: confirmed findings, syntax errors and high-severity findings are
// pinned (never moved, never hidden, never learned from). Hidden rules belong
// to one project; projects whose id starts with "session:" are never saved.
globalThis.PerchFeedback = (() => {
  const VERSION = 2
  const HALF_LIFE_DAYS = 120
  const STRENGTH = 4         // weight of the prior, in votes
  const KIND_WEIGHT = 0.5    // how much a kind's votes count for its other rules
  const DEMOTE_BELOW = 0.3   // posterior mean under which a finding is marked lower priority
  const MAX_VOTES = 3000
  const VERDICTS = {helpful: 1, incorrect: -1, intentional: -0.5}
  const SESSION = 'session:'

  const empty = () => ({version: VERSION, hiddenRules: {}, votes: {}, updated: 0})
  // Storage can hold anything (an edited value, another version's shape): keep only well-formed entries,
  // so one bad value can't break ranking or make scores NaN.
  function clean(s) {
    const out = empty()
    if (s.votes && typeof s.votes === 'object' && !Array.isArray(s.votes))
      for (const [id, v] of Object.entries(s.votes))
        if (v && typeof v === 'object' && VERDICTS[v.v] !== undefined && typeof v.r === 'string' && Number.isFinite(v.at))
          out.votes[id] = {v: v.v, at: v.at, r: v.r, k: typeof v.k === 'string' ? v.k : null, x: v.x === true}
    if (s.hiddenRules && typeof s.hiddenRules === 'object' && !Array.isArray(s.hiddenRules))
      for (const [project, rules] of Object.entries(s.hiddenRules))
        if (Array.isArray(rules)) { const list = rules.filter(r => typeof r === 'string'); if (list.length) out.hiddenRules[project] = list }
    out.updated = Number.isFinite(s.updated) ? s.updated : 0
    return out
  }
  function load(json) {
    try {
      const s = typeof json === 'string' ? JSON.parse(json) : json
      if (s && s.version === VERSION) return clean(s)
      // 3.6 drafts kept running totals; their votes are kept, counting only for rules that had learned.
      if (s && s.version === 1 && s.votes) {
        const votes = {}
        for (const [id, v] of Object.entries(s.votes)) if (v && v.r && VERDICTS[v.v] !== undefined)
          votes[id] = {v: v.v, at: v.at, r: v.r, k: null, x: !(s.rules && s.rules[v.r])}
        return {...empty(), hiddenRules: {...s.hiddenRules}, votes, updated: s.updated || 0}
      }
    } catch {}
    return empty()
  }
  // For storage: session-scoped projects stay in memory only.
  function save(state) {
    const hiddenRules = {}
    for (const [p, rules] of Object.entries(state.hiddenRules || {})) if (!p.startsWith(SESSION)) hiddenRules[p] = rules
    return JSON.stringify({...state, hiddenRules})
  }

  const exempt = n => n.certainty === 'confirmed' || n.kind === 'Error' || n.severity === 'high'
  const ruleOf = n => n.rule || n.title
  const idOf = n => n.fingerprint || ruleOf(n) + ':' + n.line
  const prior = () => 0.5
  const fade = (at, now) => Math.pow(0.5, Math.max(0, now - at) / (HALF_LIFE_DAYS * 864e5))

  // Faded up/down weight per rule and per kind, from the votes alone.
  function weights(state, now) {
    const rules = new Map(), kinds = new Map()
    const add = (m, key, d, f) => { if (key == null) return; const c = m.get(key) || {up: 0, down: 0}; if (d > 0) c.up += d * f; else c.down -= d * f; m.set(key, c) }
    for (const v of Object.values(state.votes)) {
      if (v.x || VERDICTS[v.v] === undefined) continue
      const f = fade(v.at, now)
      add(rules, v.r, VERDICTS[v.v], f); add(kinds, v.k, VERDICTS[v.v], f)
    }
    return {rules, kinds}
  }
  function scoreWith(w, n) {
    const r = w.rules.get(ruleOf(n)) || {up: 0, down: 0}, k = w.kinds.get(n.kind) || {up: 0, down: 0}
    const up = r.up + KIND_WEIGHT * k.up, down = r.down + KIND_WEIGHT * k.down
    return (prior(n) * STRENGTH + up) / (STRENGTH + up + down)
  }
  // Posterior mean usefulness of a finding for this user.
  const score = (state, n, now = Date.now()) => scoreWith(weights(load(state), now), n)

  // Record one verdict on one finding; null takes it back. A new verdict
  // replaces the earlier one, so changing your mind never counts twice.
  function record(state, n, verdict, now = Date.now()) {
    const s = load(state), id = idOf(n)
    delete s.votes[id]
    if (verdict !== null && VERDICTS[verdict] !== undefined) s.votes[id] = {v: verdict, at: now, r: ruleOf(n), k: n.kind ?? null, x: exempt(n)}
    const ids = Object.keys(s.votes)
    if (ids.length > MAX_VOTES) for (const old of ids.sort((a, b) => s.votes[a].at - s.votes[b].at).slice(0, ids.length - MAX_VOTES)) delete s.votes[old]
    s.updated = now
    return s
  }
  function verdictOf(state, n) { const v = load(state).votes[idOf(n)]; return v ? v.v : null }

  function hideRule(state, project, rule, hidden = true, now = Date.now()) {
    const s = load(state)
    const list = new Set(s.hiddenRules[project] || [])
    if (hidden) list.add(rule); else list.delete(rule)
    if (list.size) s.hiddenRules[project] = [...list]; else delete s.hiddenRules[project]
    s.updated = now
    return s
  }

  // Order findings for this user: {notes, hidden}. Pinned findings stay in the
  // slot the engine gave them; the other slots are refilled by posterior mean,
  // ties keeping the engine's order. Rules hidden in this project are left
  // out unless pinned.
  function apply(state, notes, project, now = Date.now()) {
    const s = load(state), w = weights(s, now)
    const hiddenRules = new Set(s.hiddenRules[project] || [])
    const kept = [], hidden = []
    for (const n of notes) (hiddenRules.has(ruleOf(n)) && !exempt(n) ? hidden : kept).push(n)
    const ranked = kept.map((n, i) => ({n, i})).filter(x => !exempt(x.n)).map(x => ({...x, s: scoreWith(w, x.n)}))
      .sort((a, b) => b.s - a.s || a.i - b.i)
    let next = 0
    return {notes: kept.map(n => exempt(n) ? n : ranked[next++].n), hidden}
  }

  // Why each shown finding is where it is. `base` is the engine's order of the
  // findings being shown, `ranked` the same findings in their final order (both
  // after filters and hidden rules). Movement is read from positions only: a
  // finding is "higher" only if it moved up, "lower" only if it moved down.
  function explain(state, base, ranked, now = Date.now(), keyOf = n => n.key ?? n) {
    const s = load(state), w = weights(s, now)
    const from = new Map(base.map((n, i) => [keyOf(n), i]))
    return ranked.map((n, i) => {
      const was = from.get(keyOf(n))
      if (exempt(n) || was === undefined || was === i) return {moved: null, reason: null, demoted: false}
      const moved = i < was ? 'up' : 'down', sc = scoreWith(w, n)
      const own = w.rules.get(ruleOf(n)), kind = w.kinds.get(n.kind)
      const net = c => c ? c.up - c.down : 0
      // Did this finding's own score move the same way, and from which feedback?
      const pushed = moved === 'up' ? sc > prior(n) + 1e-9 : sc < prior(n) - 1e-9
      let reason
      if (pushed && Math.abs(net(own)) > 1e-9 && Math.sign(net(own)) === (moved === 'up' ? 1 : -1))
        reason = 'Ranked ' + (moved === 'up' ? 'higher' : 'lower') + ' because of your feedback on findings from this rule.'
      else if (pushed && kind)
        reason = 'Ranked ' + (moved === 'up' ? 'higher' : 'lower') + ' because of your feedback on other ' + String(n.kind).toLowerCase() + ' findings.'
      else reason = moved === 'up'
        ? 'Moved up because findings above it were ranked lower after your feedback.'
        : 'Moved down because findings you rated higher now come first.'
      return {moved, reason, demoted: moved === 'down' && sc < DEMOTE_BELOW}
    })
  }

  function summary(state) {
    const s = load(state)
    // What the person did, as whole counts per rule (the ranking itself uses faded weights).
    const by = new Map()
    for (const v of Object.values(s.votes)) {
      if (!v.r) continue
      const row = by.get(v.r) || {rule: v.r, helpful: 0, incorrect: 0, intentional: 0}
      if (row[v.v] !== undefined) row[v.v]++
      by.set(v.r, row)
    }
    const total = r => r.helpful + r.incorrect + r.intentional
    const rules = [...by.values()].filter(total).sort((a, b) => total(b) - total(a))
    return {rules, hiddenRules: s.hiddenRules, votes: Object.keys(s.votes).length}
  }

  return {load, save, empty, record, verdictOf, hideRule, apply, explain, score, prior, summary, exempt, VERSION, HALF_LIFE_DAYS, SESSION}
})()
