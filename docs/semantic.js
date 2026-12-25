// Semantic checks on a real syntax tree. JavaScript, TypeScript, JSX and TSX are
// parsed with @babel/parser (docs/vendor/babel-parser.js); nothing is run.
// From the tree come scopes (every name resolved to its declaration), statement
// reachability, constant values, function facts (async, returns a value) and
// straight-line data flow. Python gets unreachable-statement checks from its
// block structure. Each rule here was checked against an independent tool (the
// TypeScript compiler or Python's ast) or by reading real findings; see
// ml/pipeline/eval_semantic.mjs and ml/BENCHMARKS.md.
globalThis.PerchSemantic = (() => {
  const SKIP_KEYS = new Set(['loc', 'start', 'end', 'extra', 'range', 'leadingComments', 'trailingComments', 'innerComments', 'comments', 'errors', 'tokens'])
  const FUNCTION = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod|ClassPrivateMethod)$/
  const TYPE_ONLY = /^(TSTypeAnnotation|TSTypeParameterDeclaration|TSTypeParameterInstantiation|TSInterfaceDeclaration|TSTypeAliasDeclaration|TSDeclareFunction|TSDeclareMethod|TSModuleDeclaration|TSAbstractMethodDefinition|TSIndexSignature|TSEnumDeclaration|TSImportEqualsDeclaration|TSExportAssignment|TSNamespaceExportDeclaration|TSInterfaceBody|TSTypeReference)$/

  // ---- parsing
  // One parse per file version: the syntax check and the semantic checks share it.
  let last = {text: null, ext: null, result: null}
  function parse(text, ext) {
    if (last.text === text && last.ext === ext) return last.result
    const result = parseNow(text, ext)
    last = {text, ext, result}
    return result
  }
  function parseNow(text, ext) {
    const babel = globalThis.babelParser
    if (!babel) return null
    const plugins = ext === 'ts' || ext === 'mts' || ext === 'cts' ? ['typescript'] : ext === 'tsx' ? ['typescript', 'jsx'] : ['jsx']
    const options = {sourceType: 'module', plugins, errorRecovery: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true,
      allowImportExportEverywhere: true, allowUndeclaredExports: true, allowNewTargetOutsideFunction: true, allowSuperOutsideMethod: true, attachComment: false}
    try {
      const ast = babel.parse(text, options)
      // A module-only complaint (with, octal literals, reserved words in strict mode) in a file that
      // parses cleanly as a script: it is a script.
      if (ast.errors && ast.errors.length && ext !== 'ts' && ext !== 'tsx' && ext !== 'mts' && ext !== 'cts') {
        try { const s = babel.parse(text, {...options, sourceType: 'script'}); if (!s.errors || !s.errors.length) return {ast: s, errors: []} } catch {}
      }
      return {ast, errors: ast.errors || []}
    } catch (e) {
      // CommonJS files with "use strict" quirks or with-statements parse as scripts.
      if (ext !== 'ts' && ext !== 'tsx') {
        try { const ast = babel.parse(text, {...options, sourceType: 'script'}); return {ast, errors: ast.errors || []} } catch {}
      }
      return {ast: null, errors: [e]}
    }
  }
  // The first real syntax error, or null. Babel's recoverable "errors" include a
  // few checks that only TypeScript's type checker makes; those are left out.
  const NOT_SYNTAX = /^(TSDuplicateModifier|DuplicateExport|ModuleExportUndefined|ExportBindingIsString|UnsupportedMetaProperty|ImportOutsideModule|ConstructorClassPrivateField)$/
  function syntaxError(text, ext) {
    const r = parse(text, ext)
    if (!r) return null
    const e = r.errors.find(x => !NOT_SYNTAX.test(x.reasonCode || ''))
    if (!e) return null
    const line = e.loc ? e.loc.line : 1
    const message = String(e.message || 'Unexpected token').replace(/\s*\(\d+:\d+\)\s*$/, '')
    return {line, message, code: e.reasonCode || ''}
  }

  // ---- a small generic walker over babel nodes
  function children(node) {
    const out = []
    for (const key in node) {
      if (SKIP_KEYS.has(key)) continue
      const v = node[key]
      if (Array.isArray(v)) { for (const x of v) if (x && typeof x.type === 'string') out.push([key, x]) }
      else if (v && typeof v.type === 'string') out.push([key, v])
    }
    return out
  }

  // ---- scopes
  function Scope(kind, parent, node) {
    return {kind, parent, node, names: new Map(), fn: kind === 'function' || kind === 'program' ? null : parent && (parent.fn || parent)}
  }
  const fnOf = s => s.kind === 'function' || s.kind === 'program' ? s : s.fn

  function analyzeTree(ast) {
    const decls = [], refs = []
    const root = Scope('program', null, ast)
    const scopeOfNode = new Map()
    const declare = (scope, name, info) => {
      const d = {name, scope, writes: 0, reads: 0, captured: false, refs: [], ...info}
      if (!scope.names.has(name)) scope.names.set(name, d)
      else { const old = scope.names.get(name); old.redeclared = true; return old }
      decls.push(d)
      return d
    }
    const hoistTarget = s => fnOf(s)
    function patternNames(p, out = []) {
      if (!p) return out
      if (p.type === 'Identifier') out.push(p)
      else if (p.type === 'ObjectPattern') for (const q of p.properties) patternNames(q.type === 'RestElement' ? q.argument : q.value, out)
      else if (p.type === 'ArrayPattern') for (const q of p.elements) patternNames(q, out)
      else if (p.type === 'AssignmentPattern') patternNames(p.left, out)
      else if (p.type === 'RestElement') patternNames(p.argument, out)
      else if (p.type === 'TSParameterProperty') patternNames(p.parameter, out)
      return out
    }
    // Pass 1: create scopes and declarations.
    function build(node, scope) {
      let inner = scope
      const t = node.type
      if (FUNCTION.test(t)) {
        inner = Scope('function', scope, node)
        if (t === 'FunctionExpression' && node.id) declare(inner, node.id.name, {kind: 'function', node})
        for (const p of node.params) for (const id of patternNames(p)) declare(inner, id.name, {kind: 'param', node: id})
        if (t === 'FunctionDeclaration' && node.id) declare(scope.kind === 'block' ? scope : hoistTarget(scope), node.id.name, {kind: 'function', node})
      } else if (t === 'BlockStatement' || t === 'StaticBlock' || t === 'SwitchStatement' || /^For(In|Of)?Statement$/.test(t)) {
        // A function body block shares the function's scope.
        const parentFn = scope.node && FUNCTION.test(scope.node.type) && scope.node.body === node
        if (!parentFn) inner = Scope('block', scope, node)
      } else if (t === 'CatchClause') {
        inner = Scope('block', scope, node)
        for (const id of patternNames(node.param)) declare(inner, id.name, {kind: 'catch', node: id})
      } else if (t === 'ClassDeclaration' && node.id) {
        declare(scope, node.id.name, {kind: 'class', node})
      } else if (t === 'VariableDeclaration') {
        const target = node.kind === 'var' ? hoistTarget(scope) : scope
        for (const d of node.declarations) for (const id of patternNames(d.id))
          declare(target, id.name, {kind: node.kind, node: id, init: d.id === id ? d.init : null, declarator: d})
      } else if (t === 'ImportDeclaration') {
        if (node.importKind !== 'type') for (const sp of node.specifiers)
          if (sp.importKind !== 'type') declare(root, sp.local.name, {kind: 'import', node: sp, source: node.source.value,
            imported: sp.type === 'ImportDefaultSpecifier' ? 'default' : sp.type === 'ImportNamespaceSpecifier' ? '*' : (sp.imported.name || sp.imported.value)})
      } else if (t === 'TSEnumDeclaration' && node.id) {
        declare(scope, node.id.name, {kind: 'enum', node})
      } else if (t === 'TSImportEqualsDeclaration' && node.id) {
        declare(scope, node.id.name, {kind: 'import', node, source: null, imported: '*'})
      }
      scopeOfNode.set(node, inner)
      if (TYPE_ONLY.test(t) && t !== 'TSEnumDeclaration') return
      for (const [, c] of children(node)) build(c, inner)
    }
    build(ast, root)
    const lookup = (scope, name) => { for (let s = scope; s; s = s.parent) { const d = s.names.get(name); if (d) return d } return null }

    // Pass 2: references, with the enclosing scope of each.
    function isReference(node, parent, key) {
      if (!parent) return true
      const pt = parent.type
      if ((pt === 'MemberExpression' || pt === 'OptionalMemberExpression') && key === 'property' && !parent.computed) return false
      if ((pt === 'ObjectProperty' || pt === 'ObjectMethod' || pt === 'ClassProperty' || pt === 'ClassMethod' || pt === 'ClassPrivateProperty' || pt === 'ClassAccessorProperty' || pt === 'TSPropertySignature') && key === 'key' && !parent.computed) return false
      if (pt === 'ObjectProperty' && key === 'value' && parent.shorthand && parent.value === node) return true
      if ((pt === 'LabeledStatement' || pt === 'BreakStatement' || pt === 'ContinueStatement') && key === 'label') return false
      if ((pt === 'ImportSpecifier' || pt === 'ImportDefaultSpecifier' || pt === 'ImportNamespaceSpecifier')) return false
      if (pt === 'ExportSpecifier' && key === 'exported') return false
      if (FUNCTION.test(pt) && (key === 'id' || key === 'params')) return false
      if ((pt === 'ClassDeclaration' || pt === 'ClassExpression') && key === 'id') return false
      if (pt === 'VariableDeclarator' && key === 'id') return false
      if (pt === 'CatchClause' && key === 'param') return false
      if (pt === 'MetaProperty') return false
      if (pt === 'TSEnumMember' && key === 'id') return false
      if (pt === 'TSEnumDeclaration' && key === 'id') return false
      if (pt === 'TSQualifiedName') return false
      return true
    }
    function patternIn(node, parent, key) {
      // Identifiers inside a declaration pattern (not defaults) are declarations, not reads.
      return (parent && (parent.type === 'ObjectProperty' && key === 'value' || parent.type === 'ArrayPattern' || parent.type === 'RestElement' ||
        parent.type === 'AssignmentPattern' && key === 'left'))
    }
    const parents = new Map(), refOf = new Map()
    function visit(node, parent, key, scope, inDeclPattern, inWrite) {
      parents.set(node, parent)
      const s = scopeOfNode.get(node) || scope
      const t = node.type
      if (TYPE_ONLY.test(t) && t !== 'TSEnumDeclaration') return
      if (t === 'Identifier' && !inDeclPattern && isReference(node, parent, key)) {
        const d = lookup(scope, node.name)
        const ref = {node, scope, decl: d, write: !!inWrite}
        refs.push(ref); refOf.set(node, ref)
        if (d) {
          d.refs.push(ref)
          if (inWrite) d.writes++; else d.reads++
          if (fnOf(scope) !== fnOf(d.scope)) d.captured = true
          if (inWrite === 'update') d.reads++
        }
        return
      }
      for (const [k, c] of children(node)) {
        let decl = inDeclPattern, write = false
        if ((t === 'VariableDeclarator' && k === 'id') || (FUNCTION.test(t) && k === 'params') || (t === 'CatchClause' && k === 'param')) decl = true
        else if (decl && !(patternIn(c, node, k) || c.type === 'ObjectPattern' || c.type === 'ArrayPattern' || (c.type === 'Identifier' && (node.type === 'VariableDeclarator' || FUNCTION.test(t) || t === 'CatchClause' || patternIn(c, node, k))))) decl = false
        if (t === 'AssignmentExpression' && k === 'left') write = node.operator === '=' ? true : 'update'
        if (t === 'UpdateExpression' && k === 'argument') write = 'update'
        if ((t === 'ForInStatement' || t === 'ForOfStatement') && k === 'left' && c.type !== 'VariableDeclaration') write = true
        if (decl && c.type === 'AssignmentPattern') { visit(c.left, c, 'left', s, true, false); parents.set(c, node); visit(c.right, c, 'right', s, false, false); continue }
        if (decl && c.type === 'ObjectProperty' && c.computed) visit(c.key, c, 'key', s, false, false)
        if (write && (c.type === 'ObjectPattern' || c.type === 'ArrayPattern')) { writePattern(c, node, k, s, write); continue }
        visit(c, node, k, s, decl, write)
      }
    }
    function writePattern(p, parent, key, scope, mode) {
      parents.set(p, parent)
      if (p.type === 'Identifier') return visit(p, parent, key, scope, false, mode)
      if (p.type === 'ObjectPattern') for (const q of p.properties) { if (q.type === 'RestElement') writePattern(q.argument, q, 'argument', scope, mode); else { if (q.computed) visit(q.key, q, 'key', scope, false, false); writePattern(q.value, q, 'value', scope, mode) } }
      else if (p.type === 'ArrayPattern') { for (const q of p.elements) if (q) writePattern(q, p, 'elements', scope, mode) }
      else if (p.type === 'AssignmentPattern') { writePattern(p.left, p, 'left', scope, mode); visit(p.right, p, 'right', scope, false, false) }
      else if (p.type === 'RestElement') writePattern(p.argument, p, 'argument', scope, mode)
      else visit(p, parent, key, scope, false, false)  // a member target: obj.x = ...
    }
    visit(ast, null, null, root, false, false)
    const declOf = new Map(decls.map(d => [d.node, d]))
    return {root, decls, refs, refOf, declOf, lookup, parents, scopeOfNode}
  }

  // ---- control flow: does a statement complete normally?
  // Returns true when control can reach the statement after it.
  function breaksOut(node, label) {
    // Is there a break that leaves this statement (unlabelled at this level, or with its label)?
    let found = false
    ;(function walk(n, depth) {
      if (found || !n || typeof n.type !== 'string') return
      if (FUNCTION.test(n.type) || n.type === 'ClassBody') return
      if (n.type === 'BreakStatement') { if (n.label ? n.label.name === label : depth === 0) found = true; return }
      const loopOrSwitch = /^(For|ForIn|ForOf|While|DoWhile|Switch)Statement$/.test(n.type)
      for (const [, c] of children(n)) walk(c, depth + (loopOrSwitch ? 1 : 0))
    })(node.type === 'SwitchStatement' ? {type: 'X', cases: node.cases} : node.body, 0)
    return found
  }
  function completes(s, label = null) {
    if (!s) return true
    switch (s.type) {
      case 'ReturnStatement': case 'ThrowStatement': case 'BreakStatement': case 'ContinueStatement': return false
      case 'BlockStatement': return listCompletes(s.body)
      case 'IfStatement': return !s.alternate || completes(s.consequent) || completes(s.alternate)
      case 'LabeledStatement': return completes(s.body, s.label.name) || breaksOut(s.body, s.label.name)
      case 'TryStatement': {
        if (s.finalizer && !completes(s.finalizer)) return false
        // Without a catch, an exception leaves the try; it completes only if its block does.
        return completes(s.block) || (s.handler ? completes(s.handler.body) : false)
      }
      case 'WhileStatement': case 'ForStatement': {
        const forever = s.type === 'WhileStatement' ? isTrue(s.test) : !s.test || isTrue(s.test)
        return !forever || breaksOut(s, label)
      }
      case 'DoWhileStatement': return isTrue(s.test) ? breaksOut(s, label) : true
      case 'SwitchStatement': {
        const hasDefault = s.cases.some(c => !c.test)
        if (!hasDefault || breaksOut(s, label)) return true
        const last = s.cases[s.cases.length - 1]
        return listCompletes(last.consequent)
      }
      default: return true
    }
  }
  const isTrue = t => t && (t.type === 'BooleanLiteral' && t.value === true || t.type === 'NumericLiteral' && t.value !== 0)
  function listCompletes(list) { for (const s of list) if (!completes(s)) return false; return true }

  // ---- facts about functions
  function ownReturns(fn) {
    // Returns in this function's own body, not in nested functions.
    const out = []
    ;(function walk(n) {
      if (!n || typeof n.type !== 'string') return
      if (n !== fn && (FUNCTION.test(n.type) || n.type === 'ClassBody')) return
      if (n.type === 'ReturnStatement') out.push(n)
      for (const [, c] of children(n)) walk(c)
    })(fn.body)
    return out
  }
  function returnTypeAllowsEmpty(fn) {
    const a = fn.returnType && fn.returnType.typeAnnotation
    if (!a) return false
    let ok = false
    ;(function walk(n) {
      if (!n || typeof n.type !== 'string' || ok) return
      if (/^TS(Void|Any|Undefined|Unknown|Never)Keyword$/.test(n.type)) ok = true
      if (n.type === 'TSTypeReference' && n.typeName && /^(Promise|PromiseLike)$/.test(n.typeName.name || '') && n.typeParameters)
        for (const p of n.typeParameters.params) walk(p)
      else for (const [, c] of children(n)) walk(c)
    })(a)
    return ok
  }
  function fnFacts(fn) {
    if (!fn) return null
    const returns = fn.type === 'ArrowFunctionExpression' && fn.body.type !== 'BlockStatement' ? [{argument: fn.body}] : ownReturns(fn)
    return {
      async: !!fn.async, generator: !!fn.generator,
      returnsValue: returns.some(r => r.argument && !(r.argument.type === 'Identifier' && r.argument.name === 'undefined') && r.argument.type !== 'UnaryExpression' || (r.argument && r.argument.type === 'UnaryExpression' && r.argument.operator !== 'void')),
      alwaysThrows: fn.body.type === 'BlockStatement' && !listCompletes(fn.body.body) && !returns.length,
      typed: !!fn.returnType,
    }
  }
  // The function a declaration names, when it is one and is never reassigned.
  function functionOf(d) {
    if (!d || d.redeclared || d.writes) return null
    if (d.kind === 'function') return d.node.type === 'FunctionDeclaration' || d.node.type === 'FunctionExpression' ? d.node : null
    if (d.kind === 'const' && d.init && /^(ArrowFunctionExpression|FunctionExpression)$/.test(d.init.type)) return d.init
    return null
  }

  // ---- how a call's result is used
  function useOf(call, parents) {
    let node = call, p = parents.get(node)
    while (p && (p.type === 'TSNonNullExpression' || p.type === 'ParenthesizedExpression' || p.type === 'TSAsExpression' || p.type === 'TSSatisfiesExpression')) { node = p; p = parents.get(p) }
    if (!p) return null
    const t = p.type
    if ((t === 'IfStatement' || t === 'WhileStatement' || t === 'DoWhileStatement' || t === 'ConditionalExpression') && p.test === node) return 'condition'
    if (t === 'ForStatement' && p.test === node) return 'condition'
    if (t === 'UnaryExpression' && p.operator === '!') return 'condition'
    if (t === 'LogicalExpression') {
      // a && b in a test position counts as a condition
      let q = p, up = parents.get(q)
      while (up && up.type === 'LogicalExpression') { q = up; up = parents.get(up) }
      if (up && (/^(If|While|DoWhile|For)Statement$/.test(up.type) || up.type === 'ConditionalExpression') && up.test === q) return 'condition'
      if (up && up.type === 'UnaryExpression' && up.operator === '!') return 'condition'
      return p.left === node ? 'condition' : null
    }
    if ((t === 'MemberExpression' || t === 'OptionalMemberExpression') && p.object === node) {
      const prop = p.property && (p.property.name || p.property.value)
      return /^(then|catch|finally)$/.test(prop) ? 'then' : 'member'
    }
    if (t === 'VariableDeclarator' && p.init === node) return 'value'
    if (t === 'AssignmentExpression' && p.right === node) return 'value'
    if (t === 'BinaryExpression') return 'value'
    return null
  }

  // ---- data flow: the value of each local variable at each read, branch by branch
  // Values: {k: 'top'} unknown; {k: 'promise', origin}; {k: 'nullish', v: null|undefined, uninit};
  // {k: 'num'|'str'|'bool', v?} (v present when known); {k: 'obj'} an object, array or function;
  // {k: 'call', name, line} the result of a call to an imported function (judged at link time);
  // {k: 'maybe', origin} the result of a local function that returns null or undefined on some paths.
  // nn: true marks a value known not to be null or undefined (after a check or a property read).
  const TOP = Object.freeze({k: 'top'})
  const NN = Object.freeze({k: 'top', nn: true})
  const known = v => v && 'v' in v
  function same(a, b) {
    if (a === b) return true
    if (!a || !b || a.k !== b.k || !!a.nn !== !!b.nn) return false
    if (known(a) !== known(b) || (known(a) && !Object.is(a.v, b.v))) return false
    if (a.k === 'nullish') return !!a.uninit === !!b.uninit
    if (a.k === 'call') return a.name === b.name && a.line === b.line
    if (a.k === 'promise' || a.k === 'maybe') return a.origin === b.origin
    return true
  }
  function join(a, b) {
    if (!a) return b
    if (!b) return a
    if (same(a, b)) return a
    if (a.k === b.k) {
      if (a.k === 'num' || a.k === 'str' || a.k === 'bool') return {k: a.k}
      if (a.k === 'nullish') return {k: 'nullish'}
      if (a.k === 'promise') return {k: 'promise', origin: a.origin}
      if (a.k === 'obj') return a
    }
    const nn = (x) => x.nn || x.k === 'obj' || x.k === 'promise' || x.k === 'num' || x.k === 'str' || x.k === 'bool'
    return nn(a) && nn(b) ? NN : TOP
  }
  // States: Map decl -> value; null is "this point is never reached".
  const copy = s => s && new Map(s)
  function joinStates(a, b) {
    if (!a) return copy(b)
    if (!b) return copy(a)
    const out = new Map()
    for (const [d, v] of a) if (b.has(d)) { const j = join(v, b.get(d)); if (j.k !== 'top' || j.nn) out.set(d, j) }
    return out
  }
  function sameStates(a, b) {
    if (!a || !b) return a === b
    if (a.size !== b.size) return false
    for (const [d, v] of a) if (!b.has(d) || !same(v, b.get(d))) return false
    return true
  }
  const truthy = v => v.k === 'obj' || v.k === 'promise' || (known(v) && !!v.v) ? true : v.k === 'nullish' || (known(v) && !v.v) ? false : null

  function flow(ast, tree, ext, info) {
    const {parents} = tree
    const reads = new Map()       // Identifier node -> value at the read
    const compares = new Map()    // BinaryExpression node -> {value: true|false} when it folds
    const zeros = new Map()       // a / b or a % b where the variable b is 0 on every path here
    const declValue = new Map()   // decl -> value of its initializer (for decls never reassigned)
    const queue = [], queued = new Set()
    // Written from a nested function: its value at any point is unknown.
    for (const d of tree.decls) d.closureWrite = d.refs.some(r => r.write && fnOf(r.scope) !== fnOf(d.scope))
    const trackable = d => d && !d.redeclared && !d.closureWrite && (d.kind === 'let' || d.kind === 'const' || d.kind === 'var' || d.kind === 'param')
    let fnScope = null   // the function scope being analysed
    const ownVar = d => trackable(d) && fnOf(d.scope) === fnScope
    // A variable of an enclosing function that is never reassigned: its starting value holds
    // everywhere, and checks in this function can still narrow it.
    const stableOuter = d => trackable(d) && !ownVar(d) && !d.writes && (d.kind === 'const' || d.kind === 'let') && declValue.has(d)
    const loopVar = d => { const decl = d && d.declarator && parents.get(d.declarator); const up = decl && parents.get(decl); return !!(up && (up.type === 'ForInStatement' || up.type === 'ForOfStatement') && up.left === decl) }
    const base = d => ownVar(d) ? TOP : stableOuter(d) ? declValue.get(d) : TOP

    function read(id, st) {
      const ref = tree.refOf.get(id)
      if (!ref || ref.write) return TOP
      const d = ref.decl
      let v = TOP
      if (!d) v = id.name === 'undefined' ? {k: 'nullish', v: undefined} : TOP
      else if (ownVar(d) || stableOuter(d)) v = st && st.has(d) ? st.get(d) : base(d)
      else if (trackable(d) && d.kind === 'let' && !d.writes && !d.init && !d.declarator?.init && !d.declarator?.definite && !d.declarator?.id?.definite && !loopVar(d)) v = {k: 'nullish', v: undefined, uninit: true}
      if (d) reads.set(id, v)
      return v
    }
    const set = (st, d, v) => { if (st && (ownVar(d) || stableOuter(d))) { if (v.k === 'top' && !v.nn) st.delete(d); else st.set(d, v) } }
    const declOfId = id => tree.declOf.get(id) || (tree.refOf.get(id) && tree.refOf.get(id).decl)
    function assignPattern(p, st, v) {
      if (!p) return
      if (p.type === 'Identifier') { const d = declOfId(p); if (d) set(st, d, v) }
      else if (p.type === 'ObjectPattern') for (const q of p.properties) { if (q.computed) ev(q.key, st); assignPattern(q.type === 'RestElement' ? q.argument : q.value, st, TOP) }
      else if (p.type === 'ArrayPattern') for (const q of p.elements) assignPattern(q, st, TOP)
      else if (p.type === 'AssignmentPattern') { const dv = ev(p.right, st); assignPattern(p.left, st, v.k === 'nullish' ? dv : v.k === 'top' ? TOP : v) }
      else if (p.type === 'RestElement') assignPattern(p.argument, st, TOP)
      else if (p.type === 'TSParameterProperty') assignPattern(p.parameter, st, v)
      else if (p.type === 'MemberExpression' || p.type === 'OptionalMemberExpression') { ev(p.object, st); if (p.computed) ev(p.property, st) }
    }
    const enqueue = fn => { if (!queued.has(fn)) { queued.add(fn); queue.push(fn) } }
    const unwrap = n => { while (n && /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression|TSTypeAssertion)$/.test(n.type)) n = n.expression; return n }
    function callValue(n, objValue) {
      const c = unwrap(n.callee)
      const prop = c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier' ? c.property.name : null
      // .then() gives a Promise on anything Promise-like; .catch() and .finally() only on a known Promise
      // (schema libraries and others have their own catch methods).
      if (prop && (prop === 'then' || (/^(catch|finally)$/.test(prop) && objValue && objValue.k === 'promise'))) return {k: 'promise', origin: {name: info.src(c.object) + '.' + prop, line: info.lineOf(n)}}
      if (prop && c.object.type === 'Identifier' && c.object.name === 'Promise' && !tree.refOf.get(c.object)?.decl && /^(resolve|reject|all|allSettled|race|any)$/.test(prop)) return {k: 'promise', origin: {name: 'Promise.' + prop, line: info.lineOf(n)}}
      if (c.type === 'Identifier' && c.name === 'fetch' && !tree.refOf.get(c)?.decl) return {k: 'promise', origin: {name: 'fetch', line: info.lineOf(n)}}
      if (c.type === 'Identifier') {
        const d = tree.refOf.get(c)?.decl
        if (d && d.kind === 'import' && d.imported !== '*') return {k: 'call', name: c.name, line: info.lineOf(n)}
        const fn = functionOf(d)
        if (fn) {
          const r = info.returnKind(fn)
          if (r === 'promise') return {k: 'promise', origin: {name: c.name, line: info.lineOf(fn), async: !!fn.async}}
          if (r === 'maybe-null') return {k: 'maybe', origin: {name: c.name, line: info.lineOf(fn)}}
        }
      }
      if (prop && c.object.type === 'Identifier') {
        const d = tree.refOf.get(c.object)?.decl
        if (d && d.kind === 'import' && d.imported === '*') return {k: 'call', name: c.object.name + '.' + prop, line: info.lineOf(n)}
      }
      if (prop && c.object.type === 'ThisExpression') {
        const cls = info.enclosingClass(n), m = cls && info.methodOf(cls, prop)
        if (m && !m.static && info.returnKind(m) === 'promise') return {k: 'promise', origin: {name: 'this.' + prop, line: info.lineOf(m), async: !!m.async}}
      }
      return TOP
    }
    const fold = (op, a, b) => {
      if (!known(a) || !known(b)) return null
      const x = a.v, y = b.v
      switch (op) {
        case '+': return x + y
        case '-': return x - y
        case '*': return x * y
        case '/': return x / y
        case '%': return x % y
        case '**': return x ** y
        case '===': return x === y
        case '!==': return x !== y
        case '==': return x == y  // eslint-disable-line eqeqeq
        case '!=': return x != y  // eslint-disable-line eqeqeq
        case '<': return x < y
        case '>': return x > y
        case '<=': return x <= y
        case '>=': return x >= y
      }
      return null
    }
    const lift = x => typeof x === 'number' ? {k: 'num', v: x} : typeof x === 'string' ? {k: 'str', v: x} : typeof x === 'boolean' ? {k: 'bool', v: x} : TOP

    // Evaluate an expression: returns its value and updates st with assignments it makes.
    function ev(n, st) {
      if (!n || typeof n.type !== 'string') return TOP
      if (!st) return TOP
      switch (n.type) {
        case 'Identifier': return read(n, st)
        case 'NumericLiteral': return {k: 'num', v: n.value}
        case 'StringLiteral': return {k: 'str', v: n.value}
        case 'BooleanLiteral': return {k: 'bool', v: n.value}
        case 'NullLiteral': return {k: 'nullish', v: null}
        case 'BigIntLiteral': case 'RegExpLiteral': return {k: 'obj'}
        case 'TemplateLiteral':
          for (const e of n.expressions) ev(e, st)
          return n.expressions.length ? {k: 'str'} : {k: 'str', v: n.quasis[0].value.cooked}
        case 'ParenthesizedExpression': case 'TSAsExpression': case 'TSSatisfiesExpression': case 'TSTypeAssertion': return ev(n.expression, st)
        case 'TSNonNullExpression': { const v = ev(n.expression, st); return v.k === 'nullish' ? NN : v }
        case 'FunctionExpression': case 'ArrowFunctionExpression': enqueue(n); return {k: 'obj'}
        case 'ClassExpression': classBody(n, st); return {k: 'obj'}
        case 'ObjectExpression':
          for (const p of n.properties) {
            if (p.type === 'ObjectMethod') { enqueue(p); if (p.computed) ev(p.key, st); continue }
            if (p.type === 'SpreadElement') { ev(p.argument, st); continue }
            if (p.computed) ev(p.key, st)
            ev(p.value, st)
          }
          return {k: 'obj'}
        case 'ArrayExpression': for (const e of n.elements) if (e) ev(e.type === 'SpreadElement' ? e.argument : e, st); return {k: 'obj'}
        case 'NewExpression': {
          ev(n.callee, st); for (const a of n.arguments) ev(a.type === 'SpreadElement' ? a.argument : a, st)
          if (n.callee.type === 'Identifier' && n.callee.name === 'Promise' && !tree.refOf.get(n.callee)?.decl) return {k: 'promise', origin: {name: 'new Promise', line: info.lineOf(n)}}
          return {k: 'obj'}
        }
        case 'AwaitExpression': ev(n.argument, st); return TOP
        case 'YieldExpression': ev(n.argument, st); return TOP
        case 'SequenceExpression': { let v = TOP; for (const e of n.expressions) v = ev(e, st); return v }
        case 'UnaryExpression': {
          if (n.operator === 'typeof' && n.argument.type === 'Identifier') { const ref = tree.refOf.get(n.argument); if (ref && ref.decl) reads.set(n.argument, TOP); return {k: 'str'} }
          if (n.operator === 'delete') { ev(n.argument, st); return {k: 'bool'} }
          const v = ev(n.argument, st)
          if (n.operator === '!') { const t = truthy(v); return t === null ? {k: 'bool'} : {k: 'bool', v: !t} }
          if (n.operator === 'void') return {k: 'nullish', v: undefined}
          if (n.operator === '-' && v.k === 'num' && known(v)) return {k: 'num', v: -v.v}
          if (n.operator === '-' || n.operator === '+' || n.operator === '~') return {k: 'num'}
          return TOP
        }
        case 'UpdateExpression': {
          const v = ev(n.argument, st)
          if (n.argument.type === 'Identifier') { const d = declOfId(n.argument); if (d) set(st, d, v.k === 'num' && known(v) ? {k: 'num', v: v.v + (n.operator === '++' ? 1 : -1)} : {k: 'num'}) }
          return {k: 'num'}
        }
        case 'BinaryExpression': {
          const a = ev(n.left, st), b = ev(n.right, st)
          if (n.operator === 'in' || n.operator === 'instanceof') return {k: 'bool'}
          if (n.operator === '/' || n.operator === '%') {
            // Only a zero that was assigned: one known from x === 0 may be -0, and 1 / x is the usual -0 test.
            if (unwrap(n.right).type === 'Identifier' && b.k === 'num' && b.v === 0 && !b.nar) zeros.set(n, b)
            else zeros.delete(n)
          }
          const f = (a.k === b.k && (a.k === 'num' || a.k === 'str' || a.k === 'bool')) || (/^[=!]==?$/.test(n.operator) && known(a) && known(b)) ? fold(n.operator, a, b) : null
          if (/^(===|!==|==|!=|<|>|<=|>=)$/.test(n.operator)) {
            if (typeof f === 'boolean') compares.set(n, {value: f, a, b})
            else compares.delete(n)
            return f === null ? {k: 'bool'} : {k: 'bool', v: f}
          }
          if (f !== null && (typeof f !== 'number' || Number.isFinite(f))) return lift(f)
          return n.operator === '+' ? (a.k === 'str' || b.k === 'str' ? {k: 'str'} : a.k === 'num' && b.k === 'num' ? {k: 'num'} : NN) : {k: 'num'}
        }
        case 'LogicalExpression': {
          const a = ev(n.left, st)
          const right = copy(narrow(n.left, st, n.operator === '&&' ? true : n.operator === '||' ? false : 'nullish'))
          const b = right ? ev(n.right, right) : null
          const skip = narrow(n.left, st, n.operator === '&&' ? false : n.operator === '||' ? true : 'nonnull')
          replace(st, joinStates(skip, right))
          const t = truthy(a)
          if (n.operator === '&&') return t === false ? a : t === true ? (b || TOP) : join(a, b || TOP)
          if (n.operator === '||') return t === true ? a : t === false ? (b || TOP) : join(a, b || TOP)
          if (a.k === 'nullish') return b || TOP
          return a.nn || a.k === 'obj' || a.k === 'promise' || known(a) ? a : join(a.k === 'maybe' ? NN : a, b || TOP)
        }
        case 'ConditionalExpression': {
          ev(n.test, st)
          const yes = copy(narrow(n.test, st, true)), no = copy(narrow(n.test, st, false))
          const a = yes ? ev(n.consequent, yes) : null, b = no ? ev(n.alternate, no) : null
          replace(st, joinStates(yes, no))
          return join(a, b) || TOP
        }
        case 'AssignmentExpression': {
          const left = n.left
          if (n.operator === '=') {
            if (left.type === 'MemberExpression' || left.type === 'OptionalMemberExpression') { member(left, st, true); return ev(n.right, st) }
            const v = ev(n.right, st)
            assignPattern(left, st, v)
            return v
          }
          // compound: x += 1, x ??= y ...
          if (left.type !== 'Identifier') member(left, st, false)
          const rv = /^(&&=|\|\|=|\?\?=)$/.test(n.operator) ? ev(n.right, copy(st)) : ev(n.right, st)
          if (left.type === 'Identifier') {
            const d = declOfId(left)
            const cur = d && ownVar(d) && st.has(d) ? st.get(d) : TOP
            let v = TOP
            if (n.operator === '??=') v = cur.k === 'nullish' ? rv : (cur.nn || cur.k === 'obj' || known(cur) ? cur : join(NN, rv))
            else if (n.operator === '||=' || n.operator === '&&=') v = join(cur, rv)
            else { const f = fold(n.operator.slice(0, -1), cur, rv); v = f !== null && cur.k === rv.k ? lift(f) : n.operator === '+=' && (cur.k === 'str' || rv.k === 'str') ? {k: 'str'} : {k: 'num'} }
            if (d) set(st, d, v)
            return v
          }
          return TOP
        }
        case 'MemberExpression': case 'OptionalMemberExpression': return member(n, st, false)
        case 'CallExpression': case 'OptionalCallExpression': {
          const c = n.callee
          let objValue = null
          if (c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression') { objValue = ev(c.object, st); if (c.computed) ev(c.property, st) }
          else if (c.type !== 'Super' && c.type !== 'Import') ev(c, st)
          for (const a of n.arguments) ev(a.type === 'SpreadElement' ? a.argument : a, st)
          return n.type === 'CallExpression' ? callValue(n, objValue) : TOP
        }
        case 'TaggedTemplateExpression': ev(n.tag, st); ev(n.quasi, st); return TOP
        case 'JSXElement': case 'JSXFragment': jsx(n, st); return {k: 'obj'}
        default:
          for (const [, c] of children(n)) { if (FUNCTION.test(c.type)) enqueue(c); else if (c.type !== 'Identifier' || tree.refOf.has(c)) ev(c, st) }
          return TOP
      }
    }
    function jsx(n, st) {
      for (const [, c] of children(n)) {
        if (c.type === 'JSXExpressionContainer') ev(c.expression, st)
        else if (c.type === 'JSXSpreadAttribute' || c.type === 'JSXSpreadChild') ev(c.argument || c.expression, st)
        else if (/^JSX/.test(c.type)) jsx(c, st)
      }
    }
    function member(n, st, assigning) {
      const obj = ev(n.object, st)
      if (n.computed) ev(n.property, st)
      // After a property read that did not throw, the object is not null or undefined.
      if (!n.optional && n.type === 'MemberExpression' && n.object.type === 'Identifier' && !assigning) {
        const d = declOfId(n.object)
        if (d && ownVar(d) && (obj.k === 'top' || obj.k === 'maybe' || obj.k === 'nullish')) set(st, d, NN)
      }
      const prop = !n.computed && n.property.type === 'Identifier' ? n.property.name : null
      if (prop === 'length' && (obj.k === 'str' || obj.k === 'obj')) return obj.k === 'str' && known(obj) ? {k: 'num', v: obj.v.length} : {k: 'num'}
      return TOP
    }
    function classBody(n, st) {
      if (n.superClass) ev(n.superClass, st)
      for (const m of n.body.body) {
        if (m.computed) ev(m.key, st)
        if (FUNCTION.test(m.type)) enqueue(m)
        else if (m.value && FUNCTION.test(m.value.type)) enqueue(m.value)
        else if (m.type === 'StaticBlock') enqueue(m)
      }
    }
    const replace = (st, next) => { if (!st) return; st.clear(); if (next) for (const [d, v] of next) st.set(d, v) }

    // The state where a test is true (want = true), false, 'nullish' or 'nonnull'. Never mutates st.
    function narrow(test, st, want) {
      if (!st) return null
      test = unwrap(test)
      if (want === true || want === false) {
        if (test.type === 'UnaryExpression' && test.operator === '!') return narrow(test.argument, st, !want)
        if (test.type === 'LogicalExpression' && test.operator === '&&') {
          const a = narrow(test.left, st, true)
          return want ? narrow(test.right, a, true) : joinStates(narrow(test.left, st, false), narrow(test.right, a, false))
        }
        if (test.type === 'LogicalExpression' && test.operator === '||') {
          const a = narrow(test.left, st, false)
          return want ? joinStates(narrow(test.left, st, true), narrow(test.right, a, true)) : narrow(test.right, a, false)
        }
        if (test.type === 'BinaryExpression' && /^(===|!==|==|!=)$/.test(test.operator)) {
          const neg = test.operator[0] === '!', loose = test.operator.length === 2
          const isNil = x => { x = unwrap(x); return x.type === 'NullLiteral' || (x.type === 'Identifier' && x.name === 'undefined' && !tree.refOf.get(x)?.decl) }
          for (const [a, b] of [[test.left, test.right], [test.right, test.left]]) {
            const x = unwrap(a)
            if (x.type === 'Identifier' && isNil(b)) {
              const kind = (want !== neg) ? 'nullish' : 'nonnull'
              // x === null only says "not null" when false; x == null covers both.
              // x !== null: not null; for a value that is "maybe null" or unknown, code that tests
              // against null this way treats the other case as impossible, so take it as checked.
              if (!loose && kind === 'nonnull') {
                const d = declOfId(x)
                if (!d || !(ownVar(d) || stableOuter(d))) return st
                const cur = st.has(d) ? st.get(d) : base(d)
                if (cur.k === 'nullish' && 'v' in cur && cur.v === (unwrap(b).type === 'NullLiteral' ? null : undefined)) return null
                if (cur.k === 'maybe' || cur.k === 'top' || cur.k === 'call') { const out = copy(st); out.set(d, NN); return out }
                return st
              }
              const out = narrow(x, st, kind)
              // x === null: exactly null here; x === undefined: exactly undefined.
              const d = declOfId(x)
              if (out && kind === 'nullish' && !loose && d && out.has(d) && out.get(d).k === 'nullish' && !('v' in out.get(d))) out.set(d, {k: 'nullish', v: unwrap(b).type === 'NullLiteral' ? null : undefined, nar: true})
              return out
            }
            if (x.type === 'Identifier' && (want !== neg)) {
              const lit = unwrap(b)
              const v = lit.type === 'NumericLiteral' ? {k: 'num', v: lit.value} : lit.type === 'StringLiteral' ? {k: 'str', v: lit.value} : lit.type === 'BooleanLiteral' ? {k: 'bool', v: lit.value} : null
              const d = declOfId(x)
              if (v && !loose && d && (ownVar(d) || stableOuter(d))) { const out = copy(st); const cur = out.has(d) ? out.get(d) : base(d); if (/^(num|str|bool|nullish|promise|obj)$/.test(cur.k) && cur.k !== v.k) return null; out.set(d, {...v, nar: true}); return out }
            }
          }
          return st
        }
      }
      if (test.type === 'Identifier') {
        const d = declOfId(test)
        if (!d || !(ownVar(d) || stableOuter(d))) return st
        const cur = st.has(d) ? st.get(d) : base(d)
        const out = copy(st)
        if (want === true || want === 'nonnull') {
          if (cur.k === 'nullish') return null
          if (want === true && known(cur) && !cur.v) return null
          if (cur.k === 'top' || cur.k === 'maybe' || cur.k === 'call') out.set(d, NN)
          return out
        }
        if (want === false) {
          if (cur.k === 'obj' || cur.k === 'promise' || (known(cur) && cur.v)) return null
          return out
        }
        if (want === 'nullish') {
          if (cur.nn || cur.k === 'obj' || cur.k === 'promise' || cur.k === 'num' || cur.k === 'str' || cur.k === 'bool') return null
          out.set(d, cur.k === 'nullish' ? cur : {k: 'nullish', nar: true})
          return out
        }
      }
      // typeof x === 'undefined' and similar: leave the state alone.
      return st
    }

    // Statements: returns the state after s, or null when s never completes normally.
    let jumps = []   // stack of {label, loop, breaks: [], continues: []}
    function exec(s, st) {
      if (!st || !s) return st
      switch (s.type) {
        case 'BlockStatement': case 'StaticBlock': return list(s.body, st)
        case 'EmptyStatement': case 'DebuggerStatement': return st
        case 'ExpressionStatement': ev(s.expression, st); return st
        case 'VariableDeclaration':
          for (const d of s.declarations) {
            if (d.init) { const v = ev(d.init, st); assignPattern(d.id, st, v); if (d.id.type === 'Identifier') { const dd = tree.declOf.get(d.id); if (dd && !dd.writes) declValue.set(dd, v) } }
            else if (s.kind === 'let' && d.id.type === 'Identifier' && !d.definite && !d.id.definite) { const dd = tree.declOf.get(d.id); if (dd) set(st, dd, {k: 'nullish', v: undefined, uninit: true}) }
          }
          return st
        case 'FunctionDeclaration': enqueue(s); return st
        case 'ClassDeclaration': classBody(s, st); return st
        case 'ReturnStatement': ev(s.argument, st); return null
        case 'ThrowStatement': ev(s.argument, st); return null
        case 'IfStatement': {
          ev(s.test, st)
          const yes = exec(s.consequent, copy(narrow(s.test, st, true)))
          const no = s.alternate ? exec(s.alternate, copy(narrow(s.test, st, false))) : copy(narrow(s.test, st, false))
          return joinStates(yes, no)
        }
        case 'LabeledStatement': {
          const j = {label: s.label.name, loop: false, breaks: [], continues: []}
          jumps.push(j)
          const out = /^(For|ForIn|ForOf|While|DoWhile)Statement$/.test(s.body.type) ? loop(s.body, st, s.label.name) : exec(s.body, st)
          jumps.pop()
          return j.breaks.reduce(joinStates, out)
        }
        case 'BreakStatement': case 'ContinueStatement': {
          const target = s.label ? jumps.slice().reverse().find(j => j.label === s.label.name) : jumps.slice().reverse().find(j => s.type === 'BreakStatement' ? (j.loop || j.switch) : j.loop)
          if (target) (s.type === 'BreakStatement' ? target.breaks : target.continues).push(copy(st))
          return null
        }
        case 'WhileStatement': case 'DoWhileStatement': case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': return loop(s, st, null)
        case 'SwitchStatement': {
          ev(s.discriminant, st)
          const j = {label: null, loop: false, switch: true, breaks: [], continues: []}
          jumps.push(j)
          let fall = null
          for (const c of s.cases) {
            if (c.test) ev(c.test, st)
            const entry = joinStates(copy(st), fall)
            fall = list(c.consequent, entry)
          }
          jumps.pop()
          let out = j.breaks.reduce(joinStates, fall)
          if (!s.cases.some(c => !c.test)) out = joinStates(out, st)
          // break targets of enclosing loops were recorded; continues bubble up
          for (const c of j.continues) { const lp = jumps.slice().reverse().find(x => x.loop); if (lp) lp.continues.push(c) }
          return out
        }
        case 'TryStatement': {
          const written = new Set()
          ;(function w(n) { if (!n || typeof n.type !== 'string') return; if (n.type === 'Identifier') { const r = tree.refOf.get(n); if (r && r.write && r.decl) written.add(r.decl) } for (const [, c] of children(n)) w(c) })(s.block)
          const before = copy(st)
          const blockOut = exec(s.block, copy(st))
          // An exception can come from anywhere in the block: what it wrote is unknown there.
          const thrown = copy(joinStates(before, blockOut) || before)
          for (const d of written) thrown.delete(d)
          let out = blockOut
          if (s.handler) {
            if (s.handler.param) assignPattern(s.handler.param, thrown, TOP)
            out = joinStates(blockOut, exec(s.handler.body, copy(thrown)))
          }
          if (s.finalizer) {
            const fin = exec(s.finalizer, joinStates(copy(thrown), out))
            return out ? fin : null
          }
          return out
        }
        case 'WithStatement': return null
        case 'ExportNamedDeclaration': case 'ExportDefaultDeclaration':
          if (s.declaration) { if (/Declaration$/.test(s.declaration.type) || /^Function/.test(s.declaration.type)) return exec(s.declaration, st); ev(s.declaration, st) }
          return st
        case 'ImportDeclaration': case 'ExportAllDeclaration': return st
        default:
          if (/^TS/.test(s.type)) return st
          ev(s, st)
          return st
      }
    }
    function list(body, st) {
      for (const s of body) if (s.type === 'FunctionDeclaration') enqueue(s)
      for (const s of body) { st = exec(s, st); if (!st) return null }
      return st
    }
    function loop(s, st, label) {
      const j = {label, loop: true, breaks: [], continues: []}
      jumps.push(j)
      if (s.type === 'ForStatement' && s.init) { if (s.init.type === 'VariableDeclaration') st = exec(s.init, st); else ev(s.init, st) }
      if (s.type === 'ForInStatement' || s.type === 'ForOfStatement') ev(s.right, st)
      let entry = copy(st), exit = null
      for (let pass = 0; pass < 6; pass++) {
        j.breaks = []; j.continues = []
        const head = copy(entry)
        let body
        if (s.type === 'ForInStatement' || s.type === 'ForOfStatement') {
          if (s.left.type === 'VariableDeclaration') { for (const d of s.left.declarations) assignPattern(d.id, head, TOP) } else assignPattern(s.left, head, TOP)
          body = head
          exit = copy(entry)
        } else if (s.type === 'DoWhileStatement') {
          body = head
        } else {
          if (s.test) ev(s.test, head)
          body = s.test ? copy(narrow(s.test, head, true)) : head
          exit = s.test ? copy(narrow(s.test, head, false)) : null
        }
        let out = exec(s.body, body)
        out = j.continues.reduce(joinStates, out)
        if (s.type === 'DoWhileStatement' && out) { ev(s.test, out); exit = copy(narrow(s.test, out, false)); out = copy(narrow(s.test, out, true)) }
        if (s.type === 'ForStatement' && s.update && out) ev(s.update, out)
        const next = joinStates(st, out)
        if (sameStates(next, entry)) { entry = next; break }
        // Widen after a few passes: anything still changing becomes unknown.
        entry = pass < 3 ? next : widen(entry, next)
      }
      jumps.pop()
      return j.breaks.reduce(joinStates, exit)
    }
    function widen(a, b) {
      const out = new Map()
      for (const [d, v] of b) if (a.has(d) && same(a.get(d), v)) out.set(d, v)
      return out
    }

    function analyzeFunction(fn) {
      const saved = fnScope
      fnScope = fnOf(tree.scopeOfNode.get(fn) || tree.root)
      jumps = []
      const st = new Map()
      if (fn.params) for (const p of fn.params) assignPattern(p, st, TOP)
      const body = fn.type === 'Program' ? fn.body : fn.body && fn.body.type === 'BlockStatement' ? fn.body.body : null
      if (body) list(body, st)
      else if (fn.body) ev(fn.body, st)
      fnScope = saved
    }
    // eval or with makes any variable's value unknown in that function: skip the whole file then.
    let dynamic = false
    ;(function scan(n) { if (dynamic || !n || typeof n.type !== 'string') return; if (n.type === 'WithStatement' || (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'eval')) { dynamic = true; return } for (const [, c] of children(n)) scan(c) })(ast)
    if (dynamic) return {reads, compares, zeros}
    analyzeFunction(ast.program ? {type: 'Program', body: ast.program.body} : ast)
    for (let i = 0; i < queue.length && i < 5000; i++) analyzeFunction(queue[i])
    return {reads, compares, zeros}
  }

  // ---- the checks
  const BUILTIN_WATCH = new Set(['NaN', 'parseInt', 'Array', 'Number', 'Object', 'JSON', 'Promise', 'Math', 'undefined'])
  function analyzeJs(text, ext, add) {
    const r = parse(text, ext)
    if (!r || !r.ast || r.errors.some(e => !NOT_SYNTAX.test(e.reasonCode || ''))) return null
    const ast = r.ast
    const tree = analyzeTree(ast)
    const {parents, lookup, scopeOfNode} = tree
    const lineOf = n => n.loc ? n.loc.start.line - 1 : 0
    const src = n => text.slice(n.start, n.end)
    const facts = {fns: {}, uses: [], reexports: {}, stars: []}
    // Lines where a watched built-in name refers to a local binding (a parameter, const, import...)
    // and lines where it refers to the global. Line rules about built-ins use this to step aside only
    // where the name is really shadowed.
    facts.builtins = {}
    for (const ref of tree.refs) if (BUILTIN_WATCH.has(ref.node.name) && ref.node.loc) {
      const b = facts.builtins[ref.node.name] || (facts.builtins[ref.node.name] = {local: [], global: []})
      ;(ref.decl ? b.local : b.global).push(ref.node.loc.start.line - 1)
    }
    const unwrapX = n => { while (n && /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression|TSTypeAssertion)$/.test(n.type)) n = n.expression; return n }
    const global = id => id && id.type === 'Identifier' && !(tree.refOf.get(id) && tree.refOf.get(id).decl)

    // Return-type propagation: what a function gives back. 'promise' (async, or every value return is a
    // Promise), 'none' (no value), 'maybe-null' (a value on some paths, null or undefined on others), 'value'.
    const kinds = new Map()
    function exprKind(e, depth) {
      e = unwrapX(e)
      if (!e) return 'null'
      if (e.type === 'NullLiteral' || (global(e) && e.name === 'undefined') || (e.type === 'UnaryExpression' && e.operator === 'void')) return 'null'
      if (e.type === 'NewExpression' && global(e.callee) && e.callee.name === 'Promise') return 'promise'
      if (e.type === 'AwaitExpression') return 'value'
      if (e.type === 'CallExpression') {
        const c = unwrapX(e.callee)
        if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') {
          if (c.property.name === 'then' || (/^(catch|finally)$/.test(c.property.name) && exprKind(c.object, depth + 1) === 'promise')) return 'promise'
          if (global(c.object) && c.object.name === 'Promise' && /^(resolve|reject|all|allSettled|race|any)$/.test(c.property.name)) return 'promise'
        }
        if (global(c) && c.name === 'fetch') return 'promise'
        if (c.type === 'Identifier' && depth < 4) { const fn = functionOf(tree.refOf.get(c) && tree.refOf.get(c).decl); if (fn && returnKind(fn, depth + 1) === 'promise') return 'promise' }
      }
      if (e.type === 'ConditionalExpression') {
        const a = exprKind(e.consequent, depth), b = exprKind(e.alternate, depth)
        return a === b ? a : (a === 'null' || b === 'null') ? 'maybe' : 'value'
      }
      return 'value'
    }
    function returnKind(fn, depth = 0) {
      if (kinds.has(fn)) return kinds.get(fn)
      kinds.set(fn, 'value')  // recursion guard
      let r
      const declared = fn.returnType && fn.returnType.typeAnnotation
      if (fn.async || (declared && declared.type === 'TSTypeReference' && declared.typeName && /^(Promise|PromiseLike)$/.test(declared.typeName.name || ''))) r = 'promise'
      else if (fn.generator) r = 'value'
      else {
        const block = fn.body && fn.body.type === 'BlockStatement'
        const ks = (block ? ownReturns(fn).map(x => x.argument) : [fn.body]).map(a => a ? exprKind(a, depth) : 'null')
        if (block && listCompletes(fn.body.body)) ks.push('null')
        const vals = ks.filter(k => k !== 'null')
        r = !vals.length ? 'none' : ks.includes('null') || ks.includes('maybe') ? 'maybe-null' : vals.every(k => k === 'promise') ? 'promise' : 'value'
      }
      kinds.set(fn, r)
      return r
    }

    // 1. Unreachable statements and missing returns, per statement list and function.
    function lists(node, fn) {
      if (!node || typeof node.type !== 'string') return
      const body = node.type === 'BlockStatement' || node.type === 'Program' || node.type === 'StaticBlock' ? node.body : node.type === 'SwitchCase' ? node.consequent : null
      if (body) {
        for (let i = 0; i < body.length - 1; i++) {
          if (completes(body[i])) continue
          const next = body.slice(i + 1).find(s => !/^(FunctionDeclaration|EmptyStatement|TSInterfaceDeclaration|TSTypeAliasDeclaration|TSDeclareFunction|TSModuleDeclaration|TSEnumDeclaration|ClassDeclaration)$/.test(s.type) &&
            !(s.type === 'VariableDeclaration' && s.kind === 'var' && s.declarations.every(d => !d.init)))
          if (next) {
            const stop = body[i].type.replace('Statement', '').toLowerCase()
            add(lineOf(next), 'Logic', 'medium', 'likely', 'Unreachable code',
              /^(return|throw|break|continue)$/.test(stop) ? 'Line ' + (lineOf(body[i]) + 1) + ' always leaves with ' + stop + ', so this never runs.' : 'Every path through line ' + (lineOf(body[i]) + 1) + ' leaves the block, so this never runs.',
              'Code that cannot run is either dead or a sign that an earlier exit is in the wrong place.', 'Delete it, or move the exit so this code runs when it should.', '', 'unreachable-code')
          }
          break
        }
      }
      for (const [, c] of children(node)) lists(c, FUNCTION.test(c.type) ? c : fn)
      // TypeScript only: plain JavaScript returns undefined on purpose too often (TypeScript itself enforces this for typed code).
      if (/^tsx?$/.test(ext) && FUNCTION.test(node.type) && node.body && node.body.type === 'BlockStatement' && !node.generator && node.kind !== 'constructor' && node.kind !== 'set') {
        const rs = ownReturns(node), last = node.body.body[node.body.body.length - 1]
        const delegating = rs.filter(x => x.argument).every(x => /^(CallExpression|AwaitExpression|UnaryExpression)$/.test(x.argument.type) && (x.argument.type !== 'UnaryExpression' || x.argument.operator === 'void'))
        // Intended patterns: bare "return;" elsewhere or only "return f()" early exits (a function used
        // for its effects), a search loop at the end (falling out means "not found"), and a final call
        // that never returns (assertNever, fail, unreachable...).
        const callback = parents && parents.get(node) && parents.get(node).type === 'CallExpression' && parents.get(node).arguments.includes(node)
        // In TypeScript a switch with no default whose cases all return is usually exhaustive over a union type.
        const exhaustive = /^tsx?$/.test(ext) && last && last.type === 'SwitchStatement' && !last.cases.some(c => !c.test) && last.cases.length &&
          !listCompletes(last.cases[last.cases.length - 1].consequent) && !breaksOut(last, null)
        const intended = rs.some(x => !x.argument) || (delegating && callback) || exhaustive || (last && /^(For|ForIn|ForOf|While|DoWhile)Statement$/.test(last.type)) ||
          (last && last.type === 'ExpressionStatement' && last.expression.type === 'CallExpression' &&
            /(?:^|\.)(assertNever|assertUnreachable|unreachable|fail|panic|exhaustive\w*|never\w*|throw\w*)$/i.test(text.slice(last.expression.callee.start, last.expression.callee.end)))
        if (rs.some(x => x.argument) && !intended && listCompletes(node.body.body) && !returnTypeAllowsEmpty(node)) {
          const name = node.id ? node.id.name : node.key && (node.key.name || node.key.value) || 'This function'
          add(lineOf(node.body) + (node.body.loc.end.line - node.body.loc.start.line), 'Logic', 'medium', 'likely', 'Missing return',
            name + ' returns a value on some paths but can reach its end without one, so callers then get undefined.',
            'The undefined result usually breaks something later, far from this function.', 'Return a value at the end too, or make every path return.', '', 'missing-return')
        }
      }
    }
    lists(ast, null)

    // 2. Constant values: comparing a const literal with a literal it can never equal.
    const alreadyConstant = new Set()
    const literal = n => n && (n.type === 'StringLiteral' || n.type === 'NumericLiteral' || n.type === 'BooleanLiteral') ? n : (n && n.type === 'TemplateLiteral' && !n.expressions.length ? {type: 'StringLiteral', value: n.quasis[0].value.cooked} : null)
    const constValue = id => {
      if (!id || id.type !== 'Identifier') return null
      const ref = tree.refOf.get(id)
      const d = ref && ref.decl
      if (!d || d.kind !== 'const' || d.redeclared || !d.init) return null
      if (d.declarator && d.declarator.id.typeAnnotation) return null  // a declared wider type
      return literal(d.init)
    }
    const shown = l => l.type === 'StringLiteral' ? JSON.stringify(l.value) : String(l.value)
    const boundary = boundaries(tree, add, src, text)
    ;(function walk(n) {
      if (!n || typeof n.type !== 'string') return
      boundary(n)
      if (n.type === 'BinaryExpression' && /^(===|!==|==|!=)$/.test(n.operator)) {
        for (const [a, b] of [[n.left, n.right], [n.right, n.left]]) {
          const v = constValue(a), lit = literal(b)
          if (v && lit && (v.type !== lit.type || v.value !== lit.value) && !(n.operator.length === 2 && v.type !== lit.type)) {
            const always = n.operator[0] === '!' ? 'true' : 'false'
            alreadyConstant.add(lineOf(n))
            add(lineOf(n), 'Logic', 'high', 'likely', 'Condition is always ' + always,
              a.name + ' is the constant ' + shown(v) + ', so comparing it with ' + shown(lit) + ' is always ' + always + '.',
              always === 'false' ? 'The guarded code never runs.' : 'The check never stops anything.', 'Compare the variable you meant, or change the constant.', '', 'constant-comparison')
            break
          }
        }
      }
      if (n.type === 'SwitchStatement') {
        const v = constValue(n.discriminant)
        if (v) for (const c of n.cases) {
          const lit = literal(c.test)
          if (lit && (lit.type !== v.type || lit.value !== v.value)) {
            add(lineOf(c), 'Logic', 'high', 'likely', 'Case can never match',
              n.discriminant.name + ' is the constant ' + shown(v) + ', so case ' + shown(lit) + ' never runs.', 'Code under this case is dead.',
              'Switch on the value you meant, or remove the case.', '', 'constant-comparison')
            break
          }
        }
      }
      for (const [, c] of children(n)) walk(c)
    })(ast)

    // 3. Calls: an async function's Promise tested as a condition, a void result used as a value.
    // Every export name of every local binding: one function can be exported under several
    // names (export function f; export default f; export {f as g}), so names never overwrite.
    const exported = new Map()  // local name -> Set of export names
    const exportAs = (local, name) => { if (!exported.has(local)) exported.set(local, new Set()); exported.get(local).add(name) }
    const nameOf = x => x && (x.name || x.value)
    for (const s of ast.program.body) {
      if ((s.type === 'ExportNamedDeclaration' && s.exportKind === 'type') || (s.type === 'ExportAllDeclaration' && s.exportKind === 'type')) continue
      const d = s.type === 'ExportNamedDeclaration' || s.type === 'ExportDefaultDeclaration' ? s.declaration : null
      const isDefault = s.type === 'ExportDefaultDeclaration'
      if (d && /^(FunctionDeclaration|ClassDeclaration)$/.test(d.type) && d.id) exportAs(d.id.name, isDefault ? 'default' : d.id.name)
      if (d && d.type === 'VariableDeclaration') for (const x of d.declarations) if (x.id.type === 'Identifier') exportAs(x.id.name, x.id.name)
      if (isDefault && d && d.type === 'Identifier') exportAs(d.name, 'default')
      // export default async function () {} and export default () => ...
      if (isDefault && d && /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(d.type) && !d.id) {
        const f = fnFacts(d)
        if (f && !f.generator) facts.fns.default = {async: f.async, returns: returnKind(d), returnsValue: f.returnsValue, alwaysThrows: f.alwaysThrows, line: lineOf(d)}
      }
      if (s.type === 'ExportNamedDeclaration' && !s.declaration) for (const sp of s.specifiers) {
        if (sp.exportKind === 'type') continue
        const out = nameOf(sp.exported)
        if (s.source) {
          // export {a as b} from './x', export {default as b} from './x'
          if (sp.type === 'ExportSpecifier') facts.reexports[out] = {spec: s.source.value, name: nameOf(sp.local)}
          continue
        }
        const local = nameOf(sp.local), dl = tree.root.names.get(local)
        // import {a as c} from './x'; export {c as d}: the function lives in ./x
        if (dl && dl.kind === 'import' && dl.source && dl.imported !== '*') facts.reexports[out] = {spec: dl.source, name: dl.imported}
        else exportAs(local, out)
      }
      if (s.type === 'ExportAllDeclaration' && !s.exported) facts.stars.push(s.source.value)
    }
    for (const [local, names] of exported) {
      const d = tree.root.names.get(local), fn = functionOf(d)
      const f = fn && fnFacts(fn)
      if (f && !f.generator) for (const name of names) facts.fns[name] = {async: f.async, returns: returnKind(fn), returnsValue: f.returnsValue, alwaysThrows: f.alwaysThrows, line: lineOf(fn)}
    }
    const callName = c => c.type === 'Identifier' ? c.name : (c.type === 'MemberExpression' && !c.computed && c.object.type === 'Identifier' && c.property.type === 'Identifier') ? c.object.name + '.' + c.property.name : null
    ;(function walk(n, scope) {
      if (!n || typeof n.type !== 'string') return
      const s = scopeOfNode.get(n) || scope
      if (n.type === 'CallExpression' && !n.optional && n.callee.type === 'MemberExpression' && n.callee.object.type === 'ThisExpression' && !n.callee.computed && n.callee.property.type === 'Identifier') {
        // this.method(): a method of the enclosing class (not overridden in a subclass we can see).
        const how = useOf(n, parents)
        const cls = enclosingClass(n, parents), m = cls && methodOf(cls, n.callee.property.name)
        if (how && how !== 'then' && m && !m.static) { const f = fnFacts(m), pr = returnKind(m) === 'promise'; checkCall(n, 'this.' + n.callee.property.name, how, {...f, async: f.async || pr, promiseOnly: !f.async && pr}, lineOf(m) + 1, add, true) }
      }
      if (n.type === 'CallExpression' && !n.optional) {
        const name = callName(n.callee)
        const how = name && useOf(n, parents)
        if (how && how !== 'then') {
          const head = name.split('.')[0], d = lookup(s, head)
          if (d && d.kind === 'import') facts.uses.push({line: lineOf(n), name, how})
          const fn = !name.includes('.') && functionOf(d), f = fn && fnFacts(fn)
          if (f) checkCall(n, name, how, {...f, async: f.async || returnKind(fn) === 'promise', promiseOnly: !f.async && returnKind(fn) === 'promise'}, lineOf(fn) + 1, add)
        }
      }
      for (const [, c] of children(n)) walk(c, s)
    })(ast, tree.root)

    // 4. Data flow: a value stored and then overwritten before anything reads it.
    deadStores(ast, tree, add, lineOf)

    // 5. Values along each path (flow above): Promises kept in variables, values read before they are
    // assigned, null read as an object, comparisons that fold to a constant, division by zero.
    const fl = flow(ast, tree, ext, {lineOf, src, returnKind, enclosingClass: n => enclosingClass(n, parents), methodOf})
    const parentOf = n => { let p = parents.get(n); while (p && /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression)$/.test(p.type)) { n = p; p = parents.get(p) } return [p, n] }
    const literalNode = n => { n = unwrapX(n); return n && /^(StringLiteral|NumericLiteral|BooleanLiteral|NullLiteral)$/.test(n.type) }
    const nilNode = n => { n = unwrapX(n); return n && (n.type === 'NullLiteral' || (global(n) && n.name === 'undefined')) }
    const shownValue = v => v.k === 'str' ? JSON.stringify(v.v) : String(v.v)
    const reported = new Set()
    const once = (rule, line) => { const k = rule + ':' + line; if (reported.has(k)) return false; reported.add(k); return true }
    for (const [id, v] of fl.reads) {
      const [p, node] = parentOf(id)
      if (!p) continue
      const line = lineOf(id)
      const how = useOf(id, parents)
      const isMember = (p.type === 'MemberExpression' && p.object === node && !p.optional) || (p.type === 'CallExpression' && p.callee === node)
      const equality = p.type === 'BinaryExpression' && /^(===|!==|==|!=)$/.test(p.operator)
      if (v.k === 'promise' && v.origin) {
        const other = p.left === node ? p.right : p.left
        // A known Promise never equals a plain value, and is never null or undefined.
        const nilCompare = equality && nilNode(other)
        const literalCompare = equality && (literalNode(other) || nilCompare)
        // promise.status = 'pending' and later reads of such fields are the thenable pattern (React and others).
        const write = how === 'member' && (() => { const up = parents.get(p); return up && ((up.type === 'AssignmentExpression' && up.left === p) || (up.type === 'UpdateExpression')) })()
        const decorated = how === 'member' && (/^(new Promise|Promise\.)/.test(v.origin.name) || (() => { const d = tree.refOf.get(id).decl; return d && d.refs.some(r => { const [mp] = parentOf(r.node); const up = mp && parents.get(mp); return mp && mp.type === 'MemberExpression' && up && up.type === 'AssignmentExpression' && up.left === mp }) })())
        if ((how === 'condition' || (how === 'member' && !write && !decorated) || literalCompare) && once('promise-misuse', line)) {
          const from = /^(new Promise|fetch|Promise\.)/.test(v.origin.name) || /\.(then|catch|finally)$/.test(v.origin.name) ? ', which is a Promise' : v.origin.async ? ', and ' + v.origin.name + ' is async (line ' + (v.origin.line + 1) + '), so ' + id.name + ' is a Promise' : ', and ' + v.origin.name + ' returns a Promise (line ' + (v.origin.line + 1) + ')'
          add(line, 'Bug risk', 'high', 'likely', how === 'member' ? 'Property read from a Promise' : 'Promise used as a condition',
            id.name + ' holds the result of ' + (v.origin.name === 'new Promise' ? 'new Promise()' : v.origin.name + '()') + from + (how === 'member' ? ', not the value it resolves to.' : nilCompare ? ', which is never null or undefined.' : literalCompare ? ', which never equals a plain value.' : ', which is always truthy.'),
            how === 'member' ? 'The property is undefined, so the code after it works with the wrong value.' : 'The check always gives the same answer, whatever the function decides.',
            'Await the call where ' + id.name + ' is set (inside an async function), or use .then().', '', 'promise-misuse')
        }
      } else if (v.k === 'call' && (how === 'condition' || how === 'member')) {
        facts.uses.push({line, name: v.name, how, via: id.name, callLine: v.line})
      } else if (v.k === 'nullish' && v.uninit) {
        // Object fields ({ x }) and await x often pass "not set yet" on purpose; uses that throw or hand the value to a call do not.
        const guarded = how === 'condition' || equality || (p.type === 'LogicalExpression') || (p.type === 'UnaryExpression' && p.operator === 'typeof') ||
          (p.type === 'ObjectProperty' && p.value === node) || p.type === 'AwaitExpression' || p.type === 'ReturnStatement'
        if (!guarded && once('uninitialized', line))
          add(line, 'Bug risk', isMember ? 'high' : 'medium', 'likely', 'Variable used before it is assigned',
            id.name + ' is declared without a value and nothing assigns it on any path before this line, so it is undefined here' + (isMember ? ' and reading from it throws a TypeError.' : '.'),
            'An assignment is missing, or it happens on a path that does not lead here.', 'Assign ' + id.name + ' before this line, or give it a starting value.', '', 'uninitialized')
      } else if (v.k === 'nullish' && isMember) {
        const what = !('v' in v) ? 'null or undefined' : v.v === null ? 'null' : 'undefined'
        if (once('null-dereference', line))
          add(line, 'Bug risk', 'high', 'likely', 'Property read from ' + what,
            id.name + ' is ' + what + ' on every path to this line, so ' + (p.type === 'CallExpression' ? 'calling it' : 'reading from it') + ' throws a TypeError.',
            'The code after this line never runs.', 'Assign ' + id.name + ' first, or check it before use (' + id.name + '?.).', '', 'null-dereference')
      }
      // Reads of a "maybe null" result (a local function that returns null or undefined on some paths)
      // are not reported: on 1.31M lines of real JavaScript most were guarded in ways this analysis does
      // not follow (a null test kept in another variable, typeof checks, invariants). The value kind
      // still feeds return-type propagation.
    }
    // Comparisons that always give the same answer because of values known along this path.
    const typed = n => { let hit = false; (function w(x) { if (hit || !x || typeof x.type !== 'string') return; if (x.type === 'Identifier') { const d = tree.refOf.get(x) && tree.refOf.get(x).decl; if (d && d.declarator && d.declarator.id.typeAnnotation) hit = true } for (const [, c] of children(x)) w(c) })(n); return hit }
    const hasRead = n => { let hit = false; (function w(x) { if (hit || !x || typeof x.type !== 'string') return; if (x.type === 'Identifier' && fl.reads.has(x)) hit = true; for (const [, c] of children(x)) w(c) })(n); return hit }
    for (const [n, c] of fl.compares) {
      const line = lineOf(n)
      if (reported.has('constant-comparison:' + line) || alreadyConstant.has(line)) continue
      if (!hasRead(n) || typed(n) || (literalNode(n.left) && literalNode(n.right))) continue
      // "Always true" because an enclosing check already established the value: a redundant
      // restatement (else if (x === 1) after if (x !== 1)), not a bug.
      if (c.value && [c.a, c.b].some(v => v && v.nar)) continue
      // Two named constants compared with each other: a deliberate sanity check on configuration.
      const ids = []; (function w(x) { if (!x || typeof x.type !== 'string') return; if (x.type === 'Identifier' && fl.reads.has(x)) ids.push(x); for (const [, k] of children(x)) w(k) })(n)
      if (ids.length >= 2 && ids.every(x => { const d = tree.refOf.get(x).decl; return d && d.kind === 'const' && d.scope.kind === 'program' })) continue
      const p = parents.get(n)
      if (p && p.type === 'LogicalExpression' || (p && p.type === 'UnaryExpression')) { /* still a fixed answer */ }
      once('constant-comparison', line)
      const known = [n.left, n.right].map(x => unwrapX(x)).find(x => x.type === 'Identifier' && fl.reads.has(x) && 'v' in (fl.reads.get(x) || {}))
      add(line, 'Logic', 'high', 'likely', 'Condition is always ' + c.value,
        (known ? known.name + ' is always ' + shownValue(fl.reads.get(known)) + ' here, so ' : 'The values on both sides are fixed here, so ') + src(n) + ' is always ' + c.value + '.',
        c.value ? 'The check never stops anything.' : 'The guarded code never runs.', 'Compare the value you meant, or remove the check.', '', 'constant-comparison')
    }
    for (const [n] of fl.zeros || []) {
      const line = lineOf(n), name = unwrapX(n.right).name
      if (reported.has('divide-by-zero:' + line) || typed(n.right)) continue
      once('divide-by-zero', line)
      add(line, 'Bug risk', 'high', 'likely', n.operator === '%' ? 'Remainder by zero' : 'Divides by zero',
        name + ' is always 0 here, so ' + src(n) + (n.operator === '%' ? ' is always NaN.' : ' is Infinity or NaN.'),
        'JavaScript doesn\'t throw on this; the bad number spreads quietly into later results.', 'Check for 0 before dividing, or use the value you meant.', '', 'divide-by-zero')
    }
    return facts
  }

  // Index and arithmetic slips visible in the syntax tree alone.
  function boundaries(tree, add, src, text) {
    const {parents} = tree
    // A suggestion is the whole source line with one range replaced (the engine re-parses the file
    // with it before showing it). Ranges that span lines get no suggestion.
    const lineEdit = (from, to, repl) => {
      if (from.loc.start.line !== to.loc.end.line) return ''
      // Leave commented ranges for manual review. Comments outside the edit stay in place.
      if (text.slice(from.start, to.end).includes('/*') &&
          tree.root.node.comments?.some(c => c.start >= from.start && c.end <= to.end)) return ''
      const a = text.lastIndexOf('\n', from.start - 1) + 1, b = text.indexOf('\n', to.end)
      return {line: (text.slice(a, from.start) + repl + text.slice(to.end, b < 0 ? text.length : b)).replace(/\r$/, '')}
    }
    const unwrap = n => { while (n && /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression|TSTypeAssertion)$/.test(n.type)) n = n.expression; return n }
    // A built-in name only counts when nothing in scope declares it (const Math = {...} is not Math).
    const isGlobal = id => !(tree.refOf.get(id) && tree.refOf.get(id).decl)
    const plain = n => { n = unwrap(n); return n.type === 'Identifier' || n.type === 'ThisExpression' || (n.type === 'MemberExpression' && !n.computed && plain(n.object)) }
    const lengthOf = (n, of) => { n = unwrap(n); return n.type === 'MemberExpression' && !n.computed && n.property.name === 'length' && plain(n.object) && (!of || src(n.object) === src(of)) }
    const num = n => { n = unwrap(n); if (n.type === 'NumericLiteral' || (n.type === 'Literal' && typeof n.value === 'number')) return n.value; if (n.type === 'UnaryExpression' && n.operator === '-') { const v = num(n.argument); return v === null ? null : -v } return null }
    const isWrite = n => { const p = parents.get(n); return p && ((p.type === 'AssignmentExpression' && p.left === n) || (p.type === 'UpdateExpression') || (p.type === 'UnaryExpression' && p.operator === 'delete')) }
    const mathCall = (n, name) => { n = unwrap(n); return n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.object.type === 'Identifier' && n.callee.object.name === 'Math' && isGlobal(n.callee.object) && n.callee.property.name === name ? n : null }
    const done = new Set()
    const report = (n, ...rest) => { const line = n.loc.start.line - 1; if (done.has(line)) return; done.add(line); add(line, ...rest) }  // add() takes 0-based lines
    const numOf = n => num(n)
    const isName = (n, name) => { n = unwrap(n); return n.type === 'Identifier' && n.name === name }
    const minusOne = (n, arr) => { n = unwrap(n); return n.type === 'BinaryExpression' && n.operator === '-' && lengthOf(n.left, arr) && numOf(n.right) === 1 }
    // Comparison of the index with a value, turned so the index is on the left: [op, other] or null.
    const FLIP = {'<': '>', '>': '<', '<=': '>=', '>=': '<=', '===': '===', '==': '==', '!==': '!==', '!=': '!='}
    const cmp = (t, name) => { t = unwrap(t); if (t.type !== 'BinaryExpression' || !FLIP[t.operator]) return null
      if (isName(t.left, name)) return [t.operator, t.right]
      if (isName(t.right, name)) return [FLIP[t.operator], t.left]
      return null }
    // Is the condition true when the index equals a.length (a non-empty array)?
    const admitsLength = (t, name, arr) => { t = unwrap(t)
      if (isName(t, name)) return true
      if (t.type === 'LogicalExpression' && t.operator === '&&') return admitsLength(t.left, name, arr) && admitsLength(t.right, name, arr)
      const c = cmp(t, name)
      if (!c) return false
      const [op, other] = c, k = numOf(other)
      if (lengthOf(other, arr)) return op === '<=' || op === '>=' || op === '===' || op === '=='
      if (k === null) return false
      return op === '>=' ? k <= 1 : op === '>' ? k < 1 : op === '!==' || op === '!=' ? k <= 0 : false }
    // Does the condition still hold at index 0? null when it isn't a simple lower bound.
    const admitsZero = (t, name) => { t = unwrap(t)
      if (isName(t, name)) return false
      const c = cmp(t, name), k = c && numOf(c[1])
      if (!c || k === null) return null
      return c[0] === '>=' ? k <= 0 : c[0] === '>' ? k < 0 : c[0] === '!==' || c[0] === '!=' ? k !== 0 : null }
    const stepOne = (u, name) => { u = unwrap(u)
      if (u.type === 'UpdateExpression') return true
      if (u.operator === '-=') return numOf(u.right) === 1
      return u.type === 'AssignmentExpression' && numOf(unwrap(u.right).right) === 1 }
    // Does the update lower the index?
    const lowers = (u, name) => { u = unwrap(u)
      if (u.type === 'UpdateExpression') return u.operator === '--' && isName(u.argument, name)
      if (u.type === 'AssignmentExpression' && isName(u.left, name)) {
        if (u.operator === '-=') return (numOf(u.right) || 0) > 0
        if (u.operator === '=' && unwrap(u.right).type === 'BinaryExpression') { const r = unwrap(u.right); return r.operator === '-' && isName(r.left, name) && (numOf(r.right) || 0) > 0 }
      }
      if (u.type === 'SequenceExpression') return u.expressions.some(e => lowers(e, name))
      return false }
    // When `test` is true (when === true) or false, is the index known to differ from a.length?
    const excludes = (test, when, name, arr) => { test = unwrap(test)
      if (test.type === 'UnaryExpression' && test.operator === '!') return excludes(test.argument, !when, name, arr)
      if (test.type === 'LogicalExpression') {
        if (test.operator === '&&' && when) return excludes(test.left, true, name, arr) || excludes(test.right, true, name, arr)
        if (test.operator === '||' && !when) return excludes(test.left, false, name, arr) || excludes(test.right, false, name, arr)
        return false
      }
      const c = cmp(test, name)
      if (!c) return false
      const [op, other] = c, isLen = lengthOf(other, arr), lenMinus1 = minusOne(other, arr)
      // index < length, index <= length - 1, index !== length: true means "not length"
      const below = (isLen && (op === '<' || op === '!==' || op === '!=')) || (lenMinus1 && (op === '<=' || op === '<' || op === '===' || op === '=='))
      // index === length, index >= length, index > length - 1: false means "not length"
      // (index > length is false at length itself, so it rules nothing out)
      const atOrAbove = (isLen && (op === '===' || op === '==' || op === '>=')) || (lenMinus1 && (op === '>' || op === '!==' || op === '!='))
      return when ? below : atOrAbove }
    const changes = (s, name) => { let hit = false
      ;(function w(x) { if (hit || !x || typeof x.type !== 'string' || /Function/.test(x.type)) return
        if ((x.type === 'UpdateExpression' && isName(x.argument, name)) || (x.type === 'AssignmentExpression' && isName(x.left, name))) hit = true
        for (const [, c] of children(x)) w(c) })(s)
      return hit }
    // Is this read of a[i] protected, on the way from the loop body down to it?
    const guarded = (access, body, name, arr) => {
      for (let cur = access, p = parents.get(access); cur && cur !== body; cur = p, p = parents.get(p)) {
        if (!p) return false
        if (p.type === 'IfStatement' && cur !== p.test && excludes(p.test, cur === p.consequent, name, arr)) return true
        if (p.type === 'ConditionalExpression' && cur !== p.test && excludes(p.test, cur === p.consequent, name, arr)) return true
        if (p.type === 'LogicalExpression' && cur === p.right && excludes(p.left, p.operator === '&&', name, arr)) return true
        if (p.type === 'WhileStatement' || p.type === 'DoWhileStatement' || p.type === 'ForStatement') { if (cur !== p.test && changes(p, name)) return true }
        const list = p.type === 'BlockStatement' || p.type === 'Program' ? p.body : p.type === 'SwitchCase' ? p.consequent : null
        if (list) for (const s of list) {
          if (s === cur) break
          if (changes(s, name)) return true
          // if (i === a.length) continue;  /  if (i < a.length) { ... } else return;
          if (s.type === 'IfStatement' && ((!completes(s.consequent) && excludes(s.test, false, name, arr)) || (s.alternate && !completes(s.alternate) && excludes(s.test, true, name, arr)))) return true
        }
      }
      return false }
    // The first read of arr[name] in the loop body that nothing on the way to it rules out at
    // name === arr.length (see guarded): a check before it that skips, breaks or returns, an
    // enclosing condition, or a change to the index. A check after the read protects nothing.
    const unguardedRead = (n, name, arr) => {
      let hit = null
      ;(function w(x) { if (hit || !x || typeof x.type !== 'string' || /Function/.test(x.type)) return
        if (x.type === 'MemberExpression' && x.computed && src(x.object) === src(arr) && isName(x.property, name) && !isWrite(x) && !guarded(x, n.body, name, arr)) hit = x
        for (const [, c] of children(x)) w(c) })(n.body)
      return hit
    }
    const loopVar = n => {
      if (n.init.type === 'VariableDeclaration' && n.init.declarations.length === 1 && n.init.declarations[0].id.type === 'Identifier') return [n.init.declarations[0].id.name, n.init.declarations[0].init]
      if (n.init.type === 'AssignmentExpression' && n.init.operator === '=' && n.init.left.type === 'Identifier') return [n.init.left.name, n.init.right]
      return [null, null]
    }
    const raises = (u, name) => { u = unwrap(u)
      if (u.type === 'UpdateExpression') return u.operator === '++' && isName(u.argument, name)
      if (u.type === 'AssignmentExpression' && isName(u.left, name)) {
        if (u.operator === '+=') return (numOf(u.right) || 0) > 0
        if (u.operator === '=' && unwrap(u.right).type === 'BinaryExpression') { const r = unwrap(u.right); return r.operator === '+' && ((isName(r.left, name) && (numOf(r.right) || 0) > 0) || (isName(r.right, name) && (numOf(r.left) || 0) > 0)) }
      }
      if (u.type === 'SequenceExpression') return u.expressions.some(e => raises(e, name))
      return false }
    // for (let i = 0; i <= a.length; i++) whose body reads a[i] on the last pass, when i === a.length.
    const forwardLoop = n => {
      const [name, start] = loopVar(n)
      if (!name || !start || numOf(start) === null || numOf(start) < 0 || !raises(n.update, name)) return
      const t = unwrap(n.test), c = cmp(t, name)
      if (!c || c[0] !== '<=' || !lengthOf(c[1])) return
      const arr = unwrap(c[1]).object
      const hit = unguardedRead(n, name, arr)
      if (!hit) return
      const left = isName(t.left, name)
      report(n, 'Logic', 'high', 'likely', 'Loop runs one step too far', 'The loop runs while ' + name + ' <= ' + src(c[1]) + ', so its last pass reads ' + src(hit) + ', one past the end.',
        'The final pass reads undefined, which can crash or add a bad value.', 'Use < instead of <=.',
        lineEdit(t, t, left ? src(t.left) + ' < ' + src(t.right) : src(t.left) + ' > ' + src(t.right)), 'Loop runs one step too far')
    }
    const reverseLoop = n => {
      const [name, start] = loopVar(n)
      if (!name || !start || !lengthOf(start) || !lowers(n.update, name)) return
      const arr = unwrap(start).object
      if (!admitsLength(n.test, name, arr)) return
      const hit = unguardedRead(n, name, arr)
      if (!hit) return
      // A unit-step correction visits every item once. Even a test that admits 0
      // can also admit negative indices (i >= -1 or i !== -2).
      const zero = admitsZero(n.test, name), simple = zero !== null && stepOne(n.update, name)
      const init = text.slice(n.init.start, start.start) + src(start) + ' - 1' + text.slice(start.end, n.init.end)
      const header = init + '; ' + name + ' >= 0; ' + src(n.update)
      const items = src(arr) + '.length - 1 down to 0'
      report(n, 'Logic', 'high', 'likely', 'Loop starts one past the end', 'The loop starts at ' + src(start) + ' and reads ' + src(hit) + ' before lowering ' + name + ', so its first pass reads past the end.',
        zero ? 'The first item read is undefined.' : 'The first item read is undefined, and ' + src(arr) + '[0] is never read.',
        'Start at ' + src(start) + ' - 1 and continue while ' + name + ' >= 0, so the loop reads ' + items + '.',
        simple ? lineEdit(n.init, n.update, header) : '', 'index-past-end')
    }
    const check = n => {
      // arr[arr.length] read: always undefined (writing there appends, which is fine).
      if (n.type === 'MemberExpression' && n.computed && plain(n.object) && lengthOf(n.property, n.object) && !isWrite(n))
        report(n, 'Logic', 'high', 'likely', 'Reads one past the end', src(n) + ' is always undefined: the last item is at ' + src(n.object) + '[' + src(n.object) + '.length - 1].',
          'Code after this works with undefined instead of the last item.', 'Use .length - 1, or .at(-1).', lineEdit(n, n, src(n.object) + '[' + src(n.object) + '.length - 1]'), 'index-past-end')
      // A loop counting down from a.length whose first pass reads a[i] (a[a.length]) with nothing in between
      // that rules that out: for (let i = a.length; i >= 0; i--) or i > 0, any update that lowers i.
      if (n.type === 'ForStatement' && n.init && n.test && n.update) { reverseLoop(n); forwardLoop(n) }
      // x === NaN is always false: NaN equals nothing. The suggestion wraps the whole other operand,
      // as the tree delimits it (x + y === NaN becomes Number.isNaN(x + y)).
      if (n.type === 'BinaryExpression' && /^[!=]==?$/.test(n.operator)) {
        const isNaNName = x => { x = unwrap(x); return x.type === 'Identifier' && x.name === 'NaN' && isGlobal(x) }
        const l = isNaNName(n.left), r = isNaNName(n.right)
        if (l || r) {
          const other = l ? n.right : n.left, neg = n.operator[0] === '!'
          // Babel omits the outer parentheses of a comma expression from its source range.
          // Keep it a single argument. Only the global Number is known to provide isNaN.
          const arg = other.type === 'SequenceExpression' ? '(' + src(other) + ')' : src(other)
          const localNumber = tree.lookup(tree.scopeOfNode.get(n), 'Number')
          report(n, 'Logic', 'high', 'confirmed', 'Comparison with NaN', 'NaN is not equal to anything, including itself.',
            neg ? 'This comparison is always true.' : 'This comparison is always false.',
            localNumber ? 'Rename the local Number binding before using Number.isNaN(value).' : 'Use Number.isNaN(value).',
            (l && r) || localNumber ? '' : lineEdit(n, n, (neg ? '!' : '') + 'Number.isNaN(' + arg + ')'), 'Comparison with NaN')
        }
        return
      }
      if (n.type !== 'CallExpression' && n.type !== 'VariableDeclarator' && n.type !== 'AssignmentExpression') return
      // Math.max(x) / Math.min(x): a single value is returned unchanged.
      if (n.type === 'CallExpression') for (const which of ['max', 'min']) {
        const c = n.type === 'CallExpression' && mathCall(n, which)
        if (c && c.arguments.length === 1 && c.arguments[0].type !== 'SpreadElement' && !/Array|Spread/.test(c.arguments[0].type))
          report(n, 'Logic', 'medium', 'likely', 'Math.' + which + ' of one value', src(c) + ' just returns ' + src(c.arguments[0]) + '.',
            'A limit was probably meant here and is missing.', 'Add the second value, such as Math.' + which + '(' + src(c.arguments[0]) + ', 0).', '', 'math-single-argument')
      }
      // Clamp with the bounds the wrong way round: Math.min(Math.max(x, 10), 0) is always 0.
      if (n.type === 'CallExpression') for (const [outer, inner] of [['min', 'max'], ['max', 'min']]) {
        const o = n.type === 'CallExpression' && mathCall(n, outer)
        if (!o || o.arguments.length !== 2) continue
        const i = o.arguments.findIndex(a => mathCall(a, inner) && mathCall(a, inner).arguments.length === 2)
        if (i < 0) continue
        const ic = mathCall(o.arguments[i], inner), bOuter = num(o.arguments[1 - i]), bInner = ic.arguments.map(num).find(v => v !== null)
        if (bOuter === null || bInner === undefined || ic.arguments.every(a => num(a) !== null)) continue
        const lo = outer === 'min' ? bInner : bOuter, hi = outer === 'min' ? bOuter : bInner
        if (lo > hi) report(n, 'Logic', 'high', 'likely', 'Clamp bounds are reversed', src(n) + ' is always ' + bOuter + ': the lower bound ' + lo + ' is above the upper bound ' + hi + '.',
          'The value never changes with the input.', 'Swap the two bounds.', '', 'clamp-reversed')
      }
      // mid = lo + hi / 2: division binds first.
      if ((n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init) || (n.type === 'AssignmentExpression' && n.operator === '=' && n.left.type === 'Identifier')) {
        const name = n.type === 'VariableDeclarator' ? n.id.name : n.left.name
        let e = unwrap(n.type === 'VariableDeclarator' ? n.init : n.right)
        // Math.floor(lo + hi / 2), (lo + hi / 2) | 0 and similar roundings
        let rounded = false
        for (let k = 0; k < 2 && e; k++) {
          const rnd = ['floor', 'round', 'trunc', 'ceil'].map(f => mathCall(e, f)).find(Boolean)
          if (rnd && rnd.arguments.length === 1) { e = unwrap(rnd.arguments[0]); rounded = true }
          else if (e.type === 'BinaryExpression' && (e.operator === '|' || e.operator === '>>') && num(e.right) === 0) { e = unwrap(e.left); rounded = true }
        }
        // Parentheses around the whole sum only matter when nothing else wraps it: (lo + hi / 2) | 0 is still wrong.
        if (e && /mid|middle|avg|average|center|centre|half/i.test(name) && e.type === 'BinaryExpression' && e.operator === '+' && (rounded || !(e.extra && e.extra.parenthesized))) {
          const r = e.right
          if (r.type === 'BinaryExpression' && r.operator === '/' && num(r.right) === 2 && !(r.extra && r.extra.parenthesized) && plain(r.left) && plain(e.left))
            report(n, 'Logic', 'high', 'likely', 'Average without parentheses', src(e) + ' divides only ' + src(r.left) + ' by 2, because / runs before +.',
              name + ' ends up past the middle.', 'Write (' + src(e.left) + ' + ' + src(r.left) + ') / 2.', lineEdit(e, e, '(' + src(e.left) + ' + ' + src(r.left) + ') / 2'), 'operator-precedence')
        }
      }
    }
    // Called for every node by analyzeJs's own walk, so no extra pass over the tree.
    return n => { const t = n.type; if (t === 'MemberExpression' || t === 'ForStatement' || t === 'BinaryExpression' || t === 'CallExpression' || t === 'VariableDeclarator' || t === 'AssignmentExpression') check(n) }
  }

  function enclosingClass(n, parents) {
    for (let p = parents.get(n); p; p = parents.get(p)) {
      if (p.type === 'ClassBody') return p
      // A nested plain function has its own this.
      if (p.type === 'FunctionExpression' || p.type === 'FunctionDeclaration') return null
    }
    return null
  }
  function methodOf(body, name) {
    const ms = body.body.filter(m => (m.type === 'ClassMethod' || m.type === 'TSDeclareMethod') && !m.computed && m.key && (m.key.name || m.key.value) === name)
    // A field holding a function (load = async () => ...), when nothing in the class assigns this.load again.
    if (!ms.length) {
      const fs = body.body.filter(m => m.type === 'ClassProperty' && !m.computed && !m.static && m.key && (m.key.name || m.key.value) === name)
      if (fs.length !== 1 || !fs[0].value || !/^(ArrowFunctionExpression|FunctionExpression)$/.test(fs[0].value.type)) return null
      let reassigned = false
      ;(function w(x) { if (reassigned || !x || typeof x.type !== 'string') return
        if (x.type === 'AssignmentExpression' && x.left.type === 'MemberExpression' && x.left.object.type === 'ThisExpression' && !x.left.computed && x.left.property.name === name) reassigned = true
        for (const [, c] of children(x)) w(c) })(body)
      return reassigned ? null : fs[0].value
    }
    // Overloads, getters or abstract members: unclear, skip.
    if (ms.length !== 1 || ms[0].type !== 'ClassMethod' || ms[0].kind !== 'method' || ms[0].abstract) return null
    return ms[0]
  }
  function checkCall(n, name, how, f, defLine, add, method = false) {
    const line = n.loc.start.line - 1
    // A method's "returns nothing" can change in a subclass, so only the Promise checks apply to methods.
    // Generators always return an iterator.
    if ((method && !f.async) || f.generator) return
    if (f.async && (how === 'condition' || how === 'member')) {
      add(line, 'Bug risk', 'high', 'likely', how === 'condition' ? 'Promise used as a condition' : 'Property read from a Promise',
        name + (f.promiseOnly ? ' returns a Promise (line ' + defLine + ')' : ' is async (line ' + defLine + '), so it returns a Promise') + (how === 'condition' ? ', which is always truthy.' : ', not the value it resolves to.'),
        how === 'condition' ? 'The check always passes, whatever the function decides.' : 'The property is undefined, so the code after it works with the wrong value.',
        'Add await (inside an async function), or use .then().', '', 'promise-misuse')
    } else if (!f.async && !f.returnsValue && !f.alwaysThrows && (how === 'condition' || how === 'value' || how === 'member')) {
      add(line, 'Bug risk', 'medium', 'likely', 'Result of a function that returns nothing',
        name + ' (line ' + defLine + ') never returns a value, so this ' + (how === 'condition' ? 'test is always false.' : 'gets undefined.'),
        'A missing return in the function, or a call to the wrong function, usually explains this.', 'Return the value from ' + name + ', or stop using its result.', '', 'void-result')
    }
  }

  function deadStores(ast, tree, add, lineOf) {
    const local = id => {
      const ref = tree.refOf.get(id)
      const d = ref && ref.decl
      return d && (d.kind === 'let' || d.kind === 'var' || d.kind === 'param') && !d.captured && d.scope.kind !== 'program' ? d : null
    }
    const trivial = n => !n || /^(NullLiteral|NumericLiteral|StringLiteral|BooleanLiteral|ArrayExpression|ObjectExpression|TemplateLiteral)$/.test(n.type) && (n.type !== 'ArrayExpression' || !n.elements.length) && (n.type !== 'ObjectExpression' || !n.properties.length) || n.type === 'Identifier' && n.name === 'undefined' || n.type === 'UnaryExpression' && (n.operator === '-' && n.argument.type === 'NumericLiteral' || n.operator === 'void')
    const mentions = (node, d) => d.refs.some(r => (!r.write || r.write === 'update') && r.node.start >= node.start && r.node.end <= node.end)
    const writesIn = (node, d) => d.refs.some(r => r.write && r.node.start >= node.start && r.node.end <= node.end)
    const insideTry = n => { for (let p = tree.parents.get(n); p; p = tree.parents.get(p)) { if (p.type === 'TryStatement') return true; if (FUNCTION.test(p.type)) return false } return false }
    const store = s => {
      // x = <expr>;  or  let x = <expr>;  with a single identifier target
      if (s.type === 'ExpressionStatement' && s.expression.type === 'AssignmentExpression' && s.expression.operator === '=' && s.expression.left.type === 'Identifier')
        return {id: s.expression.left, value: s.expression.right}
      if (s.type === 'VariableDeclaration' && s.declarations.length === 1 && s.declarations[0].id.type === 'Identifier' && s.declarations[0].init)
        return {id: s.declarations[0].id, value: s.declarations[0].init, decl: true}
      return null
    }
    ;(function walk(n) {
      if (!n || typeof n.type !== 'string') return
      const body = n.type === 'BlockStatement' ? n.body : null
      if (body && !insideTry(n)) {
        for (let i = 0; i < body.length; i++) {
          const first = store(body[i])
          if (!first || trivial(first.value)) continue
          const d = first.decl ? tree.declOf.get(first.id) : local(first.id)
          if (!d || d.captured || (d.kind !== 'let' && d.kind !== 'var' && d.kind !== 'param') || d.scope.kind === 'program') continue
          for (let j = i + 1; j < body.length; j++) {
            const s = body[j], second = store(s)
            if (second && !second.decl && second.id.name === d.name && local(second.id) === d) {
              if (mentions(second.value, d)) break
              add(lineOf(body[i]), 'Logic', 'medium', 'likely', 'Value overwritten before it is read',
                d.name + ' is set here and set again on line ' + (lineOf(s) + 1) + ' before anything reads it.',
                'The first value is lost, which often means a line uses the wrong variable or a step was left out.', 'Use the first value, remove it, or assign to the variable you meant.', '', 'dead-store')
              break
            }
            // Anything that may read it, branch, or leave ends the straight line.
            if (s.type !== 'ExpressionStatement' && s.type !== 'VariableDeclaration') break
            if (mentions(s, d) || writesIn(s, d)) break
          }
        }
      }
      for (const [, c] of children(n)) walk(c)
    })(ast)
  }

  // ---- Python: statements after return, raise, continue or break in the same block
  function analyzePython(lines, add) {
    // Logical lines: join bracket continuations and backslashes.
    const logical = []
    let depth = 0, start = -1
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]
      if (start < 0) { if (!l.trim() || /^\s*#/.test(l)) continue; start = i }
      for (const ch of l) { if ('([{'.includes(ch)) depth++; else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1) }
      if (depth === 0 && !/\\\s*$/.test(l)) { logical.push({line: start, indent: lines[start].match(/^\s*/)[0].length, text: lines[start].trim()}); start = -1 }
    }
    for (let k = 0; k < logical.length - 1; k++) {
      const a = logical[k]
      const m = /^(return|raise|continue|break)\b/.exec(a.text)
      if (!m || /;/.test(a.text)) continue
      const b = logical[k + 1]
      if (b.indent !== a.indent) continue
      if (/^(def|class|async\s+def|@)/.test(b.text)) continue
      // A lone pass or ... after the exit is filler, not lost code.
      if (/^(pass|\.\.\.)$/.test(b.text)) continue
      // Not after a one-line compound header (if x: return) at the same indent.
      add(b.line, 'Logic', 'medium', 'likely', 'Unreachable code',
        'Line ' + (a.line + 1) + ' always leaves with ' + m[1] + ', so this never runs.',
        'Code that cannot run is either dead or a sign that an earlier exit is in the wrong place.', 'Delete it, or move the exit so this code runs when it should.', '', 'unreachable-code')
    }
  }

  return {parse, syntaxError, analyzeJs, analyzePython, analyzeTree, completes}
})()
