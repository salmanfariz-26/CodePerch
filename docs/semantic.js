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
  function parse(text, ext) {
    const babel = globalThis.babelParser
    if (!babel) return null
    const plugins = ext === 'ts' || ext === 'mts' || ext === 'cts' ? ['typescript'] : ext === 'tsx' ? ['typescript', 'jsx'] : ['jsx']
    const options = {sourceType: 'module', plugins, errorRecovery: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true,
      allowImportExportEverywhere: true, allowUndeclaredExports: true, allowNewTargetOutsideFunction: true, allowSuperOutsideMethod: true, attachComment: false}
    try {
      const ast = babel.parse(text, options)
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

  // ---- the checks
  function analyzeJs(text, ext, add) {
    const r = parse(text, ext)
    if (!r || !r.ast || r.errors.some(e => !NOT_SYNTAX.test(e.reasonCode || ''))) return null
    const ast = r.ast
    const tree = analyzeTree(ast)
    const {parents, lookup, scopeOfNode} = tree
    const lineOf = n => n.loc ? n.loc.start.line - 1 : 0
    const src = n => text.slice(n.start, n.end)
    const facts = {fns: {}, uses: []}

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
    ;(function walk(n) {
      if (!n || typeof n.type !== 'string') return
      if (n.type === 'BinaryExpression' && /^(===|!==|==|!=)$/.test(n.operator)) {
        for (const [a, b] of [[n.left, n.right], [n.right, n.left]]) {
          const v = constValue(a), lit = literal(b)
          if (v && lit && (v.type !== lit.type || v.value !== lit.value) && !(n.operator.length === 2 && v.type !== lit.type)) {
            const always = n.operator[0] === '!' ? 'true' : 'false'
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
    const exported = new Map()  // local name -> export name
    for (const s of ast.program.body) {
      const d = s.type === 'ExportNamedDeclaration' ? s.declaration : s.type === 'ExportDefaultDeclaration' ? s.declaration : null
      if (d && d.type === 'FunctionDeclaration' && d.id) exported.set(d.id.name, s.type === 'ExportDefaultDeclaration' ? 'default' : d.id.name)
      if (d && d.type === 'VariableDeclaration') for (const x of d.declarations) if (x.id.type === 'Identifier') exported.set(x.id.name, x.id.name)
      if (s.type === 'ExportNamedDeclaration' && !s.source && !s.declaration) for (const sp of s.specifiers) if (sp.local) exported.set(sp.local.name, sp.exported.name || sp.exported.value)
      if (s.type === 'ExportDefaultDeclaration' && s.declaration && s.declaration.type === 'Identifier') exported.set(s.declaration.name, 'default')
    }
    for (const [local, name] of exported) {
      const d = tree.root.names.get(local), fn = functionOf(d)
      const f = fn && fnFacts(fn)
      if (f && !f.generator) facts.fns[name] = {async: f.async, returnsValue: f.returnsValue, alwaysThrows: f.alwaysThrows, line: lineOf(fn)}
    }
    const callName = c => c.type === 'Identifier' ? c.name : (c.type === 'MemberExpression' && !c.computed && c.object.type === 'Identifier' && c.property.type === 'Identifier') ? c.object.name + '.' + c.property.name : null
    ;(function walk(n, scope) {
      if (!n || typeof n.type !== 'string') return
      const s = scopeOfNode.get(n) || scope
      if (n.type === 'CallExpression' && !n.optional && n.callee.type === 'MemberExpression' && n.callee.object.type === 'ThisExpression' && !n.callee.computed && n.callee.property.type === 'Identifier') {
        // this.method(): a method of the enclosing class (not overridden in a subclass we can see).
        const how = useOf(n, parents)
        const cls = enclosingClass(n, parents), m = cls && methodOf(cls, n.callee.property.name)
        if (how && how !== 'then' && m && !m.static) checkCall(n, 'this.' + n.callee.property.name, how, fnFacts(m), lineOf(m) + 1, add, true)
      }
      if (n.type === 'CallExpression' && !n.optional) {
        const name = callName(n.callee)
        const how = name && useOf(n, parents)
        if (how && how !== 'then') {
          const head = name.split('.')[0], d = lookup(s, head)
          if (d && d.kind === 'import') facts.uses.push({line: lineOf(n), name, how})
          const fn = !name.includes('.') && functionOf(d), f = fn && fnFacts(fn)
          if (f) checkCall(n, name, how, f, lineOf(fn) + 1, add)
        }
      }
      for (const [, c] of children(n)) walk(c, s)
    })(ast, tree.root)

    // 4. Data flow: a value stored and then overwritten before anything reads it.
    deadStores(ast, tree, add, lineOf)
    return facts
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
        name + ' is async (line ' + defLine + '), so it returns a Promise' + (how === 'condition' ? ', which is always truthy.' : ', not the value it resolves to.'),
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
