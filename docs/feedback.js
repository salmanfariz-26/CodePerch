// Local feedback learning. Everything stays on the device: the state holds
// rule names, counts, timestamps and fingerprint hashes, never source code,
// file contents or paths.
//
// Model: for each rule, a Beta distribution over "this rule's findings are
// useful to me", starting from the same neutral prior for every rule, so with
// no feedback every score ties and the engine's order is kept exactly. A rule with little
// feedback borrows from its kind (Cleanup, Performance...), so one "not
// correct" on a cleanup rule says a little about other cleanup rules.
// Ranking uses the posterior mean. Chosen over raw ratios, Thompson sampling
// and online logistic regression by ml/pipeline/eval_feedback.mjs.
//
// Guarantees: confirmed findings, syntax errors and high-severity findings are
// pinned (never moved, never hidden, never learned from);
// old feedback fades (half-life 120 days) so nothing is suppressed for good.
globalThis.PerchFeedback = (() => {
  const VERSION = 1
  const HALF_LIFE_DAYS = 120
  const STRENGTH = 4         // weight of the prior, in votes
  const KIND_WEIGHT = 0.5    // how much a kind's votes count for its other rules
  const DEMOTE_BELOW = 0.3   // posterior mean under which a finding is marked lower priority
  const VERDICTS = {helpful: 1, incorrect: -1, intentional: -0.5}

  const empty = () => ({version: VERSION, rules: {}, kinds: {}, hiddenRules: {}, hiddenFindings: {}, votes: {}, updated: 0})
  function load(json) {
    try {
      const s = typeof json === 'string' ? JSON.parse(json) : json
      if (s && s.version === VERSION) return {...empty(), ...s}
    } catch {}
    return empty()
  }
  const save = state => JSON.stringify(state)

  const exempt = n => n.certainty === 'confirmed' || n.kind === 'Error' || n.severity === 'high'
  const ruleOf = n => n.rule || n.title
  const prior = () => 0.5
  const decay = (count, at, now) => count * Math.pow(0.5, Math.max(0, now - at) / (HALF_LIFE_DAYS * 864e5))
  function counts(table, key, now) {
    const c = table[key]
    return c ? {up: decay(c.up, c.at, now), down: decay(c.down, c.at, now)} : {up: 0, down: 0}
  }

  // Posterior mean usefulness of a finding for this user.
  function score(state, n, now = Date.now()) {
    const r = counts(state.rules, ruleOf(n), now), k = counts(state.kinds, n.kind, now)
    const m = prior(n), up = r.up + KIND_WEIGHT * k.up, down = r.down + KIND_WEIGHT * k.down
    return (m * STRENGTH + up) / (STRENGTH + up + down)
  }

  function bump(table, key, delta, now) {
    const c = counts(table, key, now)
    if (delta > 0) c.up += delta; else c.down -= delta
    table[key] = {up: Math.round(c.up * 1000) / 1000, down: Math.round(c.down * 1000) / 1000, at: now}
  }

  // Record one verdict on one finding. A later verdict on the same finding
  // replaces the earlier one, so changing your mind does not count twice.
  function record(state, n, verdict, now = Date.now()) {
    const s = load(state)
    const id = n.fingerprint || ruleOf(n) + ':' + n.line
    const before = s.votes[id]
    if (before && VERDICTS[before.v] !== undefined && !exempt(n)) {
      unbump(s.rules, ruleOf(n), VERDICTS[before.v], now)
      unbump(s.kinds, n.kind, VERDICTS[before.v], now)
    }
    if (verdict === null) delete s.votes[id]
    else if (VERDICTS[verdict] !== undefined) {
      if (!exempt(n)) { bump(s.rules, ruleOf(n), VERDICTS[verdict], now); bump(s.kinds, n.kind, VERDICTS[verdict], now) }
      s.votes[id] = {v: verdict, at: now, r: ruleOf(n)}
    }
    // Keep the vote list bounded.
    const ids = Object.keys(s.votes)
    if (ids.length > 3000) for (const old of ids.sort((a, b) => s.votes[a].at - s.votes[b].at).slice(0, ids.length - 3000)) delete s.votes[old]
    s.updated = now
    return s
  }
  // Takes back an earlier vote of size `delta`.
  function unbump(table, key, delta, now) {
    const c = counts(table, key, now)
    if (delta > 0) c.up = Math.max(0, c.up - delta); else c.down = Math.max(0, c.down + delta)
    table[key] = {up: Math.round(c.up * 1000) / 1000, down: Math.round(c.down * 1000) / 1000, at: now}
  }

  function verdictOf(state, n) { const v = state.votes[n.fingerprint || ruleOf(n) + ':' + n.line]; return v ? v.v : null }

  function hideRule(state, project, rule, hidden = true, now = Date.now()) {
    const s = load(state)
    const list = new Set(s.hiddenRules[project] || [])
    if (hidden) list.add(rule); else list.delete(rule)
    if (list.size) s.hiddenRules[project] = [...list]; else delete s.hiddenRules[project]
    s.updated = now
    return s
  }

  // Order findings for this user. Returns {notes, hidden}: notes carry
  // `personal` {score, moved, demoted, reason} when feedback changed anything.
  function apply(state, notes, project, now = Date.now()) {
    const s = load(state)
    const hiddenRules = new Set(s.hiddenRules[project] || [])
    const kept = [], hidden = []
    for (const n of notes) {
      if (hiddenRules.has(ruleOf(n)) && !exempt(n)) hidden.push(n)
      else kept.push(n)
    }
    // Pinned findings stay in exactly the slot the engine gave them; the other
    // slots are refilled by posterior mean, ties keeping the engine's order.
    const free = kept.map((n, i) => ({n, i, s: exempt(n) ? null : score(s, n, now)})).filter(x => x.s !== null)
    const ranked = [...free].sort((a, b) => b.s - a.s || a.i - b.i)
    let next = 0
    const placed = kept.map(n => exempt(n) ? {n, s: null} : ranked[next++])
    const out = placed.map(({n, s: sc}) => {
      const p = prior(n)
      if (sc === null || Math.abs(sc - p) < 0.02) return n
      const r = counts(s.rules, ruleOf(n), now), own = r.up + r.down > 0.01
      const demoted = sc < DEMOTE_BELOW, way = sc > p ? 'higher' : 'lower'
      const why = own
        ? 'Ranked ' + way + ' because of your feedback on findings from this rule.'
        : 'Ranked ' + way + ' because of your feedback on other ' + n.kind.toLowerCase() + ' findings.'
      return {...n, personal: {score: Math.round(sc * 100) / 100, moved: sc > p ? 'up' : 'down', demoted, reason: why}}
    })
    return {notes: out, hidden}
  }

  function summary(state, now = Date.now()) {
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

  return {load, save, empty, record, verdictOf, hideRule, apply, score, prior, summary, exempt, VERSION, HALF_LIFE_DAYS}
})()
