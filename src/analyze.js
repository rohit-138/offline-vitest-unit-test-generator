/*
 * Step 1: static analysis.
 * Parses the pasted source, works out what each function depends on (arguments, this.*,
 * imports, browser globals), what those things look like ("shapes"), which concrete values
 * are interesting for each of them, and which branches exist.
 */
(function (root) {
  'use strict';
  const ts = root.ts;
  const K = ts.SyntaxKind;
  const U = (root.UTGen = root.UTGen || {});

  // ---------------------------------------------------------------- shapes
  let shapeId = 0;
  /** A Shape describes the structure and the candidate values of one input. Shapes that flow into each other are merged. */
  class Shape {
    constructor(name) {
      this.id = ++shapeId;
      this.name = name || '';
      this.parent = null;
      this.kinds = new Set();
      this.lits = [];
      this.lens = new Set();
      this.nulls = new Set();
      this.props = new Map();
      this.cbs = new Map();
      this.types = [];
      this.inst = new Set();
      this.regexes = [];
      this.from = [];
      this.flags = {};
      this.ret = this.elem = this.inner = this.key = this.err = this.json = null;
    }
  }
  const find = (s) => { while (s.parent) s = s.parent; return s; };
  const SUB = ['ret', 'elem', 'inner', 'key', 'err', 'json'];

  function merge(a, b) {
    if (!a || !b) return a || b;
    a = find(a); b = find(b);
    if (a === b) return a;
    b.parent = a;
    if (!a.name) a.name = b.name;
    b.kinds.forEach((k) => a.kinds.add(k));
    b.lits.forEach((v) => addLit(a, v));
    b.lens.forEach((v) => a.lens.add(v));
    b.nulls.forEach((v) => a.nulls.add(v));
    b.inst.forEach((v) => a.inst.add(v));
    a.types.push(...b.types);
    a.regexes.push(...b.regexes);
    a.from.push(...b.from);
    Object.assign(a.flags, b.flags);
    for (const k of SUB) if (b[k]) { const cur = find(a)[k]; if (cur) merge(cur, b[k]); else find(a)[k] = b[k]; }
    for (const [k, v] of b.props) { const t = find(a); if (t.props.has(k)) merge(t.props.get(k), v); else t.props.set(k, v); }
    for (const [k, v] of b.cbs) {
      const t = find(a);
      if (t.cbs.has(k)) v.forEach((s, i) => { const l = t.cbs.get(k); l[i] = l[i] ? merge(l[i], s) : s; });
      else t.cbs.set(k, v);
    }
    return find(a);
  }
  const sameVal = (a, b) => Object.is(a, b);
  function addLit(s, v) {
    s = find(s);
    if (v === null) { s.nulls.add('null'); return; }
    if (v === undefined) { s.nulls.add('undefined'); return; }
    if (!s.lits.some((x) => sameVal(x, v))) s.lits.push(v);
  }
  function kind(s, k) { s = find(s); s.kinds.add(k); return s; }
  function sub(s, field, name) {
    s = find(s);
    if (!s[field]) s[field] = new Shape(name || singular(s.name));
    return find(s[field]);
  }
  const singular = (n) => (/ies$/.test(n) ? n.slice(0, -3) + 'y' : /[^s]s$/.test(n) ? n.slice(0, -1) : n);

  // ---------------------------------------------------------------- knowledge tables
  const words = (t) => new Set(t.trim().split(/\s+/));
  const STR_METHODS = words('toLowerCase toUpperCase toLocaleLowerCase toLocaleUpperCase trim trimStart trimEnd split startsWith endsWith replace replaceAll charAt charCodeAt codePointAt substring substr padStart padEnd localeCompare match matchAll normalize');
  const ARR_CB = words('map filter forEach find findIndex findLast findLastIndex some every reduce reduceRight flatMap sort toSorted');
  const ARR_METHODS = words('push pop shift unshift splice reverse join concat flat fill at toReversed');
  const DATE_METHODS = words('getTime getFullYear getMonth getDate getDay getHours getMinutes getSeconds getMilliseconds toISOString toLocaleDateString toLocaleTimeString toDateString setDate setMonth setFullYear setHours setMinutes getTimezoneOffset getUTCFullYear getUTCMonth getUTCDate getUTCDay getUTCHours');
  const BOOL_NAME = /^(is|has|can|should|was|will|did|allow|show|hide|enable)[A-Z_]|^(valid|invalid|dirty|pristine|touched|untouched|disabled|enabled|pending|loading|loaded|checked|selected|open|opened|closed|visible|hidden|active|required|readonly|expanded|submitted|success|production|ok|confirmed|cancelled|canceled)$/;
  const GLOBAL_STUBS = words('window document localStorage sessionStorage navigator location history confirm alert prompt fetch');
  const JS_GLOBALS = words('Object Array JSON Number String Boolean parseInt parseFloat isNaN isFinite Map Set WeakMap WeakSet Promise RegExp Error TypeError RangeError SyntaxError ReferenceError EvalError URIError AggregateError Symbol Intl encodeURIComponent decodeURIComponent encodeURI decodeURI structuredClone URL URLSearchParams Infinity NaN undefined BigInt Date Math console setTimeout setInterval clearTimeout clearInterval queueMicrotask globalThis arguments Reflect Proxy ArrayBuffer Uint8Array TextEncoder TextDecoder AbortController FormData Blob File FileReader Headers Request Response atob btoa crypto performance requestAnimationFrame');
  const RX_SAME = words('filter tap take takeWhile takeLast skip skipWhile first last find distinctUntilChanged distinct debounceTime throttleTime auditTime sampleTime delay takeUntil takeUntilDestroyed finalize share shareReplay startWith endWith retry retryWhen repeat timeout observeOn subscribeOn publishReplay refCount defaultIfEmpty');
  const RX_FLAT = words('switchMap mergeMap concatMap exhaustMap flatMap');
  const TIMER_RX = words('debounceTime throttleTime auditTime sampleTime delay timer interval timeout bufferTime delayWhen');
  const KNOWN_MODULES = {};
  const known = (m, names) => names.split(' ').forEach((n) => (KNOWN_MODULES[n] = m));
  known('@angular/common/http', 'HttpErrorResponse HttpHeaders HttpParams HttpResponse HttpRequest HttpEventType HttpClient');
  known('@angular/forms', 'FormGroup FormControl FormArray FormBuilder Validators');
  known('@angular/router', 'Router ActivatedRoute NavigationEnd NavigationStart UrlTree');
  known('@angular/core', 'signal computed effect inject EventEmitter ElementRef');
  known('@angular/core/rxjs-interop', 'takeUntilDestroyed toSignal toObservable');

  const RAW = '\u0001';
  const raw = (code) => RAW + code + RAW;
  U.RAW = RAW;
  const isPascal = (n) => /^[A-Z]/.test(n);
  const isUpper = (n) => /^[A-Z][A-Z0-9_]+$/.test(n);

  // ---------------------------------------------------------------- parsing
  const blank = (s) => s.replace(/[^\n\r]/g, ' ');
  const parse = (text) => ts.createSourceFile('input.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  function parseSource(text, hostName) {
    // Decorators are blanked out (same length, so positions stay valid): they only matter to Angular's compiler.
    const strip = (t) => {
      const sf = parse(t);
      const ranges = [];
      const visit = (n) => { if (ts.isDecorator(n)) ranges.push([n.getStart(sf), n.end]); else ts.forEachChild(n, visit); };
      visit(sf);
      ranges.sort((a, b) => b[0] - a[0]).forEach(([s, e]) => { t = t.slice(0, s) + blank(t.slice(s, e)) + t.slice(e); });
      return t;
    };
    let src = strip(text);
    let sf = parse(src);
    if (!sf.parseDiagnostics.length) return { sf, src, wrapped: false };

    // Not valid on its own: probably one or more class methods. Wrap from the first offending statement on.
    const first = sf.parseDiagnostics[0].start;
    const st = sf.statements;
    let i = st.findIndex((s) => s.end >= first);
    if (i < 0) i = st.length - 1;
    const lineOf = (p) => sf.getLineAndCharacterOfPosition(p).line;
    while (i > 0 && lineOf(st[i - 1].end) === lineOf(st[i].getStart(sf))) i--;
    for (const at of [i > 0 ? st[i].getStart(sf) : 0, 0]) {
      const wrappedText = strip(text.slice(0, at) + `class ${hostName} {` + text.slice(at) + '\n}');
      const w = parse(wrappedText);
      if (!w.parseDiagnostics.length) return { sf: w, src: wrappedText, wrapped: true };
    }
    const d = sf.parseDiagnostics[0];
    const pos = sf.getLineAndCharacterOfPosition(d.start);
    throw new Error(`Line ${pos.line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')} Paste a complete function, method or class.`);
  }

  // ---------------------------------------------------------------- goals (branches)
  const short = (n, max = 60) => {
    const t = n.getText().replace(/\s+/g, ' ');
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  };
  const LOGICAL = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken]);
  const LOGICAL_ASSIGN = new Set([K.AmpersandAmpersandEqualsToken, K.BarBarEqualsToken, K.QuestionQuestionEqualsToken]);
  U.LOGICAL = LOGICAL; U.LOGICAL_ASSIGN = LOGICAL_ASSIGN;
  const unparen = (n) => { while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || ts.isSatisfiesExpression(n)) n = n.expression; return n; };

  /** soft goals are nice to have (condition outcomes) but no coverage tool counts them as branches. */
  function collectGoals(fn, sf) {
    const goals = [];
    const add = (id, label, node, soft, dec) => goals.push({ id, label, soft: !!soft, decision: dec, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
    const decide = (node, prefix, suffixT, suffixF, softT, softF) => {
      const id = 'd' + node.getStart(sf) + ':' + node.end;
      add(id + 'T', `${prefix} ${suffixT}`, node, softT, id);
      add(id + 'F', `${prefix} ${suffixF}`, node, softF, id);
    };
    const hit = (node, label, soft) => add('c' + node.getStart(sf) + ':' + node.end, label, node, soft);
    const visit = (n) => {
      if (ts.isIfStatement(n)) decide(n.expression, short(n.expression), 'is truthy', 'is falsy');
      else if (ts.isConditionalExpression(n)) decide(n.condition, short(n.condition), 'is truthy', 'is falsy');
      else if ((ts.isWhileStatement(n) || ts.isDoStatement(n))) decide(n.expression, `loop ${short(n.expression)}`, 'continues', 'ends', false, true);
      else if (ts.isForStatement(n) && n.condition) decide(n.condition, `loop ${short(n.condition)}`, 'runs', 'ends', false, true);
      else if (ts.isForOfStatement(n) || ts.isForInStatement(n)) hit(n.statement, `loop over ${short(n.expression)} runs`);
      else if (ts.isBinaryExpression(n) && LOGICAL.has(n.operatorToken.kind)) {
        const op = n.operatorToken.kind;
        if (op === K.QuestionQuestionToken) decide(n.left, short(n.left), 'has a value', 'is nullish', true, true);
        else decide(n.left, short(n.left), 'is truthy', 'is falsy', true, true);
        hit(n.right, `${short(n.right)} is evaluated`);
      } else if (ts.isBinaryExpression(n) && LOGICAL_ASSIGN.has(n.operatorToken.kind)) hit(n.right, `${short(n.left)} is assigned`);
      else if (ts.isCaseClause(n)) hit(n, `${short(n.parent.parent.expression)} is ${short(n.expression)}`);
      else if (ts.isDefaultClause(n)) hit(n, `${short(n.parent.parent.expression)} matches no case`);
      else if (ts.isCatchClause(n)) hit(n, 'an error is caught');
      else if ((ts.isParameter(n) || ts.isBindingElement(n)) && n.initializer) hit(n.initializer, `${short(n.name)} uses its default`);
      if (n !== fn && ts.isFunctionLike(n) && n.body) hit(n.body, callbackLabel(n));
      ts.forEachChild(n, visit);
    };
    visit(fn);
    return goals;
  }
  function callbackLabel(n) {
    const p = n.parent;
    if (ts.isPropertyAssignment(p)) return `the ${short(p.name)} callback runs`;
    if (ts.isCallExpression(p)) {
      const c = p.expression;
      const nm = ts.isPropertyAccessExpression(c) ? c.name.text : short(c, 25);
      return `the ${nm} callback runs`;
    }
    if (n.name) return `${short(n.name)} runs`;
    return 'the inner function runs';
  }

  // ---------------------------------------------------------------- the analyzer
  function analyze(text, options = {}) {
    const hostName = options.className || 'MyComponent';
    const { sf, src, wrapped } = parseSource(text, hostName);
    const warnings = [];
    const topScope = new Map();      // name -> {node} | {shape}
    const typesByName = new Map();   // interface / type alias / enum / class declared in the paste
    const externals = new Map();     // name -> {name, module, imported, role, shape}
    const enums = new Map();

    const isExported = (n) => (ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Export) !== 0;
    const reExported = new Set();
    for (const s of sf.statements) {
      if (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause)) s.exportClause.elements.forEach((e) => reExported.add((e.propertyName || e.name).text));
      if (ts.isExportAssignment(s) && ts.isIdentifier(s.expression)) reExported.add(s.expression.text);
    }

    // ---- declarations
    for (const s of sf.statements) {
      if (ts.isImportDeclaration(s) && s.importClause) {
        const mod = s.moduleSpecifier.text;
        const put = (local, imported) => externals.set(local, { name: local, imported, module: mod, role: null });
        const c = s.importClause;
        if (c.isTypeOnly) continue;
        if (c.name) put(c.name.text, 'default');
        if (c.namedBindings) {
          if (ts.isNamespaceImport(c.namedBindings)) put(c.namedBindings.name.text, '*');
          else c.namedBindings.elements.forEach((e) => put(e.name.text, (e.propertyName || e.name).text));
        }
      } else if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isClassDeclaration(s) && s.name) {
        typesByName.set(s.name.text, s);
        if (ts.isClassDeclaration(s)) topScope.set(s.name.text, { node: s });
      } else if (ts.isEnumDeclaration(s)) {
        typesByName.set(s.name.text, s);
        const m = new Map(); let next = 0;
        for (const e of s.members) {
          const v = e.initializer ? literal(e.initializer) : next;
          const val = v && typeof v === 'object' ? v.v : v;
          m.set(e.name.text, val);
          if (typeof val === 'number') next = val + 1;
        }
        enums.set(s.name.text, m);
        topScope.set(s.name.text, { node: s });
      } else if (ts.isFunctionDeclaration(s) && s.name) topScope.set(s.name.text, { node: s, fn: s });
      else if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) continue;
          const init = d.initializer && unparen(d.initializer);
          topScope.set(d.name.text, { node: d, fn: init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : null });
        }
      }
    }

    // ---- targets
    const targets = [];
    const addTarget = (t) => { if (t.fn.body) targets.push(t); };
    let extendsClass = null;
    const hasClass = sf.statements.some((s) => ts.isClassDeclaration(s));
    for (const s of sf.statements) {
      if (ts.isClassDeclaration(s) && s.name) {
        const className = s.name.text;
        const ext = s.heritageClauses && s.heritageClauses.find((h) => h.token === K.ExtendsKeyword);
        if (ext) extendsClass = ext.types[0].expression.getText();
        const exported = wrapped || isExported(s) || reExported.has(className);
        if (!exported && s.members.some((m) => m.body)) warnings.push(`Class ${className} is not exported. Export it so that the spec can import it.`);
        for (const m of s.members) {
          const nm = m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) ? m.name.text : null;
          if (m.name && ts.isPrivateIdentifier(m.name)) { warnings.push(`${m.name.text} uses a #private name, which no test can reach directly. Skipped.`); continue; }
          const isStatic = !!(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static);
          if (ts.isMethodDeclaration(m) && nm) addTarget({ name: nm, kind: 'method', isStatic, className, classNode: s, fn: m });
          else if (ts.isGetAccessor(m) && nm) addTarget({ name: nm, kind: 'getter', isStatic, className, classNode: s, fn: m });
          else if (ts.isSetAccessor(m) && nm) addTarget({ name: nm, kind: 'setter', isStatic, className, classNode: s, fn: m });
          else if (ts.isConstructorDeclaration(m) && m.body && m.body.statements.length) warnings.push(`The constructor of ${className} is not covered: the generated tests skip it so that no dependency injection is needed.`);
          else if (ts.isPropertyDeclaration(m) && nm && m.initializer) {
            const init = unparen(m.initializer);
            if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
              if (isStatic) addTarget({ name: nm, kind: 'method', isStatic, className, classNode: s, fn: init });
              else warnings.push(`${nm} is an arrow-function property, which only exists after the constructor ran. Skipped: change it to a method to get tests for it.`);
            }
          }
        }
      }
    }
    for (const [name, d] of topScope) {
      if (!d.fn) continue;
      const stmt = ts.isFunctionDeclaration(d.node) ? d.node : d.node.parent.parent;
      const exported = isExported(stmt) || reExported.has(name);
      const anyExported = [...topScope.values()].some((x) => x.fn && isExported(ts.isFunctionDeclaration(x.node) ? x.node : x.node.parent.parent)) || hasClass;
      if (!exported && anyExported) continue; // private helper: covered through its callers
      if (!exported) warnings.push(`${name} is not exported. Add "export" so that the spec can import it.`);
      addTarget({ name, kind: 'function', fn: d.fn });
    }
    if (!targets.length) throw new Error('No function with a body was found. Paste a function, a class method or a whole class.');

    // ---- literals
    const localNames = new Set(); // parameters and variables declared inside functions
    (function scan(n, inside) {
      if (inside && (ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isBindingElement(n) || ts.isFunctionDeclaration(n)) && n.name && ts.isIdentifier(n.name)) localNames.add(n.name.text);
      const next = inside || ts.isFunctionLike(n);
      ts.forEachChild(n, (c) => scan(c, next));
    })(sf, false);
    function literal(n) { // returns {v} or null
      n = unparen(n);
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return { v: n.text };
      if (ts.isNumericLiteral(n)) return { v: Number(n.text) };
      if (n.kind === K.TrueKeyword) return { v: true };
      if (n.kind === K.FalseKeyword) return { v: false };
      if (n.kind === K.NullKeyword) return { v: null };
      if (ts.isIdentifier(n) && n.text === 'undefined') return { v: undefined };
      if (ts.isPrefixUnaryExpression(n) && n.operator === K.MinusToken) { const l = literal(n.operand); return l && typeof l.v === 'number' ? { v: -l.v } : null; }
      if (ts.isBinaryExpression(n)) {
        const a = literal(n.left), b = literal(n.right);
        if (!a || !b || typeof a.v !== 'number' || typeof b.v !== 'number') return null;
        switch (n.operatorToken.kind) {
          case K.AsteriskToken: return { v: a.v * b.v };
          case K.PlusToken: return { v: a.v + b.v };
          case K.MinusToken: return { v: a.v - b.v };
          case K.SlashToken: return { v: a.v / b.v };
        }
        return null;
      }
      if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && !localNames.has(n.expression.text)) {
        const o = n.expression.text;
        if (enums.has(o) && enums.get(o).has(n.name.text)) return { v: enums.get(o).get(n.name.text) };
        const e = external(o);
        if (e && e.role === 'raw') return { v: raw(`${o}.${n.name.text}`) };
        const d = topScope.get(o);
        if (d && ts.isVariableDeclaration(d.node) && d.node.initializer) {
          const init = unparen(d.node.initializer);
          if (ts.isObjectLiteralExpression(init)) {
            const p = init.properties.find((x) => ts.isPropertyAssignment(x) && x.name.getText().replace(/['"]/g, '') === n.name.text);
            if (p) return literal(p.initializer);
          }
        }
      }
      if (ts.isIdentifier(n) && !localNames.has(n.text)) {
        const d = topScope.get(n.text);
        if (d && ts.isVariableDeclaration(d.node) && d.node.initializer && (d.node.parent.flags & ts.NodeFlags.Const)) return literal(d.node.initializer);
        const e = external(n.text);
        if (e && e.role === 'raw') return { v: raw(n.text) };
      }
      return null;
    }

    // ---- externals: imports, undeclared names, browser globals
    const usage = new Map();
    (function scan(n) {
      if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return;
      if (ts.isIdentifier(n) && n.parent) {
        const p = n.parent;
        const u = usage.get(n.text) || { cls: false, member: new Set(), called: false, memberCalled: false };
        if (ts.isNewExpression(p) && p.expression === n) u.cls = true;
        if (ts.isBinaryExpression(p) && p.operatorToken.kind === K.InstanceOfKeyword && p.right === n) u.cls = true;
        if (ts.isExpressionWithTypeArguments(p)) u.cls = true;
        if (ts.isCallExpression(p) && p.expression === n) u.called = true;
        if (ts.isPropertyAccessExpression(p) && p.expression === n) {
          u.member.add(p.name.text);
          if (ts.isCallExpression(p.parent) && p.parent.expression === p) u.memberCalled = true;
        }
        usage.set(n.text, u);
      }
      ts.forEachChild(n, scan);
    })(sf);

    function external(name) {
      let e = externals.get(name);
      if (!e) {
        if (topScope.has(name)) return null;
        if (GLOBAL_STUBS.has(name)) e = { name, imported: name, module: null, role: 'global' };
        else if (JS_GLOBALS.has(name)) return null;
        else if (root.rxjs && name in root.rxjs) e = { name, imported: name, module: 'rxjs', role: null, implied: true };
        else e = { name, imported: name, module: KNOWN_MODULES[name] || '', role: null, implied: true };
        externals.set(name, e);
      }
      if (!e.role) {
        const u = usage.get(name) || { member: new Set() };
        if (/^rxjs(\/|$)/.test(e.module)) e.role = 'rxjs';
        else if (e.imported === 'takeUntilDestroyed') e.role = 'untilDestroyed';
        else if (u.cls || /^@angular\//.test(e.module)) e.role = 'class';
        else if (isPascal(name) && !isUpper(name) && !u.member.size && !u.called) e.role = 'class';
        else if (isUpper(name) || (isPascal(name) && u.member.size && !u.memberCalled && e.imported !== '*')) e.role = 'raw';
        else e.role = 'value';
      }
      if ((e.role === 'value' || e.role === 'global') && !e.shape) e.shape = new Shape(name);
      e.used = true;
      return e;
    }

    // ---- types
    const typeName = (t) => (ts.isTypeReferenceNode(t) ? (ts.isIdentifier(t.typeName) ? t.typeName.text : t.typeName.right.text) : ts.isExpressionWithTypeArguments(t) ? t.expression.getText() : '');
    function applyType(s, t, depth = 0) {
      if (!t || depth > 6) return s;
      s = find(s);
      const args = t.typeArguments || [];
      switch (t.kind) {
        case K.StringKeyword: kind(s, 'string'); return s;
        case K.NumberKeyword: kind(s, 'number'); return s;
        case K.BooleanKeyword: kind(s, 'boolean'); return s;
        case K.VoidKeyword: s.flags.void = true; return s;
        case K.UndefinedKeyword: s.nulls.add('undefined'); return s;
        case K.ObjectKeyword: kind(s, 'object'); return s;
        case K.ParenthesizedType: return applyType(s, t.type, depth + 1);
        case K.TypeOperator: return applyType(s, t.type, depth + 1);
        case K.LiteralType:
          if (t.literal.kind === K.NullKeyword) s.nulls.add('null');
          else { const l = literal(t.literal); if (l) { addLit(s, l.v); kind(s, typeof l.v); s.flags.closed = true; } }
          return s;
        case K.UnionType: t.types.forEach((x) => applyType(s, x, depth + 1)); if (t.types.some((x) => x.kind === K.StringKeyword || x.kind === K.NumberKeyword)) find(s).flags.closed = false; return find(s);
        case K.IntersectionType: t.types.forEach((x) => applyType(s, x, depth + 1)); return find(s);
        case K.ArrayType: kind(s, 'array'); applyType(sub(s, 'elem'), t.elementType, depth + 1); return find(s);
        case K.TupleType: kind(s, 'array'); s.lens.add(t.elements.length); t.elements.forEach((e, i) => applyType(prop(s, String(i)), ts.isNamedTupleMember(e) ? e.type : e, depth + 1)); s.flags.tuple = t.elements.length; return s;
        case K.FunctionType: kind(s, 'fn'); if (t.type.kind !== K.VoidKeyword) applyType(sub(s, 'ret'), t.type, depth + 1); return find(s);
        case K.TypeLiteral: kind(s, 'object'); s.types.push(t); return s;
      }
      if (ts.isTypeReferenceNode(t) || ts.isExpressionWithTypeArguments(t)) {
        const n = typeName(t);
        const local = typesByName.get(n);
        if (local) {
          if (ts.isTypeAliasDeclaration(local)) return applyType(s, local.type, depth + 1);
          if (ts.isEnumDeclaration(local)) { [...enums.get(n).values()].forEach((v) => { if (v !== undefined) { addLit(s, v); kind(s, typeof v); } }); s.flags.closed = true; return s; }
          kind(s, 'object'); s.types.push(local); return s;
        }
        switch (n) {
          case 'Array': case 'ReadonlyArray': case 'QueryList': kind(s, 'array'); if (args[0]) applyType(sub(s, 'elem'), args[0], depth + 1); return find(s);
          case 'Observable': case 'Subject': case 'BehaviorSubject': case 'ReplaySubject': kind(s, 'observable'); if (args[0]) applyType(sub(s, 'inner'), args[0], depth + 1); return find(s);
          case 'Promise': kind(s, 'promise'); if (args[0]) applyType(sub(s, 'inner'), args[0], depth + 1); return find(s);
          case 'Signal': case 'WritableSignal': case 'InputSignal': case 'ModelSignal': kind(s, 'fn'); if (args[0]) applyType(sub(s, 'ret'), args[0], depth + 1); return find(s);
          case 'Partial': case 'Required': case 'Readonly': case 'NonNullable': case 'Pick': case 'Omit': return args[0] ? applyType(s, args[0], depth + 1) : s;
          case 'Record': kind(s, 'dict'); if (args[1]) applyType(sub(s, 'elem'), args[1], depth + 1); if (args[0]) applyType(sub(s, 'key'), args[0], depth + 1); return find(s);
          case 'Map': kind(s, 'map'); applyType(sub(s, 'key'), args[0], depth + 1); applyType(sub(s, 'elem'), args[1], depth + 1); return find(s);
          case 'Set': kind(s, 'set'); applyType(sub(s, 'elem'), args[0], depth + 1); return find(s);
          case 'Date': kind(s, 'date'); return s;
          case 'Error': kind(s, 'error'); return s;
          case 'Function': kind(s, 'fn'); return s;
          case 'HttpClient': kind(s, 'object'); s.flags.http = true; return s;
          case 'T': return s;
          default: if (n) { kind(s, 'object'); s.flags.opaqueType = true; }
        }
      }
      return s;
    }
    /** Finds the declared type of a member in the interfaces / classes of the paste. */
    function memberType(t, name, depth = 0) {
      if (!t || depth > 6) return null;
      for (const m of t.members || []) {
        if (m.name && m.name.getText().replace(/['"]/g, '') === name) return m;
        if (ts.isConstructorDeclaration(m)) for (const p of m.parameters) if (p.modifiers && p.name.getText() === name) return p;
      }
      for (const h of t.heritageClauses || []) for (const x of h.types) { const r = memberType(typesByName.get(typeName(x)), name, depth + 1); if (r) return r; }
      return null;
    }
    function applyMember(s, m) {
      if (ts.isMethodSignature(m) || ts.isMethodDeclaration(m)) {
        kind(s, 'fn');
        if (m.type) { if (m.type.kind !== K.VoidKeyword) applyType(sub(s, 'ret'), m.type); else find(s).flags.voidFn = true; }
        return;
      }
      if (m.questionToken) find(s).nulls.add('undefined');
      if (m.type) applyType(s, m.type);
      else if (m.initializer) fromInitializer(s, unparen(m.initializer));
    }
    function fromInitializer(s, n) {
      const l = literal(n);
      if (l) { if (l.v === null || l.v === undefined) addLit(s, l.v); else if (typeof l.v !== 'string' || !l.v.startsWith(RAW)) kind(s, typeof l.v); return; }
      if (ts.isArrayLiteralExpression(n)) kind(s, 'array');
      else if (ts.isObjectLiteralExpression(n)) kind(s, 'object');
      else if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) kind(s, 'fn');
      else if (ts.isNewExpression(n)) {
        const c = n.expression.getText();
        if (/Subject$/.test(c)) { kind(s, 'observable'); if (n.typeArguments && n.typeArguments[0]) applyType(sub(s, 'inner'), n.typeArguments[0]); }
        else if (c === 'Map') { kind(s, 'map'); (n.typeArguments || []).forEach((t, i) => applyType(sub(s, i ? 'elem' : 'key'), t)); }
        else if (c === 'Set') { kind(s, 'set'); (n.typeArguments || []).forEach((t) => applyType(sub(s, 'elem'), t)); }
        else if (c === 'Date') kind(s, 'date');
        else { kind(s, 'object'); find(s).flags.opaqueType = true; }
      } else if (ts.isCallExpression(n)) {
        const c = n.expression.getText();
        if (/^(signal|computed|input|model|toSignal)(\.required)?$/.test(c)) {
          kind(s, 'fn');
          const r = sub(s, 'ret');
          if (n.typeArguments && n.typeArguments[0]) applyType(r, n.typeArguments[0]);
          else if (n.arguments[0]) fromInitializer(r, unparen(n.arguments[0]));
        } else if (c === 'inject') { kind(s, 'object'); find(s).flags.opaqueType = true; if (n.arguments[0] && n.arguments[0].getText() === 'HttpClient') find(s).flags.http = true; }
      }
    }

    function prop(s, name) {
      s = find(s);
      let p = s.props.get(name);
      if (!p) {
        p = new Shape(name);
        s.props.set(name, p);
        for (const t of s.types.slice()) { const m = memberType(t, name); if (m) { applyMember(p, m); break; } }
        if (s.flags.http && /^(get|post|put|patch|delete|request)$/.test(name)) kind(sub(p, 'ret'), 'observable');
      }
      return find(p);
    }

    // ---- expression evaluation over shapes
    let touch = null; // shapes read by the condition being analysed
    let strPool, numPool, cur;
    const T = (s) => { s = find(s); if (touch) { touch.add(s); s.from.forEach((x) => touch.add(find(x))); if (s.lenOf) touch.add(find(s.lenOf)); } return s; };
    const mk = (name, k) => { const s = new Shape(name); if (k) s.kinds.add(k); s.derived = true; return s; };

    class Env {
      constructor(parent) { this.vars = new Map(); this.parent = parent; }
      get(n) { return this.vars.get(n) || (this.parent && this.parent.get(n)); }
      set(n, v) { this.vars.set(n, v); }
    }

    function hintLit(s, v, relational) {
      s = find(s);
      if (s.typeOf) { const b = find(s.typeOf); if (v === 'function') b.kinds.add('fn'); else if (v === 'object') b.kinds.add('object'); else if (v !== 'undefined') b.kinds.add(v); else b.nulls.add('undefined'); b.flags.mixed = true; return; }
      if (s.lenOf) { const b = find(s.lenOf); if (typeof v === 'number') [v, v + 1, v - 1].forEach((n) => n >= 0 && n <= 5000 && b.lens.add(n)); return; }
      if (s.from.length && typeof v === 'number') s.from.forEach((x) => { hintLit(x, v, true); addLit(x, v * 2); });
      else if (s.from.length && typeof v === 'string') s.from.forEach((x) => { if (!find(x).kinds.has('number')) addLit(x, v); });
      addLit(s, v);
      if (relational && typeof v === 'number') { addLit(s, v + 1); addLit(s, v - 1); }
      if (v !== null && v !== undefined && !s.kinds.size) kind(s, typeof v);
    }
    function compare(l, r, relational, a, b) {
      const la = literal(l), lb = literal(r);
      if (la && lb) return;
      if (lb) return hintLit(a, lb.v, relational);
      if (la) return hintLit(b, la.v, relational);
      a = find(a); b = find(b);
      if (relational) { for (const s of [a, b]) if (!s.kinds.size && !s.lenOf && !s.from.length) kind(s, a.kinds.has('date') || b.kinds.has('date') ? 'date' : 'number'); return; }
      if (a.lenOf || b.lenOf || a.typeOf || b.typeOf || a.derived !== b.derived && (a.from.length || b.from.length)) return;
      merge(a, b);
    }
    function markNullable(s) { find(s).nulls.add('undefined'); }
    function truthy(s) {
      s = find(s);
      if (s.lenOf) { find(s.lenOf).lens.add(0).add(1); return; }
      s.flags.truthy = true;
    }
    /** Evaluates a condition and remembers which inputs it reads. */
    function cond(n, env) {
      const outer = touch; touch = new Set();
      const s = ev(n, env);
      truthy(s);
      const id = 'd' + n.getStart(sf) + ':' + n.end;
      const prev = cur.deps.get(id) || new Set();
      touch.forEach((x) => prev.add(x));
      cur.deps.set(id, prev);
      if (outer) touch.forEach((x) => outer.add(x));
      touch = outer;
      return s;
    }

    function bind(nameNode, s, env) {
      if (ts.isIdentifier(nameNode)) { if (!find(s).name) find(s).name = nameNode.text; env.set(nameNode.text, { shape: s }); return; }
      if (ts.isObjectBindingPattern(nameNode)) {
        kind(s, 'object');
        for (const e of nameNode.elements) {
          if (e.dotDotDotToken) { bind(e.name, mk('rest', 'object'), env); continue; }
          const key = (e.propertyName || e.name).getText().replace(/['"]/g, '');
          const p = prop(s, key);
          if (e.initializer) { markNullable(p); merge(p, ev(e.initializer, env)); }
          bind(e.name, p, env);
        }
      } else {
        const tuple = find(s).tuple;
        kind(s, 'array');
        nameNode.elements.forEach((e, i) => {
          if (ts.isOmittedExpression(e)) return;
          const p = tuple && tuple[i] ? tuple[i] : e.dotDotDotToken ? s : sub(s, 'elem');
          if (!tuple && !e.dotDotDotToken) find(s).lens.add(i + 1);
          if (e.initializer) merge(p, ev(e.initializer, env));
          bind(e.name, p, env);
        });
      }
    }

    const fnCache = new Map();
    /** Analyses a function body once; calls merge their arguments into its parameter shapes. */
    function fnInfo(fn, env, given = []) {
      if (fnCache.has(fn)) return fnCache.get(fn);
      const info = { params: [], ret: mk('ret'), rets: [] };
      info.ret.derived = false;
      fnCache.set(fn, info);
      const local = new Env(env);
      const later = [];
      fn.parameters.forEach((p, i) => {
        if (p.name.getText() === 'this') return;
        const s = new Shape(ts.isIdentifier(p.name) ? p.name.text : 'options');
        if (p.type) applyType(s, p.type);
        if (p.questionToken) markNullable(s);
        if (p.dotDotDotToken) kind(s, 'array');
        if (p.initializer) { markNullable(s); if (!p.type) fromInitializer(s, unparen(p.initializer)); later.push([s, p.initializer]); }
        info.params.push(s);
        const g = given[i] && find(given[i]);
        if (g && g.derived && !ts.isIdentifier(p.name)) bind(p.name, g, local); // ([a, b]) => ... on a known tuple
        else bind(p.name, s, local);
      });
      later.forEach(([s, n]) => ev(n, local));
      if (!fn.body) return info;
      const isAsync = !!(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async);
      local.isAsync = isAsync;
      const onReturn = (s, node) => {
        if (fn.type) {
          let t = fn.type;
          if (isAsync && ts.isTypeReferenceNode(t) && t.typeArguments) t = t.typeArguments[0];
          if (!find(s).derived && t.kind !== K.VoidKeyword) applyType(s, t);
        }
        info.rets.push(s);
      };
      const outer = touch; touch = null;
      if (ts.isBlock(fn.body)) { stmts(fn.body.statements, new Env(local), onReturn); }
      else onReturn(ev(fn.body, local));
      touch = outer;
      const r = info.rets.find((x) => find(x).props.size || find(x).inner || find(x).kinds.size) || info.rets[0];
      if (r) info.ret = isAsync ? Object.assign(mk('ret', 'promise'), { inner: r }) : r;
      return info;
    }
    const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n);

    function stmts(list, env, onReturn) {
      for (const s of list) if (ts.isFunctionDeclaration(s) && s.name) env.set(s.name.text, { fn: s, env });
      for (const s of list) stmt(s, env, onReturn);
    }
    function stmt(n, env, onReturn) {
      if (!n) return;
      if (ts.isBlock(n)) return stmts(n.statements, new Env(env), onReturn);
      if (ts.isVariableStatement(n)) return varList(n.declarationList, env);
      if (ts.isExpressionStatement(n)) { ev(n.expression, env, true); return; }
      if (ts.isReturnStatement(n)) { if (n.expression) { const s = ev(n.expression, env); find(s).flags.used = true; onReturn(s, n); } return; }
      if (ts.isIfStatement(n)) { cond(n.expression, env); stmt(n.thenStatement, new Env(env), onReturn); stmt(n.elseStatement, new Env(env), onReturn); return; }
      if (ts.isWhileStatement(n) || ts.isDoStatement(n)) { cond(n.expression, env); stmt(n.statement, new Env(env), onReturn); return; }
      if (ts.isForStatement(n)) {
        const e = new Env(env);
        if (n.initializer) { if (ts.isVariableDeclarationList(n.initializer)) varList(n.initializer, e); else ev(n.initializer, e); }
        if (n.condition) cond(n.condition, e);
        if (n.incrementor) ev(n.incrementor, e);
        return stmt(n.statement, e, onReturn);
      }
      if (ts.isForOfStatement(n) || ts.isForInStatement(n)) {
        const e = new Env(env);
        const s = ev(n.expression, env);
        let item;
        if (ts.isForInStatement(n)) { kind(s, find(s).kinds.has('object') || find(s).props.size ? 'object' : 'dict'); item = kind(sub(s, 'key', 'key'), 'string'); }
        else {
          const isMap = find(s).kinds.has('map');
          if (!isMap && !find(s).kinds.has('set') && !find(s).kinds.has('string')) kind(s, 'array');
          item = isMap ? Object.assign(mk('entry', 'array'), { tuple: [sub(s, 'key'), sub(s, 'elem')] }) : sub(s, 'elem');
        }
        find(s).lens.add(0).add(1).add(2);
        if (ts.isVariableDeclarationList(n.initializer)) bind(n.initializer.declarations[0].name, item, e);
        return stmt(n.statement, e, onReturn);
      }
      if (ts.isSwitchStatement(n)) {
        const outer = touch; touch = new Set();
        const isTrue = n.expression.kind === K.TrueKeyword;
        const s = ev(n.expression, env);
        const e = new Env(env);
        for (const c of n.caseBlock.clauses) if (ts.isCaseClause(c)) {
          if (isTrue) { truthy(ev(c.expression, env)); continue; }
          const v = ev(c.expression, env); compare(n.expression, c.expression, false, s, v);
        }
        touch.forEach((x) => cur.switchDeps.add(x));
        for (const c of n.caseBlock.clauses) cur.deps.set('c' + c.getStart(sf) + ':' + c.end, new Set(touch));
        touch = outer;
        for (const c of n.caseBlock.clauses) stmts(c.statements, e, onReturn);
        return;
      }
      if (ts.isTryStatement(n)) {
        const err = new Shape('error'); kind(err, 'error');
        if (n.catchClause) {
          const e = new Env(env);
          if (n.catchClause.variableDeclaration) bind(n.catchClause.variableDeclaration.name, err, e);
          stmts(n.catchClause.block.statements, e, onReturn);
          const e2 = new Env(env); e2.errShape = err;
          stmts(n.tryBlock.statements, e2, onReturn);
        } else stmts(n.tryBlock.statements, Object.assign(new Env(env), { errShape: err }), onReturn);
        if (n.finallyBlock) stmts(n.finallyBlock.statements, new Env(env), onReturn);
        return;
      }
      if (ts.isThrowStatement(n)) { ev(n.expression, env); return; }
      if (ts.isLabeledStatement(n)) return stmt(n.statement, env, onReturn);
    }
    const errShapeOf = (env) => { for (let e = env; e; e = e.parent) if (e.errShape) return e.errShape; return null; };
    function varList(list, env) {
      for (const d of list.declarations) {
        const init = d.initializer && unparen(d.initializer);
        if (init && isFn(init) && ts.isIdentifier(d.name)) { env.set(d.name.text, { fn: init, env }); continue; }
        let s = init ? ev(init, env) : new Shape();
        if (d.type && !find(s).derived) applyType(s, d.type);
        const l = init && literal(init);
        if (l && (list.flags & ts.NodeFlags.Const) === 0) s = mk(d.name.getText(), typeof l.v);
        bind(d.name, s, env);
      }
    }

    function callFn(fn, env, argShapes, argNodes) {
      const info = fnInfo(fn, env);
      info.params.forEach((p, i) => { const a = argShapes[i]; if (a && !find(a).derived) merge(a, p); else if (!a && fn.parameters[i] && fn.parameters[i].initializer) markNullable(p); });
      return info.ret;
    }
    /** Analyses the function passed as argument, binding its parameters. */
    function callback(argNode, env, shapes) {
      if (!argNode) return null;
      const n = unparen(argNode);
      if (isFn(n)) {
        const info = fnInfo(n, env, shapes);
        shapes.forEach((s, i) => { if (s && info.params[i]) merge(s, info.params[i]); });
        return info.ret;
      }
      if (ts.isIdentifier(n)) {
        const b = env.get(n.text) || topScope.get(n.text);
        if (b && b.fn) { const info = fnInfo(b.fn, b.env || topEnv); shapes.forEach((s, i) => { if (s && info.params[i]) merge(s, info.params[i]); }); return info.ret; }
      }
      ev(n, env);
      return null;
    }
    const observable = (inner) => Object.assign(mk('obs', 'observable'), { inner });

    function pipeOps(args, inner, env, errOf) {
      for (const a of args) {
        const op = unparen(a);
        if (!ts.isCallExpression(op)) { ev(op, env); continue; }
        const name = op.expression.getText().replace(/<.*/, '');
        external(name.split('.')[0]);
        const [x, y] = op.arguments;
        if (TIMER_RX.has(name)) cur.usesTimers = true;
        if (name === 'map') inner = callback(x, env, [inner]) || new Shape('mapped');
        else if (RX_FLAT.has(name)) { const r = callback(x, env, [inner]); inner = r ? innerOf(r) : new Shape('flat'); }
        else if (name === 'catchError') { errOf.flags.canErr = true; callback(x, env, [sub(errOf, 'err', 'error')]); }
        else if (name === 'tap' || name === 'filter' || name === 'takeWhile' || name === 'first' || name === 'find' || name === 'skipWhile' || name === 'distinctUntilChanged') {
          if (x && ts.isObjectLiteralExpression(unparen(x))) observer(unparen(x), inner, env, errOf);
          else { const r = x && callback(x, env, [inner]); if (r && name !== 'tap') truthy(r); if (y && name === 'tap') callback(y, env, [sub(errOf, 'err', 'error')]); }
        } else if (name === 'takeUntil') { const s = x && ev(x, env); if (s) { find(s).flags.notifier = true; find(s).kinds.add('observable'); } }
        else if (name === 'takeUntilDestroyed') { if (x) find(ev(x, env)).flags.destroyRef = true; else find(errOf).flags.noInjection = true; }
        else if (name === 'withLatestFrom' || name === 'combineLatestWith') { const o = op.arguments.map((q) => innerOf(ev(q, env))); inner = Object.assign(mk('pair', 'array'), { tuple: [inner, ...o] }); }
        else if (name === 'reduce' || name === 'scan') { const seed = y ? ev(y, env) : mk('acc'); callback(x, env, [seed, inner]); inner = seed; }
        else if (name === 'toArray') inner = Object.assign(mk('list', 'array'), { elem: inner });
        else op.arguments.forEach((q) => (isFn(unparen(q)) ? callback(q, env, []) : ev(q, env)));
      }
      return inner;
    }
    function innerOf(s) {
      s = find(s);
      if (s.kinds.has('observable') || s.kinds.has('promise')) return sub(s, 'inner');
      if (s.derived) return s.inner ? find(s.inner) : new Shape();
      kind(s, 'observable');
      return sub(s, 'inner');
    }
    function observer(obj, inner, env, errOf) {
      for (const p of obj.properties) {
        const key = p.name && p.name.getText();
        const f = ts.isPropertyAssignment(p) ? p.initializer : ts.isMethodDeclaration(p) ? p : null;
        if (!f) continue;
        const args = key === 'next' ? [inner] : key === 'error' ? (find(errOf).flags.canErr = true, [sub(errOf, 'err', 'error')]) : [];
        if (ts.isMethodDeclaration(f)) { const i = fnInfo(f, env); args.forEach((s, j) => i.params[j] && merge(s, i.params[j])); }
        else callback(f, env, args);
      }
    }

    function ev(n, env, discard) {
      const s = ev0(n, env, discard);
      return T(s || new Shape());
    }
    function ev0(n, env, discard) {
      n = unparen(n);
      const lit = literal(n);
      if (lit) {
        const v = lit.v;
        if (typeof v === 'string' && !strPool.includes(v)) strPool.push(v);
        if (typeof v === 'number') [v, v + 1, v - 1].forEach((x) => !numPool.includes(x) && numPool.push(x));
        const s = mk('', v === null || v === undefined ? null : typeof v); addLit(s, v); return s;
      }
      switch (n.kind) {
        case K.ThisKeyword: return cur.self;
        case K.Identifier: {
          const b = env.get(n.text);
          if (b) { if (b.fn) { fnInfo(b.fn, b.env); return mk(n.text, 'fn'); } return b.shape; }
          const d = topScope.get(n.text);
          if (d) {
            if (d.fn) { fnInfo(d.fn, topEnv); return mk(n.text, 'fn'); }
            if (ts.isVariableDeclaration(d.node) && d.node.initializer) { if (!d.shape) { d.shape = mk(n.text); d.shape = ev(d.node.initializer, topEnv); find(d.shape).derived = true; } return d.shape; }
            return mk(n.text);
          }
          if (/^(setTimeout|setInterval|requestAnimationFrame)$/.test(n.text)) cur.usesTimers = true;
          if (n.text === 'Date') cur.usesDate = true;
          if (n.text === 'console') { const m = n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name.text; if (m) cur.console.add(m); }
          const e = external(n.text);
          if (e) { if (e.shape) { cur.ext.add(e); return e.shape; } cur.ext.add(e); }
          return mk(n.text);
        }
        case K.PropertyAccessExpression: return access(n, n.name.text, env);
        case K.ElementAccessExpression: {
          const l = literal(n.argumentExpression);
          const b = ev(n.expression, env);
          if (n.questionDotToken) markNullable(b);
          if (l && typeof l.v === 'string' && !l.v.startsWith(RAW)) return prop(b, l.v);
          const i = ev(n.argumentExpression, env);
          const o = find(b);
          if (l && typeof l.v === 'number') { if (!o.kinds.has('string')) kind(b, 'array'); find(b).lens.add(l.v + 1); if (o.tuple) return o.tuple[l.v] || new Shape(); if (find(b).kinds.has('string')) return mk('ch', 'string'); return sub(b, 'elem'); }
          if (o.derived && o.props.size) { for (const k of o.props.keys()) addLit(i, k); return mk('entry'); }
          if (o.kinds.has('string')) return mk('ch', 'string');
          const idx = find(i);
          if (o.kinds.has('dict') || idx.kinds.has('string') || o.kinds.has('object')) { if (!o.kinds.has('object') || !o.props.size) kind(b, 'dict'); merge(kind(sub(b, 'key', 'key'), 'string'), idx.derived ? null : idx); return sub(b, 'elem'); }
          if (!idx.kinds.size && !idx.derived) kind(idx, 'number');
          kind(b, 'array');
          return sub(b, 'elem');
        }
        case K.CallExpression: return call(n, env, discard);
        case K.NewExpression: {
          const c = n.expression.getText();
          const args = (n.arguments || []).map((a) => (isFn(unparen(a)) ? (callback(a, env, []), mk('fn', 'fn')) : ev(a, env)));
          if (c === 'Date') { cur.usesDate = true; const a = args[0] && find(args[0]); if (a && !a.derived) { if (!a.kinds.size) kind(a, 'string'); a.flags.dateLike = true; } return Object.assign(mk('date', 'date'), { from: args.slice(0, 1) }); }
          if (c === 'Set') return Object.assign(mk('set', 'set'), { elem: args[0] ? sub(kind(args[0], 'array'), 'elem') : new Shape() });
          if (c === 'Map') return Object.assign(mk('map', 'map'), { elem: new Shape(), key: new Shape() });
          if (c === 'Promise') return Object.assign(mk('promise', 'promise'), { inner: mk('v') });
          if (/^(RegExp)$/.test(c)) return mk('regex');
          if (ts.isIdentifier(n.expression)) { const e = external(c); if (e) cur.ext.add(e); }
          return mk(c, 'object');
        }
        case K.AwaitExpression: {
          const s = find(ev(n.expression, env, discard));
          if (s.kinds.has('promise')) { s.flags.canErr = true; const er = errShapeOf(env); if (er && !s.derived) merge(sub(s, 'err', 'error'), er); return sub(s, 'inner'); }
          if (s.derived) return s;
          s.flags.canErr = true;
          const er = errShapeOf(env); if (er) merge(sub(s, 'err', 'error'), er);
          kind(s, 'promise');
          return sub(s, 'inner', s.name);
        }
        case K.PrefixUnaryExpression: {
          const s = ev(n.operand, env);
          if (n.operator === K.ExclamationToken) { truthy(s); return mk('not', 'boolean'); }
          if (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken) { if (!find(s).kinds.size) kind(s, 'number'); return s; }
          return numeric([s]);
        }
        case K.PostfixUnaryExpression: { const s = ev(n.operand, env); if (!find(s).kinds.size) kind(s, 'number'); return s; }
        case K.TypeOfExpression: { const s = ev(n.expression, env); return Object.assign(mk('type', 'string'), { typeOf: s }); }
        case K.DeleteExpression: case K.VoidExpression: ev(n.expression, env); return mk('v');
        case K.BinaryExpression: return binary(n, env);
        case K.ConditionalExpression: { cond(n.condition, env); const a = ev(n.whenTrue, env), b = ev(n.whenFalse, env); return find(a).derived && !find(b).derived ? b : a; }
        case K.TemplateExpression: { const parts = n.templateSpans.map((s) => { const x = ev(s.expression, env); find(x).flags.used = true; return x; }); return Object.assign(mk('text', 'string'), { from: [] , parts }); }
        case K.ArrayLiteralExpression: {
          const s = mk('list', 'array'); const items = [];
          for (const e of n.elements) {
            if (ts.isSpreadElement(e)) { const x = ev(e.expression, env); if (!find(x).kinds.size) kind(x, 'array'); if (find(x).kinds.has('array')) items.push(sub(x, 'elem')); }
            else { const x = ev(e, env); find(x).flags.used = true; items.push(x); }
          }
          s.tuple = items;
          if (items.length) { const e = mk('item'); items.forEach((x) => find(x).lits.forEach((v) => addLit(e, v))); items.forEach((x) => find(x).props.forEach((v, k) => { if (!e.props.has(k)) e.props.set(k, mk(k)); find(v).lits.forEach((l) => addLit(e.props.get(k), l)); })); s.elem = e; } else s.elem = new Shape();
          return s;
        }
        case K.ObjectLiteralExpression: {
          const s = mk('obj', 'object');
          for (const p of n.properties) {
            if (ts.isPropertyAssignment(p)) {
              const init = unparen(p.initializer);
              if (isFn(init)) { fnInfo(init, env); s.props.set(p.name.getText(), mk('fn', 'fn')); continue; }
              const v = ev(init, env); find(v).flags.used = true;
              if (!ts.isComputedPropertyName(p.name)) s.props.set(p.name.getText().replace(/['"]/g, ''), v); else ev(p.name.expression, env);
            } else if (ts.isShorthandPropertyAssignment(p)) { const v = ev(p.name, env); find(v).flags.used = true; s.props.set(p.name.text, v); }
            else if (ts.isSpreadAssignment(p)) { const v = find(ev(p.expression, env)); if (!v.kinds.size && !v.derived) kind(v, 'object'); v.props.forEach((x, k) => s.props.set(k, x)); }
            else if (p.body) fnInfo(p, env);
          }
          return s;
        }
        case K.ArrowFunction: case K.FunctionExpression: { const i = fnInfo(n, env); return Object.assign(mk('fn', 'fn'), { ret: i.ret }); }
        case K.SpreadElement: return ev(n.expression, env);
        case K.TaggedTemplateExpression: ev(n.tag, env); return mk('text');
        case K.RegularExpressionLiteral: return Object.assign(mk('regex'), { regex: n.text });
      }
      ts.forEachChild(n, (c) => { if (ts.isExpression(c)) ev(c, env); });
      return mk('x');
    }
    function numeric(list) {
      list.forEach((s) => { s = find(s); if (!s.kinds.size && !s.lenOf && !s.from.length && !s.derived) kind(s, 'number'); });
      return Object.assign(mk('num', 'number'), { from: list.flatMap((s) => (find(s).derived ? find(s).from : [s])) });
    }
    function access(n, name, env) {
      if (ts.isIdentifier(n.expression) && n.expression.text === 'Math' && !env.get('Math')) return mk('num', 'number');
      const b = ev(n.expression, env);
      if (n.questionDotToken) markNullable(b);
      const o = find(b);
      if ((name === 'length' || name === 'size') && !(o.types.length && prop(b, name).kinds.size)) {
        if (name === 'length' && o === find(cur.self)) return prop(b, name);
        if (!o.kinds.size) { if (name === 'size') kind(o, 'set'); else if (/[^s]s$|list|items|data|array/i.test(o.name) || o.elem) kind(o, 'array'); else o.flags.sized = true; }
        o.props.delete(name);
        return Object.assign(mk('length', 'number'), { lenOf: o });
      }
      if (o.derived && o.props.has(name)) return o.props.get(name);
      const p = prop(b, name);
      if (o.derived) p.derived = true;
      return p;
    }
    function binary(n, env) {
      const op = n.operatorToken.kind;
      if (LOGICAL.has(op) || LOGICAL_ASSIGN.has(op)) {
        const l = LOGICAL.has(op) ? cond(n.left, env) : ev(n.left, env);
        const r = ev(n.right, env);
        cur.deps.set('c' + n.right.getStart(sf) + ':' + n.right.end, cur.deps.get('d' + n.left.getStart(sf) + ':' + n.left.end));
        if (op === K.QuestionQuestionToken || op === K.QuestionQuestionEqualsToken) markNullable(l); else truthy(l);
        if (op === K.AmpersandAmpersandToken) return r;
        const rs = find(r), ls = find(l);
        if (rs.derived && !ls.derived && !ls.kinds.size) rs.kinds.forEach((k) => ls.kinds.add(k)); // a || 'x', a ?? []
        else if (!rs.derived && !ls.derived) return merge(ls, rs);
        return ls.derived && !rs.derived ? rs : ls;
      }
      if (op === K.EqualsToken) {
        const r = ev(n.right, env);
        const left = unparen(n.left);
        if (ts.isObjectLiteralExpression(left) || ts.isArrayLiteralExpression(left)) return r;
        const outer = touch; touch = null;
        const l = ev(left, env); touch = outer;
        if (ts.isIdentifier(left)) { const b = env.get(left.text); if (b && b.shape && !find(r).derived) { if (find(b.shape).derived) b.shape = r; else merge(b.shape, r); } else if (b && b.shape && find(r).props.size) b.shape = r; }
        else if (!find(r).derived && !find(l).derived) merge(l, r);
        else if (!find(l).kinds.size) find(r).kinds.forEach((k) => find(l).kinds.add(k));
        return r;
      }
      if (op === K.InstanceOfKeyword) {
        const s = ev(n.left, env); const c = n.right.getText();
        const o = find(s);
        if (c === 'Date') o.kinds.add('date'); else if (c === 'Array') o.kinds.add('array');
        else { o.inst.add(c); const e = external(c); if (e) cur.ext.add(e); }
        o.flags.mixed = true;
        return mk('is', 'boolean');
      }
      if (op === K.InKeyword) {
        const l = literal(n.left); ev(n.left, env); const r = ev(n.right, env); kind(r, 'object');
        if (l) { const p = prop(r, String(l.v)); find(p).flags.optional = true; find(p).flags.used = true; T(p); }
        return mk('in', 'boolean');
      }
      const a = ev(n.left, env), b = ev(n.right, env);
      switch (op) {
        case K.EqualsEqualsEqualsToken: case K.EqualsEqualsToken: case K.ExclamationEqualsEqualsToken: case K.ExclamationEqualsToken:
          compare(n.left, n.right, false, a, b); return mk('cmp', 'boolean');
        case K.LessThanToken: case K.LessThanEqualsToken: case K.GreaterThanToken: case K.GreaterThanEqualsToken:
          compare(n.left, n.right, true, a, b); return mk('cmp', 'boolean');
        case K.PercentToken: { const l = literal(n.right); const s = numeric([a, b].filter((x) => !find(x).derived || find(x).from.length)); if (l) s.from.forEach((x) => { addLit(x, l.v); addLit(x, l.v + 1); }); return s; }
        case K.PlusToken: case K.PlusEqualsToken: {
          const str = [a, b].some((x) => find(x).kinds.has('string'));
          if (str) { [a, b].forEach((x) => (find(x).flags.used = true)); return Object.assign(mk('text', 'string'), { from: [] }); }
          return numeric([a, b]);
        }
        case K.CommaToken: return b;
      }
      return numeric([a, b]);
    }

    function call(n, env, discard) {
      const c = unparen(n.expression);
      const args = n.arguments;
      const evArgs = () => args.map((a) => { const x = unparen(a); const s = isFn(x) ? (fnInfo(x, env), mk('fn', 'fn')) : ev(ts.isSpreadElement(a) ? a.expression : a, env); find(s).flags.used = true; return s; });

      if (c.kind === K.SuperKeyword) { evArgs(); return mk('super'); }
      if (ts.isIdentifier(c)) {
        const b = env.get(c.text) || topScope.get(c.text);
        if (b && b.fn) { return callFn(b.fn, b.env || topEnv, evArgs(), args); }
        if (!b) {
          switch (c.text) {
            case 'Number': case 'parseInt': case 'parseFloat': { const s = evArgs()[0]; if (s) { if (!find(s).kinds.size) kind(s, 'string'); find(s).flags.numeric = true; } return Object.assign(mk('num', 'number'), { from: s ? [s] : [], numericText: true }); }
            case 'isNaN': { const s = evArgs()[0]; if (!find(s).kinds.size) kind(s, 'number'); [s, ...find(s).from].forEach((x) => { find(x).flags.nan = true; }); return mk('nan', 'boolean'); }
            case 'String': { const s = evArgs()[0]; return s || mk('s', 'string'); }
            case 'Boolean': { const s = evArgs()[0]; if (s) truthy(s); return mk('b', 'boolean'); }
            case 'setTimeout': case 'setInterval': case 'requestAnimationFrame': case 'queueMicrotask':
              if (c.text !== 'queueMicrotask') cur.usesTimers = true; callback(args[0], env, []); [...args].slice(1).forEach((a) => ev(a, env)); return mk('timer');
          }
          const e = external(c.text);
          if (e && e.role === 'rxjs') {
            cur.ext.add(e);
            if (TIMER_RX.has(c.text)) cur.usesTimers = true;
            if (c.text === 'firstValueFrom' || c.text === 'lastValueFrom') { const s = ev(args[0], env); const i = innerOf(s); find(s).flags.canErr = true; const er = errShapeOf(env); if (er && !find(s).derived) merge(sub(s, 'err', 'error'), er); return Object.assign(mk('promise', 'promise'), { inner: i }); }
            if (c.text === 'from') { const s = find(ev(args[0], env)); if (s.kinds.has('promise')) { s.flags.canErr = true; return observable(sub(s, 'inner')); } if (!s.kinds.size) kind(s, 'array'); return observable(sub(s, 'elem')); }
            if (c.text === 'of') { const s = args.length ? ev(args[0], env) : new Shape(); find(s).flags.used = true; return observable(s); }
            if (/^(forkJoin|combineLatest|zip|merge|concat|race)$/.test(c.text)) {
              const a0 = args[0] && unparen(args[0]);
              const list = a0 && ts.isArrayLiteralExpression(a0) ? [...a0.elements] : a0 && ts.isObjectLiteralExpression(a0) ? null : [...args];
              if (!list) { const o = mk('joined', 'object'); a0.properties.forEach((p) => { if (p.initializer) o.props.set(p.name.getText(), innerOf(ev(p.initializer, env))); }); return observable(o); }
              const inn = list.map((x) => innerOf(ev(ts.isSpreadElement(x) ? x.expression : x, env)));
              if (/^(merge|concat|race)$/.test(c.text)) return observable(inn[0] || new Shape());
              return observable(Object.assign(mk('joined', 'array'), { tuple: inn }));
            }
            args.forEach((a) => (isFn(unparen(a)) ? callback(a, env, []) : ev(a, env)));
            return observable(mk('v'));
          }
        }
        const f = ev(c, env);
        if (find(f).derived) { evArgs(); return mk('r'); }
        return invoke(f, args, env, discard, c.text);
      }

      if (ts.isPropertyAccessExpression(c)) {
        const name = c.name.text;
        const baseNode = unparen(c.expression);
        const baseName = ts.isIdentifier(baseNode) && !env.get(baseNode.text) && !topScope.has(baseNode.text) ? baseNode.text : '';
        if (baseName === 'Array' && name === 'isArray') { const s = find(ev(args[0], env)); s.kinds.add('array'); s.flags.mixed = true; return mk('b', 'boolean'); }
        if (baseName === 'Object' && /^(keys|values|entries)$/.test(name)) {
          const s = find(ev(args[0], env));
          if (s.derived) return mk('list', 'array');
          if (!s.props.size && !s.types.length) kind(s, 'dict'); else s.flags.emptyable = true;
          const e = sub(s, 'elem', 'value'), k = kind(sub(s, 'key', 'key'), 'string');
          const item = name === 'keys' ? k : name === 'values' ? e : Object.assign(mk('entry', 'array'), { tuple: [k, e] });
          return Object.assign(mk('list', 'array'), { elem: item, lenOfDict: s });
        }
        if (baseName === 'JSON') { const s = ev(args[0], env); if (name === 'parse' && !find(s).derived) { kind(s, 'json'); return sub(s, 'json', 'data'); } return mk('text', 'string'); }
        if (baseName === 'Math') { const a = evArgs(); if (name === 'random') { cur.random.kinds.add('number'); return cur.random; } return numeric(a); }
        if (baseName === 'Number' && args[0]) { const s = ev(args[0], env); if (!find(s).kinds.size) kind(s, 'number'); [s, ...find(s).from].forEach((x) => (find(x).flags.nan = true)); if (/isInteger/.test(name)) addLit(s, 1.5); return mk('b', 'boolean'); }
        if (baseName === 'Date') { cur.usesDate = true; evArgs(); return mk('num', 'number'); }
        if (baseName === 'Promise') { const a = args[0] && unparen(args[0]); if (a && ts.isArrayLiteralExpression(a)) { const t = a.elements.map((x) => { const s = find(ev(x, env)); if (s.derived) return innerOf(s); kind(s, 'promise'); s.flags.canErr = true; const er = errShapeOf(env); if (er) merge(sub(s, 'err', 'error'), er); return sub(s, 'inner'); }); return Object.assign(mk('p', 'promise'), { inner: Object.assign(mk('all', 'array'), { tuple: t }) }); } const v = evArgs()[0]; return Object.assign(mk('p', 'promise'), { inner: v || mk('v') }); }
        if (baseName === 'console') { cur.console.add(name); evArgs(); return mk('v'); }
        if (baseName === 'Object') { return evArgs()[0] || mk('o'); }

        const base = ev(c.expression, env);
        if (c.questionDotToken) markNullable(base);
        let o = find(base);
        if (o.regex) { const s = ev(args[0], env); if (name === 'test' || name === 'exec') { if (!find(s).kinds.size) kind(s, 'string'); find(s).regexes.push(o.regex); } return mk('b', 'boolean'); }

        // observables
        if (name === 'subscribe' && (o.kinds.has('observable') || !o.kinds.size || !o.derived)) {
          const inner = innerOf(o); const root0 = o.source ? find(o.source) : o;
          const a0 = args[0] && unparen(args[0]);
          if (a0 && ts.isObjectLiteralExpression(a0)) observer(a0, inner, env, root0);
          else { if (a0) callback(a0, env, [inner]); if (args[1]) { root0.flags.canErr = true; callback(args[1], env, [sub(root0, 'err', 'error')]); } if (args[2]) callback(args[2], env, []); }
          return mk('subscription', 'object');
        }
        if (name === 'pipe' && !(o.kinds.has('fn'))) {
          const inner = innerOf(o); const src0 = o.source ? find(o.source) : find(base);
          const out = pipeOps(args, inner, env, src0);
          return Object.assign(mk('obs', 'observable'), { inner: out, source: src0 });
        }
        if (name === 'asObservable') { innerOf(o); return o; }
        if (name === 'toPromise') return Object.assign(mk('p', 'promise'), { inner: innerOf(o) });
        // promises
        if ((name === 'then' || name === 'catch' || name === 'finally') && (args.length || o.kinds.has('promise'))) {
          if (!o.derived) kind(o, 'promise');
          o = find(o);
          const src0 = o.source ? find(o.source) : o;
          const inner = o.inner ? find(o.inner) : sub(o, 'inner');
          let out = inner;
          if (name === 'then') { const r = args[0] && callback(args[0], env, [inner]); if (r) { const rr = find(r); out = rr.kinds.has('promise') ? sub(rr, 'inner') : rr; } if (args[1]) { src0.flags.canErr = true; callback(args[1], env, [sub(src0, 'err', 'error')]); } }
          else if (name === 'catch') { src0.flags.canErr = true; callback(args[0], env, [sub(src0, 'err', 'error')]); }
          else callback(args[0], env, []);
          return Object.assign(mk('p', 'promise'), { inner: out, source: src0 });
        }
        const typedObject = (o.kinds.has('object') && !o.flags.mixed && !o.derived) || o === find(cur.self);
        const a0 = args[0] && unparen(args[0]);
        const cbArg = a0 && (isFn(a0) || (ts.isIdentifier(a0) && ((env.get(a0.text) || {}).fn || (topScope.get(a0.text) || {}).fn || a0.text === 'Boolean')));
        if (!typedObject) {
          // Map / Set
          if (o.kinds.has('map') || o.kinds.has('set')) {
            const isMap = o.kinds.has('map');
            if (/^(get|has|delete|set|add)$/.test(name)) { const a = evArgs(); const k = isMap ? sub(o, 'key', 'key') : sub(o, 'elem'); if (a[0]) { if (find(a[0]).derived) find(a[0]).lits.forEach((v) => addLit(k, v)); else merge(k, a[0]); } T(o); find(o).lens.add(0).add(1); if (name === 'get') { const e = sub(o, 'elem', 'value'); return e; } return mk('b', 'boolean'); }
            if (name === 'forEach') { callback(args[0], env, isMap ? [sub(o, 'elem'), sub(o, 'key')] : [sub(o, 'elem')]); return mk('v'); }
            evArgs(); return mk('it', 'array');
          }
          // arrays
          if ((ARR_CB.has(name) && (cbArg || o.kinds.has('array'))) || (o.kinds.has('array') && /^(indexOf|lastIndexOf|includes|slice|entries|keys|values)$/.test(name)) || (ARR_METHODS.has(name) && (o.kinds.has('array') || !o.derived && !o.kinds.size && name !== 'fill'))) {
            if (!o.kinds.has('array') && !o.derived) kind(o, 'array');
            o = find(o);
            const elem = sub(o, 'elem');
            const again = (e) => { const d = Object.assign(mk('list', 'array'), { elem: e || elem }); if (!o.derived || o.srcArr) d.srcArr = o.srcArr || o; return d; };
            const cbk = (sh) => (a0 && ts.isIdentifier(a0) && a0.text === 'Boolean' ? (truthy(elem), null) : callback(args[0], env, sh));
            if (name === 'reduce' || name === 'reduceRight') { const seed = args[1] ? ev(args[1], env) : mk('acc'); callback(args[0], env, [find(seed).derived ? mk('acc', [...find(seed).kinds][0]) : seed, elem]); return Object.assign(mk('acc', [...find(seed).kinds][0]), { from: elemNumbers(o) }); }
            if (name === 'sort' || name === 'toSorted') { if (args[0]) callback(args[0], env, [elem, elem]); (find(o).srcArr ? find(find(o).srcArr) : find(o)).lens.add(2); return again(); }
            if (name === 'map') return again(cbk([elem, mk('i', 'number')]) || new Shape());
            if (name === 'flatMap') { const r = cbk([elem]); return again(r && find(r).kinds.has('array') ? sub(r, 'elem') : new Shape()); }
            if (name === 'filter') { const r = cbk([elem, mk('i', 'number')]); if (r) truthy(r); return again(); }
            if (/^find(Last)?$/.test(name)) { const r = cbk([elem]); if (r) truthy(r); return find(o).derived && !find(o).srcArr ? mk('found') : elem; }
            if (ARR_CB.has(name)) { const r = cbk([elem, mk('i', 'number')]); if (r && name !== 'forEach') truthy(r); return mk('r', /^find/.test(name) ? 'number' : 'boolean'); }
            const a = evArgs();
            if (/^(includes|indexOf|lastIndexOf)$/.test(name)) {
              const x = a[0] && find(a[0]);
              if (x) { if (x.derived) x.lits.forEach((v) => { addLit(elem, v); if (!find(elem).kinds.size) kind(elem, typeof v); }); else if (o.derived) { find(elem).lits.forEach((v) => addLit(x, v)); if (!x.kinds.size && find(elem).lits.length) kind(x, typeof find(elem).lits[0]); } else merge(elem, x); }
              return mk('r', name === 'includes' ? 'boolean' : 'number');
            }
            if (/^(pop|shift|at)$/.test(name)) return elem;
            if (name === 'push' || name === 'unshift') { a.forEach((x) => { if (!find(x).derived) merge(elem, x); }); return mk('n', 'number'); }
            if (name === 'join') { find(elem).flags.used = true; return mk('text', 'string'); }
            return again();
          }
          // strings
          if (STR_METHODS.has(name) && (o.kinds.has('string') || !o.kinds.size && !(name === 'replace' && args.length < 2)) || (o.kinds.has('string') && /^(includes|indexOf|lastIndexOf|slice|concat|search|repeat|at)$/.test(name)) || (/^(includes|indexOf|slice)$/.test(name) && !o.kinds.size)) {
            if (!o.kinds.size) { if (/^(includes|indexOf|slice)$/.test(name) && /[^s]s$/.test(o.name)) return (kind(o, 'array'), call(n, env, discard)); if (!o.derived) kind(o, 'string'); }
            const a = evArgs();
            const x = a[0] && find(a[0]);
            if (x && x.regex) { find(o).regexes.push(x.regex); }
            if (x && /^(includes|indexOf|startsWith|endsWith)$/.test(name)) { x.lits.forEach((v) => { if (typeof v === 'string') addLit(o, v); }); if (!x.derived && !x.lits.length && !x.kinds.size) kind(x, 'string'); return mk('b', name === 'indexOf' ? 'number' : 'boolean'); }
            if (name === 'split') { if (x) x.lits.forEach((v) => addLit(o, `a${v}b`)); return Object.assign(mk('parts', 'array'), { elem: mk('part', 'string') }); }
            if (/^(charCodeAt|codePointAt|localeCompare|search)$/.test(name)) return mk('n', 'number');
            if (/^(match|matchAll)$/.test(name)) return mk('m', 'array');
            return Object.assign(mk('text', 'string'), { from: [o], parts: [] });
          }
          if (DATE_METHODS.has(name) && (!o.kinds.size || o.kinds.has('date'))) { if (!o.derived) kind(o, 'date'); evArgs(); return Object.assign(mk('n', 'number'), { from: [] }); }
          if (/^(toFixed|toPrecision)$/.test(name)) { if (!o.kinds.size && !o.derived) kind(o, 'number'); evArgs(); return mk('t', 'string'); }
          if (/^(toString|toLocaleString|valueOf|hasOwnProperty)$/.test(name)) { evArgs(); find(o).flags.used = true; return Object.assign(mk('t', 'string'), { from: [o] }); }
        }
        if (o.derived) { evArgs(); return mk('r'); }
        const f = prop(o, name);
        // signals: this.count.update(v => v + 1) receives the signal's value
        if (name === 'update' && cbArg && (o.kinds.has('fn') || o.ret)) { callback(args[0], env, [sub(o, 'ret')]); find(f).cbs.set(0, [sub(o, 'ret')]); kind(f, 'fn'); find(f).flags.voidFn = true; return mk('v'); }
        if (o.flags.http && args[1]) { /* request body */ }
        return invoke(f, args, env, discard, name);
      }
      const f = ev(c, env);
      const af = find(f);
      if (af.derived) { evArgs(); return mk('r'); }
      return invoke(f, args, env, discard, '');
    }
    function elemNumbers(o) { const e = o.elem && find(o.elem); if (!e) return []; const r = [...e.props.values()].filter((p) => find(p).kinds.has('number')); if (e.kinds.has('number')) r.push(e); return r; }

    /** A call to something we do not have the source of: it becomes a mock. */
    function invoke(f, args, env, discard) {
      f = kind(f, 'fn');
      args.forEach((a, i) => {
        const x = unparen(a);
        if (isFn(x)) {
          const info = fnInfo(x, env);
          const cur0 = find(f).cbs.get(i);
          if (cur0) info.params.forEach((p, j) => (cur0[j] = cur0[j] ? merge(cur0[j], p) : p)); else find(f).cbs.set(i, info.params.slice());
        } else { const s = find(ev(ts.isSpreadElement(a) ? a.expression : a, env)); s.flags.used = true; }
      });
      f = find(f);
      const er = errShapeOf(env);
      if (er) { f.flags.canThrow = true; merge(sub(f, 'err', 'error'), er); }
      if (discard) return f.ret ? find(f.ret) : mk('v');
      const r = sub(f, 'ret', f.name.replace(/^(get|fetch|load|find|select|create|compute|calculate)(?=[A-Z])/, '').replace(/^[A-Z]/, (c) => c.toLowerCase()));
      r.flags.called = true;
      return r;
    }

    // ---- run the analysis for each target
    let topEnv = new Env(null);
    const results = [];
    for (const t of targets) {
      fnCache.clear();
      topScope.forEach((d) => { d.shape = null; });
      externals.forEach((e) => { e.shape = null; });
      strPool = []; numPool = [];
      const self = new Shape('this');
      if (t.classNode) self.types.push(t.classNode);
      self.kinds.add('object');
      cur = { self, deps: new Map(), switchDeps: new Set(), ext: new Set(), console: new Set(), random: new Shape('random'), usesTimers: false, usesDate: false };
      touch = null;
      const info = fnInfo(t.fn, topEnv);
      // second pass: hints found late (merges) now reach early expressions
      fnCache.delete(t.fn);
      const info2 = fnInfo(t.fn, topEnv);
      info.params.forEach((p, i) => merge(info2.params[i], p));
      const goals = collectGoals(t.fn, sf);
      const params = t.fn.parameters.filter((p) => p.name.getText() !== 'this').map((p, i) => ({ name: ts.isIdentifier(p.name) ? p.name.text : `arg${i + 1}`, shape: info2.params[i], optional: !!(p.questionToken || p.initializer), rest: !!p.dotDotDotToken }));
      results.push({
        ...t, params, self, goals, deps: cur.deps, externals: [...cur.ext].map((e) => ({ ...e })),
        console: [...cur.console], random: cur.random.kinds.size ? cur.random : null,
        usesTimers: cur.usesTimers, usesDate: cur.usesDate,
        isAsync: !!(ts.getCombinedModifierFlags(t.fn) & ts.ModifierFlags.Async),
        strPool: strPool.filter((s) => !s.includes(RAW)).slice(0, 40), numPool: numPool.slice(0, 40),
        fnRange: [t.fn.getStart(sf), t.fn.end],
      });
    }
    const allExternals = [...externals.values()].filter((e) => e.used);
    const unknown = allExternals.filter((e) => e.module === '' && e.role !== 'global').map((e) => e.name);
    if (unknown.length) warnings.push(`Not defined in the paste: ${unknown.join(', ')}. Paste the import line or the definition too; until then the spec imports it from './TODO'.`);
    if (extendsClass) warnings.push(`The base class ${extendsClass} is not executed here, so calls to super are treated as empty.`);
    if (/takeUntilDestroyed\(\s*\)/.test(src)) warnings.push('takeUntilDestroyed() without a DestroyRef only works inside an injection context. Pass a DestroyRef to test this method.');
    return { sf, src, wrapped, targets: results, warnings, externals: allExternals, classNames: [...new Set(results.map((r) => r.className).filter(Boolean))], topNames: [...topScope.keys()].filter((k) => { const n = topScope.get(k).node; return !(n.modifiers && n.modifiers.some((m) => m.kind === K.DeclareKeyword)); }) };
  }

  Object.assign(U, { analyze, Shape, find, BOOL_NAME, isPascal });
})(typeof window !== 'undefined' ? window : globalThis);
