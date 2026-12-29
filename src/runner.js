/*
 * Step 2: execution.
 * Instruments the source, builds concrete inputs from the shapes and runs the function many
 * times, keeping the inputs that reach new branches (a small coverage-guided search).
 */
(function (root) {
  'use strict';
  const ts = root.ts, K = ts.SyntaxKind, rx = root.rxjs;
  const U = root.UTGen;
  const { find, BOOL_NAME, RAW } = U;
  const NOW = Date.parse('2025-01-15T12:00:00.000Z');
  const ADVANCE = 10000;
  U.NOW_ISO = new Date(NOW).toISOString();
  U.ADVANCE = ADVANCE;
  const native = { setTimeout: root.setTimeout, Date: root.Date };

  // ---------------------------------------------------------------- instrumentation
  function compile(model) {
    const f = ts.factory;
    const call = (name, ...a) => f.createCallExpression(f.createIdentifier(name), undefined, a);
    const str = (s) => f.createStringLiteral(s);
    const transformer = (ctx) => (sf) => {
      const id = (n) => n.getStart(sf) + ':' + n.end;
      const visit = (n) => {
        const v = (x) => ts.visitNode(x, visit);
        const comma = (key, node) => f.createParenthesizedExpression(f.createComma(call('__c', str(key)), v(node)));
        const dec = (node) => call('__b', str('d' + id(node)), v(node));
        const loopBody = (body, key) => {
          const b = v(body);
          const pre = [f.createExpressionStatement(call('__loop'))];
          if (key) pre.push(f.createExpressionStatement(call('__c', str(key))));
          return f.createBlock([...pre, ...(ts.isBlock(b) ? b.statements : [b])], true);
        };
        const block = (b, key) => f.updateBlock(b, [f.createExpressionStatement(call('__c', str(key))), ...ts.visitNodes(b.statements, visit)]);
        if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return n;
        if (ts.isIfStatement(n)) return f.updateIfStatement(n, dec(n.expression), v(n.thenStatement), n.elseStatement && v(n.elseStatement));
        if (ts.isConditionalExpression(n)) return f.updateConditionalExpression(n, dec(n.condition), n.questionToken, v(n.whenTrue), n.colonToken, v(n.whenFalse));
        if (ts.isWhileStatement(n)) return f.updateWhileStatement(n, dec(n.expression), loopBody(n.statement));
        if (ts.isDoStatement(n)) return f.updateDoStatement(n, loopBody(n.statement), dec(n.expression));
        if (ts.isForStatement(n)) return f.updateForStatement(n, n.initializer && v(n.initializer), n.condition && dec(n.condition), n.incrementor && v(n.incrementor), loopBody(n.statement));
        if (ts.isForOfStatement(n)) return f.updateForOfStatement(n, n.awaitModifier, v(n.initializer), v(n.expression), loopBody(n.statement, 'c' + id(n.statement)));
        if (ts.isForInStatement(n)) return f.updateForInStatement(n, v(n.initializer), v(n.expression), loopBody(n.statement, 'c' + id(n.statement)));
        if (ts.isBinaryExpression(n) && U.LOGICAL.has(n.operatorToken.kind)) {
          const left = n.operatorToken.kind === K.QuestionQuestionToken ? call('__n', str('d' + id(n.left)), v(n.left)) : dec(n.left);
          return f.updateBinaryExpression(n, left, n.operatorToken, comma('c' + id(n.right), n.right));
        }
        if (ts.isBinaryExpression(n) && U.LOGICAL_ASSIGN.has(n.operatorToken.kind)) return f.updateBinaryExpression(n, v(n.left), n.operatorToken, comma('c' + id(n.right), n.right));
        if (ts.isCaseClause(n)) return f.updateCaseClause(n, v(n.expression), [f.createExpressionStatement(call('__c', str('c' + id(n)))), ...ts.visitNodes(n.statements, visit)]);
        if (ts.isDefaultClause(n)) return f.updateDefaultClause(n, [f.createExpressionStatement(call('__c', str('c' + id(n)))), ...ts.visitNodes(n.statements, visit)]);
        if (ts.isCatchClause(n)) return f.updateCatchClause(n, n.variableDeclaration, block(n.block, 'c' + id(n)));
        if (ts.isParameter(n) && n.initializer) return f.updateParameterDeclaration(n, n.modifiers, n.dotDotDotToken, v(n.name), n.questionToken, n.type, comma('c' + id(n.initializer), n.initializer));
        if (ts.isBindingElement(n) && n.initializer) return f.updateBindingElement(n, n.dotDotDotToken, n.propertyName, v(n.name), comma('c' + id(n.initializer), n.initializer));
        if (ts.isArrowFunction(n)) {
          const key = 'c' + id(n.body);
          return f.updateArrowFunction(n, n.modifiers, n.typeParameters, ts.visitNodes(n.parameters, visit), n.type, n.equalsGreaterThanToken, ts.isBlock(n.body) ? block(n.body, key) : comma(key, n.body));
        }
        if (ts.isFunctionExpression(n) && n.body) return f.updateFunctionExpression(n, n.modifiers, n.asteriskToken, n.name, n.typeParameters, ts.visitNodes(n.parameters, visit), n.type, block(n.body, 'c' + id(n.body)));
        if (ts.isFunctionDeclaration(n) && n.body && !ts.isSourceFile(n.parent)) return f.updateFunctionDeclaration(n, n.modifiers, n.asteriskToken, n.name, n.typeParameters, ts.visitNodes(n.parameters, visit), n.type, block(n.body, 'c' + id(n.body)));
        return ts.visitEachChild(n, visit, ctx);
      };
      return ts.visitEachChild(sf, visit, ctx);
    };
    const out = ts.transpileModule(model.src, {
      fileName: 'input.ts',
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: false, removeComments: true },
      transformers: { before: [transformer] },
    }).outputText;
    const free = model.externals.filter((e) => e.implied || e.role === 'global').map((e) => e.name);
    const names = ['exports', 'require', 'console', 'Date', 'Math', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', '__b', '__n', '__c', '__loop', ...free];
    const fn = new Function(...names, `${out}\nreturn { ${model.topNames.join(', ')} };`);
    return { fn, free };
  }

  // ---------------------------------------------------------------- stand-ins
  /** Swallows every operation: used for third-party objects whose behaviour is unknown here. */
  const OPAQUE = new WeakSet();
  function opaque() {
    const p = new Proxy(function () {}, {
      get: (t, k) => (k === Symbol.toPrimitive ? () => 'opaque' : k === Symbol.iterator ? () => [][Symbol.iterator]() : k === 'then' ? undefined : typeof k === 'symbol' ? undefined : p),
      apply: () => p, construct: () => p, set: () => true, has: () => true,
    });
    OPAQUE.add(p);
    return p;
  }
  const classStubs = new Map();
  function classStub(name) {
    if (!classStubs.has(name)) {
      const C = { [name]: class { constructor() { return opaque(); } } }[name];
      Object.setPrototypeOf(C.prototype, new Proxy({}, { get: (t, k) => (k in Object.prototype || typeof k === 'symbol' ? Object.prototype[k] : () => undefined) }));
      classStubs.set(name, new Proxy(C, { get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : opaque()) }));
    }
    return classStubs.get(name);
  }

  // ---------------------------------------------------------------- strings matching a regular expression
  function sampleRegex(src) {
    let i = 0;
    const peek = () => src[i];
    function alt(first) { const opts = [seq()]; while (peek() === '|') { i++; opts.push(seq()); } return opts[first ? 0 : 0]; }
    function seq() { let out = ''; while (i < src.length && peek() !== '|' && peek() !== ')') { const a = atom(); const n = quant(); out += a.repeat(n); } return out; }
    function quant() {
      let n = 1;
      if (peek() === '*') { i++; n = 1; } else if (peek() === '+') { i++; n = 2; } else if (peek() === '?') { i++; n = 1; }
      else if (peek() === '{') { const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i)); if (m) { i += m[0].length; n = +m[1] || 1; } }
      if (peek() === '?') i++;
      return n;
    }
    const esc = (c) => ({ d: '1', w: 'a', s: ' ', D: 'a', W: '-', S: 'a', b: '', B: '', n: '\n', t: '\t' }[c] ?? c);
    function atom() {
      const c = src[i++];
      if (c === '^' || c === '$') return '';
      if (c === '.') return 'a';
      if (c === '\\') return esc(src[i++]);
      if (c === '(') {
        let skip = false;
        const m = /^\?(<?[=!]|:|<[^>]+>)/.exec(src.slice(i));
        if (m) { i += m[0].length; skip = /[=!]$/.test(m[1]); }
        const r = alt(); i++; return skip ? '' : r;
      }
      if (c === '[') {
        let neg = false, first = null; const set = [];
        if (peek() === '^') { neg = true; i++; }
        while (i < src.length && peek() !== ']') { let ch = src[i++]; if (ch === '\\') ch = esc(src[i++]); if (first === null) first = ch; set.push(ch); if (peek() === '-' && src[i + 1] !== ']') { i++; set.push('-' + src[i++]); } }
        i++;
        if (!neg) return first || '';
        return ['a', '1', '_', 'Z', ' '].find((x) => !set.includes(x)) || 'x';
      }
      return c;
    }
    try { return alt(true); } catch { return ''; }
  }
  const COMMON = ['test@example.com', 'Abcdef1!', 'Abcdefgh123!', '1234567890', '+15551234567', '555-123-4567', '(555) 123-4567', '2025-01-15', '12:30', 'https://example.com', '123', '12345', 'abc', 'ABC', 'Abc', 'a1', '#ffffff', 'a b', '!'];
  function regexCandidates(list) {
    const out = [];
    for (const text of list) {
      let re; const end = text.lastIndexOf('/');
      try { re = new RegExp(text.slice(1, end), text.slice(end + 1).replace('g', '').replace('y', '')); } catch { continue; }
      const own = sampleRegex(text.slice(1, end));
      out.push(...[own, ...COMMON].filter((s) => re.test(s)).slice(0, 3), ...COMMON.concat('').filter((s) => !re.test(s)).slice(0, 2));
    }
    return out;
  }

  // ---------------------------------------------------------------- candidate values
  const lit = (v) => ({ t: 'lit', v });
  function defaultString(name) {
    const n = name.toLowerCase();
    if (/email/.test(n)) return 'test@example.com';
    if (/url|link|href/.test(n)) return 'https://example.com';
    if (/date|time$/.test(n)) return '2025-01-15';
    if (/id$/.test(n)) return 'id-1';
    if (/^(first)?name$/.test(n)) return 'John';
    if (/lastname/.test(n)) return 'Doe';
    if (/message/.test(n)) return 'Test error';
    return 'test';
  }
  function candidates(shape, pools) {
    const s = find(shape);
    if (s.cands) return s.cands;
    const k = new Set(s.kinds);
    const out = [];
    const lits = s.lits.slice();
    if (s.flags.opaqueType && !s.props.size && lits.length) k.delete('object'); // an enum we cannot see
    const strs = lits.filter((v) => typeof v === 'string'), nums = lits.filter((v) => typeof v === 'number'), bools = lits.filter((v) => typeof v === 'boolean');
    if (!k.size) {
      if (s.ret || s.cbs.size) k.add('fn');
      else if (s.inner) k.add('observable');
      else if (s.inst.size) k.add('object');
      else if (s.elem) k.add('array');
      else if (s.props.size) k.add('object');
      else if (nums.length) k.add('number');
      else if (strs.length || s.regexes.length || s.flags.dateLike) k.add('string');
      else if (bools.length || (s.flags.truthy && (BOOL_NAME.test(s.name) || !s.flags.used))) k.add('boolean');
      else if (s.flags.sized) { k.add('string'); k.add('array'); }
      else if (s.flags.void) { s.cands = [lit(undefined)]; return s.cands; }
    }
    if (k.has('fn')) { out.push({ t: 'fn' }); if (s.flags.canThrow && !(s.ret && find(s.ret).kinds.has('promise'))) out.push({ t: 'fn', fail: true }); }
    if (k.has('observable')) {
      if (s.flags.notifier) out.push({ t: 'obs', mode: 'never' });
      else if (!s.inner && s.props.size) out.push({ t: 'obj' });
      else { out.push({ t: 'obs', mode: 'ok' }); if (s.flags.canErr) out.push({ t: 'obs', mode: 'err' }); out.push({ t: 'obs', mode: 'empty' }); }
    }
    if (k.has('promise')) { out.push({ t: 'prom', mode: 'ok' }); if (s.flags.canErr) out.push({ t: 'prom', mode: 'err' }); }
    if (k.has('error')) {
      for (const c of s.inst) if (c !== 'Error') out.push({ t: 'obj', inst: c });
      out.push({ t: 'error' });
      if (s.inst.size) out.push(lit('Test error'));
      if (s.props.size) out.push({ t: 'obj' });
    }
    if (k.has('array')) {
      if (s.flags.tuple) out.push({ t: 'arr', n: s.flags.tuple });
      const lens = [...s.lens].filter((n) => n <= 200).sort((a, b) => a - b);
      [...new Set([1, 0, 2, ...lens, 3])].forEach((n) => out.push({ t: 'arr', n }));
    }
    if (k.has('date')) ['2025-01-15T12:00:00.000Z', '2020-01-01T00:00:00.000Z', '2030-12-31T00:00:00.000Z', '2025-01-15T00:00:00.000Z', '2025-01-18T09:00:00.000Z', null].forEach((iso) => out.push({ t: 'date', iso }));
    if (k.has('map')) [1, 0, 2].forEach((n) => out.push({ t: 'map', n }));
    if (k.has('set')) [1, 0, 2].forEach((n) => out.push({ t: 'set', n }));
    if (k.has('json')) { out.push({ t: 'json' }, lit('{invalid json')); s.nulls.add('null'); }
    if (k.has('object') && !k.has('error') && !k.has('fn') && !k.has('observable')) {
      for (const c of s.inst) out.push({ t: 'obj', inst: c });
      out.push({ t: 'obj' });
      if (s.flags.emptyable) out.push({ t: 'empty' });
      for (const [name, p] of s.props) if (find(p).flags.optional) out.push({ t: 'obj', without: name });
    }
    if (k.has('dict')) [1, 0, 2].forEach((n) => out.push({ t: 'dict', n }));
    if (k.has('boolean')) out.push(lit(true), lit(false));
    if (k.has('string') || (!k.has('string') && strs.length && !k.has('json'))) {
      const own = strs.slice();
      if (s.flags.numeric) own.push(...nums.map(String), '1', '0', 'abc', '');
      if (s.flags.dateLike) own.push('2025-01-15', '2020-01-01', '2030-12-31', '2000-06-15', '2010-06-15', 'invalid-date');
      own.push(...regexCandidates(s.regexes));
      const d = defaultString(s.name);
      if (own.length || !k.has('string')) own.push(d); else own.unshift(d);
      [...s.lens].filter((n) => n <= 5000).sort((a, b) => a - b).forEach((n) => own.push('a'.repeat(n)));
      if (k.has('string')) own.push('', 'unknown');
      own.forEach((v) => out.push(lit(v)));
    }
    if (k.has('number') || nums.length) {
      if (!(k.has('string') && s.flags.numeric)) {
        const own = nums.slice();
        if (k.has('number')) own.push(1, 0, -1, 2, 3, 4, 10, 100);
        if (s.flags.nan) own.push(NaN, 1.5);
        own.forEach((v) => out.push(lit(v)));
      }
    }
    if (s.flags.nan && k.has('string')) out.push(lit('abc'));
    if (!out.length) { // nothing known: guess from the name
      if (s.name === 'random') out.push(lit(0.5), lit(0), lit(0.999));
      else if (BOOL_NAME.test(s.name)) out.push(lit(true), lit(false));
      else if (/(^|_)(id|count|age|total|amount|price|qty|quantity|index|size|year|page|num|number)$|(Id|Count|Age|Total|Amount|Price|Qty|Quantity|Index|Size|Year|Page|Num|Number)$/.test(s.name)) out.push(lit(1), lit(0));
      else out.push(lit(defaultString(s.name)));
      if (!s.flags.used && !s.flags.called && !s.flags.truthy) out.push(lit(undefined));
    }
    if (s.flags.mixed) out.push(lit('test'), lit(1), lit(true), { t: 'obj' }, lit(null), lit(undefined));
    if (s.flags.truthy && !s.nulls.size && !k.has('boolean') && !k.has('string') && !k.has('number')) out.push(lit(undefined));
    if (s.nulls.has('undefined')) out.push(lit(undefined));
    if (s.nulls.has('null')) out.push(lit(null));
    // literals from elsewhere in the function, as a last resort
    if (k.has('string') && !s.flags.closed) pools.strPool.forEach((v) => out.push(lit(v)));
    if (k.has('number')) pools.numPool.forEach((v) => out.push(lit(v)));
    const seen = new Set();
    s.cands = out.filter((c) => { const key = c.t + '|' + (c.t === 'lit' ? typeof c.v + (Object.is(c.v, -0) ? '-0' : String(c.v)) : JSON.stringify(c)); return !seen.has(key) && seen.add(key); });
    return s.cands;
  }

  // ---------------------------------------------------------------- building values
  const ident = (k) => /^[A-Za-z_$][\w$]*$/.test(k);
  const member = (base, k) => (ident(k) ? `${base}.${k}` : `${base}[${JSON.stringify(k)}]`);

  class Builder {
    constructor(run, target) { this.run = run; this.target = target; }
    pick(shape, path) {
      const cands = candidates(shape, this.target);
      const want = this.run.scenario.get(path);
      const chosen = want && cands.includes(want) ? want : cands[0];
      this.run.visited.set(path, { shape: find(shape), cands, chosen });
      return chosen;
    }
    /** expr is how the spec can reach this value (null when it cannot). */
    build(shape, path, expr, depth = 0) {
      const s = find(shape);
      if (depth > 7) return undefined;
      const c = this.pick(s, path);
      const sub = (x, p, e) => this.build(x, `${path}.${p}`, e, depth + 1);
      const props = (o) => { for (const [k, v] of s.props) if (k !== c.without) o[k] = sub(v, k, expr && member(expr, k)); return o; };
      switch (c.t) {
        case 'lit': return c.v;
        case 'empty': return {};
        case 'obj': return props(c.inst ? Object.create(this.run.resolveClass(c.inst).prototype) : {});
        case 'error': { const e = new Error('Test error'); for (const [k, v] of s.props) { const x = sub(v, k, null); Object.defineProperty(e, k, { value: x, enumerable: k !== 'message', configurable: true, writable: true }); } this.run.injected.add(e); return e; }
        case 'arr': return Array.from({ length: c.n }, (_, i) => { const p = s.props.get(String(i)); return p ? sub(p, i, null) : s.elem ? sub(s.elem, `[${i}]`, expr && `${expr}[${i}]`) : i + 1; });
        case 'date': return new this.run.Date(c.iso === null ? NaN : c.iso);
        case 'set': return new Set(Array.from({ length: c.n }, (_, i) => (s.elem ? sub(s.elem, `[${i}]`, null) : i)));
        case 'map': return new Map(Array.from({ length: c.n }, (_, i) => [s.key ? sub(s.key, `k${i}`, null) : `key${i}`, s.elem ? sub(s.elem, `[${i}]`, null) : i]));
        case 'dict': { const o = props({}); for (let i = 0; i < c.n; i++) { let k = s.key ? sub(s.key, `k${i}`, null) : `key${i + 1}`; if (typeof k !== 'string' && typeof k !== 'number' || k in o) k = `key${i + 1}`; o[k] = s.elem ? sub(s.elem, `[${i}]`, null) : i + 1; } return o; }
        case 'json': return JSON.stringify(s.json ? sub(s.json, 'json', null) : {});
        case 'prom': { if (c.mode === 'err') { const e = this.error(s, path, depth); const p = Promise.reject(e); p.catch(() => {}); this.run.promises = true; return p; } this.run.promises = true; return Promise.resolve(s.inner ? sub(s.inner, 'inner', null) : undefined); }
        case 'obs': {
          let o;
          if (c.mode === 'never') o = new rx.Observable();
          else if (c.mode === 'empty') o = rx.EMPTY.pipe();
          else if (c.mode === 'err') { const e = this.error(s, path, depth); o = rx.throwError(() => e); }
          else o = rx.of(s.inner ? sub(s.inner, 'inner', null) : undefined);
          return s.props.size ? props(o) : o;
        }
        case 'fn': {
          const mock = { expr, calls: [], shape: s, path };
          const cbs = [...s.cbs].map(([i, shapes]) => [i, shapes.map((x, j) => sub(x, `cb${i}.${j}`, null))]);
          let err, value, isPromise = null;
          if (c.fail) err = this.error(s, path, depth);
          else if (s.ret && !s.flags.voidFn) {
            value = sub(s.ret, 'ret()', null);
            const rc = this.run.visited.get(`${path}.ret()`);
            if (rc && rc.chosen.t === 'prom') isPromise = rc.chosen.mode;
          }
          const run = this.run;
          const f = function (...args) {
            mock.calls.push(args);
            for (const [i, vals] of cbs) if (typeof args[i] === 'function') args[i](...vals);
            if (c.fail) throw err;
            if (isPromise) run.promises = true;
            return value;
          };
          this.run.mocks.push(mock);
          this.run.mockFns.add(f);
          for (const [k, v] of s.props) Object.defineProperty(f, k, { value: sub(v, k, expr && member(expr, k)), configurable: true, writable: true, enumerable: true });
          return f;
        }
      }
    }
    error(s, path, depth) {
      if (!s.err) { const e = new Error('Test error'); this.run.injected.add(e); return e; }
      return this.build(s.err, `${path}.err`, null, depth + 1);
    }
  }

  // ---------------------------------------------------------------- one execution
  class Clock {
    constructor() { this.now = NOW; this.q = []; this.id = 0; }
    add(fn, ms, args, every) { const t = { id: ++this.id, at: this.now + Math.max(0, +ms || 0), fn, args, every: every ? Math.max(1, +ms || 1) : 0 }; this.q.push(t); return t.id; }
    clear(id) { this.q = this.q.filter((t) => t.id !== id); }
    next(limit) { let b = null; for (const t of this.q) if (t.at <= limit && (!b || t.at < b.at)) b = t; return b; }
    fire(t) { this.now = Math.max(this.now, t.at); if (t.every) t.at += t.every; else this.clear(t.id); t.fn(...t.args); }
  }
  class LoopLimit extends Error {}
  const flush = async (n) => { for (let i = 0; i < n; i++) await null; };

  async function execute(model, compiled, target, scenario) {
    const clock = new Clock();
    const RealDate = native.Date;
    const FakeDate = class Date extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock.now); } static now() { return clock.now; } };
    const run = {
      scenario, visited: new Map(), hits: new Set(), mocks: [], mockFns: new WeakSet(), injected: new Set(), Date: FakeDate, promises: false,
      invalid: null, reads: new Set(), writes: new Set(), before: new Map(), after: new Map(), args: [], kind: 'return',
    };
    let loops = 0, top = {};
    const instr = {
      __b: (id, v) => { run.hits.add(id + (v ? 'T' : 'F')); return v; },
      __n: (id, v) => { run.hits.add(id + (v !== null && v !== undefined ? 'T' : 'F')); return v; },
      __c: (id) => { run.hits.add(id); },
      __loop: () => { if (++loops > 20000) { run.invalid = 'loop'; throw new LoopLimit('loop limit'); } },
    };
    run.resolveClass = (n) => (top[n] && top[n].prototype ? top[n] : model.externals.some((e) => e.name === n) ? classStub(n) : typeof root[n] === 'function' ? root[n] : classStub(n));
    const b = new Builder(run, target);

    const saved = { setTimeout: root.setTimeout, setInterval: root.setInterval, clearTimeout: root.clearTimeout, clearInterval: root.clearInterval, now: RealDate.now };
    const timers = {
      setTimeout: (f, ms, ...a) => clock.add(f, ms, a), setInterval: (f, ms, ...a) => clock.add(f, ms, a, true),
      clearTimeout: (i) => clock.clear(i), clearInterval: (i) => clock.clear(i),
    };
    Object.assign(root, timers);
    RealDate.now = () => clock.now;
    try {
      // imports and globals
      const ext = {};
      const byModule = new Map();
      for (const e of model.externals) {
        const own = target.externals.find((x) => x.name === e.name);
        let v;
        if (e.role === 'rxjs') v = rx[e.imported === 'default' ? e.name : e.imported];
        else if (e.role === 'untilDestroyed') v = (ref) => (src) => { if (ref && ref.onDestroy) ref.onDestroy(() => {}); return src; };
        else if (e.role === 'class') v = classStub(e.name);
        else if (e.role === 'raw') v = new Proxy({ [Symbol.toPrimitive]: () => RAW + e.name + RAW }, { get: (t, k) => (typeof k === 'symbol' ? t[k] : `${RAW}${e.name}.${k}${RAW}`) });
        else if (own && own.shape) { v = b.build(own.shape, `ext:${e.name}`, e.name); }
        if (e.role === 'raw' && !e.shape && /^[A-Z][A-Z0-9_]+$/.test(e.name)) v = `${RAW}${e.name}${RAW}`;
        ext[e.name] = v;
        if (!byModule.has(e.module)) byModule.set(e.module, {});
        byModule.get(e.module)[e.imported] = v;
      }
      const require = (m) => { const o = byModule.get(m) || {}; return o['*'] || o; };
      const math = target.random ? Object.assign(Object.create(Math), { random: () => rnd }) : Math;
      if (target.random) Object.getOwnPropertyNames(Math).forEach((k) => { if (k !== 'random') math[k] = Math[k]; });
      const rnd = target.random ? b.build(target.random, 'random', null) : 0;
      const quiet = new Proxy({}, { get: () => () => {} });
      const values = { exports: {}, require, console: quiet, Date: FakeDate, Math: math, ...timers, requestAnimationFrame: (f) => clock.add(f, 16, [clock.now]), ...instr };
      try {
        top = compiled.fn(...['exports', 'require', 'console', 'Date', 'Math', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', '__b', '__n', '__c', '__loop'].map((n) => values[n]), ...compiled.free.map((n) => ext[n]));
      } catch (e) { run.invalid = 'module'; run.moduleError = e; return run; }

      // `this`
      let self;
      if (target.className) {
        const Cls = top[target.className];
        self = target.isStatic ? Cls : Object.create(Cls.prototype);
        for (const [k, shape] of find(target.self).props) {
          if (k === target.name && target.kind !== 'method') continue;
          let v = b.build(shape, `this.${k}`, member('$self', k));
          run.before.set(k, v);
          run.beforeCode = run.beforeCode || new Map();
          run.beforeCode.set(k, U.serialize(v, run));
          Object.defineProperty(self, k, { enumerable: true, configurable: true, get: () => { if (!run.writes.has(k)) run.reads.add(k); return v; }, set: (x) => { run.writes.add(k); v = x; } });
          run.after.set(k, () => v);
        }
      }
      // arguments
      target.params.forEach((p, i) => { run.args.push(b.build(p.shape, `arg:${p.name}`, `$arg${i}`)); });
      run.argCode = run.args.map((a) => U.serialize(a, run));
      let args = run.args.slice();
      const last = target.params[target.params.length - 1];
      if (last && last.rest) { const r = args.pop(); if (Array.isArray(r)) args.push(...r); }

      const fail = (e) => { run.kind = run.kind === 'promise' ? 'reject' : 'throw'; run.error = e; if (e instanceof LoopLimit) run.invalid = 'loop'; };
      let settled = true;
      try {
        let r;
        if (target.kind === 'getter') r = self[target.name];
        else if (target.kind === 'setter') { self[target.name] = args[0]; }
        else if (target.className) r = self[target.name](...args);
        else r = top[target.name](...args);
        run.value = r;
        if (r instanceof Promise) {
          run.kind = 'promise'; settled = false;
          r.then((v) => { settled = true; run.value = v; }, (e) => { settled = true; fail(e); });
        } else if (r instanceof rx.Observable) {
          run.kind = 'observable'; run.emitted = [];
          r.subscribe({ next: (v) => run.emitted.length < 20 && run.emitted.push(v), error: (e) => { run.obsError = e; run.obsFailed = true; }, complete: () => { run.completed = true; } });
        }
      } catch (e) { fail(e); }

      // let promises and timers finish
      const waits = run.promises || run.kind !== 'return' && run.kind !== 'throw' && run.kind !== 'observable';
      if (waits) await flush(12);
      const limit = target.usesTimers ? NOW + ADVANCE : NOW;
      for (let n = 0, t; n < 3000 && (t = clock.next(limit)); n++) {
        try { clock.fire(t); } catch (e) { run.invalid = run.invalid || 'async error'; }
        if (waits) await flush(6);
        if (loops > 20000) break;
      }
      if (target.usesTimers) clock.now = NOW + ADVANCE;
      if (waits) await flush(12);
      if (!settled) run.invalid = 'never settles';

      const isNative = (e) => e instanceof Error && !run.injected.has(e) && (e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError || e instanceof SyntaxError) && !new RegExp(`new ${e.name}\\b`).test(model.src);
      run.crash = (run.error !== undefined && isNative(run.error)) || (run.obsFailed && isNative(run.obsError));
      run.nativeError = run.crash;
      run.loops = loops;
      run.stateAfter = new Map([...run.after].map(([k, g]) => [k, g()]));
      run.outcome = outcomeKey(run);
      return run;
    } finally {
      Object.assign(root, { setTimeout: saved.setTimeout, setInterval: saved.setInterval, clearTimeout: saved.clearTimeout, clearInterval: saved.clearInterval });
      RealDate.now = saved.now;
    }
  }
  const outcomeKey = (run) => [run.kind, U.serialize(run.kind === 'observable' ? run.emitted : run.error !== undefined ? run.error : run.value, run).code, ...[...run.stateAfter].map(([k, v]) => k + U.serialize(v, run).code)].join('|');

  // ---------------------------------------------------------------- the search
  function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  async function explore(model, compiled, target, opts = {}) {
    const rand = rng(42);
    const goals = target.goals;
    const wanted = new Set(goals.map((g) => g.id));
    const best = new Map(), reach = new Map(), corpus = [];
    let runs = 0;
    const deadline = performance.now() + (opts.timeMs || 4000);
    const nonDefault = (run) => { let n = 0; for (const v of run.visited.values()) if (v.chosen !== v.cands[0]) n++; return n; };
    const scoreOf = (run) => (run.crash ? 1000 : 0) + (run.kind === 'throw' || run.kind === 'reject' ? 0.5 : 0) + nonDefault(run) + run.visited.size * 0.01 + run.loops * 0.001;
    let moduleError = null;
    const attempt = async (scenario) => {
      runs++;
      const run = await execute(model, compiled, target, scenario);
      if (run.moduleError) moduleError = run.moduleError;
      if (run.invalid) return run;
      run.score = scoreOf(run);
      let fresh = false;
      for (const h of run.hits) {
        if (!wanted.has(h)) continue;
        const cur = best.get(h);
        if (!cur) fresh = true;
        if (!cur || run.score < cur.score) best.set(h, run);
      }
      if (!run.crash) for (const h of run.hits) if (h[0] === 'd') {
        const l = reach.get(h) || []; if (l.length < 8) { l.push(run); reach.set(h, l); }
      }
      if (fresh) corpus.push(run);
      return run;
    };
    const done = () => goals.every((g) => best.has(g.id) && !best.get(g.id).crash);

    const first = await attempt(new Map());
    if (first.invalid === 'module') return { tests: [], runs, covered: new Set(), error: `The pasted code failed while loading: ${moduleError && moduleError.message}` };
    if (!first.invalid && !corpus.includes(first)) corpus.push(first);

    // every single change from the default inputs
    const tried = new Set();
    const queue = [...first.visited];
    for (let i = 0; i < queue.length && runs < 1500 && performance.now() < deadline && !done(); i++) {
      const [path, v] = queue[i];
      if (tried.has(path)) continue; tried.add(path);
      for (const c of v.cands.slice(0, 40)) {
        if (c === v.chosen) continue;
        const r = await attempt(new Map([[path, c]]));
        for (const [p, w] of r.visited) if (!first.visited.has(p) && !tried.has(p)) queue.push([p, w]);
      }
    }

    // goal-directed: start from inputs that get close, change what the condition reads
    const byId = new Map(goals.map((g) => [g.id, g]));
    const missing = () => goals.filter((g) => !best.has(g.id) || best.get(g.id).crash);
    const failed = new Map();
    while (performance.now() < deadline && runs < (opts.maxRuns || 12000)) {
      const open = missing().filter((g) => (failed.get(g.id) || 0) < (g.soft ? 300 : 1500));
      if (!open.length) break;
      const goal = open[Math.floor(rand() * Math.min(open.length, 4))];
      failed.set(goal.id, (failed.get(goal.id) || 0) + 1);
      const near = goal.decision ? [...(reach.get(goal.decision + 'T') || []), ...(reach.get(goal.decision + 'F') || [])] : [];
      const pool = near.length && rand() < 0.8 ? near : corpus.length ? corpus : [first];
      const base = pool[Math.floor(rand() * pool.length)];
      const dep = target.deps.get(goal.decision || goal.id);
      const depIds = dep && new Set([...dep].map(find));
      const all = [...base.visited];
      const focus = depIds ? all.filter(([, v]) => depIds.has(find(v.shape))) : [];
      const sc = new Map(base.scenario);
      const n = 1 + Math.floor(rand() * 4);
      for (let i = 0; i < n; i++) {
        const from = focus.length && rand() < 0.7 ? focus : all;
        if (!from.length) break;
        const [path, v] = from[Math.floor(rand() * from.length)];
        const r = rand();
        sc.set(path, v.cands[Math.floor((r < 0.6 ? r / 0.6 : Math.pow(rand(), 2)) * v.cands.length)]);
      }
      await attempt(sc);
      if (runs % 400 === 0) await new Promise((r) => native.setTimeout.call(root, r, 0)); // keep the page responsive
    }

    // ---- pick the tests
    const chosen = [];
    const covered = new Set();
    const take = async (run, need) => {
      run = await minimise(run, need);
      const ok = await verify(run);
      if (!ok) return false;
      run.news = goals.filter((g) => run.hits.has(g.id) && !covered.has(g.id));
      run.hits.forEach((h) => wanted.has(h) && covered.add(h));
      chosen.push(run);
      return true;
    };
    async function minimise(run, need) {
      let cur = run;
      for (const [path, c] of [...run.scenario]) {
        if (!cur.scenario.has(path)) continue;
        const sc = new Map(cur.scenario); sc.delete(path);
        const r = await execute(model, compiled, target, sc);
        if (!r.invalid && !(r.crash && !cur.crash) && need.every((id) => r.hits.has(id))) { r.score = scoreOf(r); cur = r; }
      }
      return cur;
    }
    async function verify(run) {
      let unhandled = false;
      const onRej = (e) => { unhandled = true; if (e && e.preventDefault) e.preventDefault(); };
      const isNode = typeof window === 'undefined';
      if (isNode) process.on('unhandledRejection', onRej); else window.addEventListener('unhandledrejection', onRej);
      const again = await execute(model, compiled, target, run.scenario);
      if (run.promises || target.isAsync) await new Promise((r) => native.setTimeout.call(root, r, 0));
      if (isNode) process.off('unhandledRejection', onRej); else window.removeEventListener('unhandledrejection', onRej);
      run.unstable = again.outcome !== run.outcome;
      return !unhandled && !again.invalid;
    }
    if (!first.invalid && !first.crash) await take(first, [...first.hits].filter((h) => wanted.has(h)));
    for (const soft of [false, true]) {
      for (const g of goals) {
        if (g.soft !== soft || covered.has(g.id) || !best.has(g.id)) continue;
        const r = best.get(g.id);
        if (soft && r.crash) continue;
        await take(r, [g.id]);
      }
    }
    if (!chosen.length) { const any = corpus.find((r) => !r.invalid); if (any) await take(any, []); }
    // drop tests that later ones made redundant
    for (let i = chosen.length - 1; i > 0; i--) {
      const rest = new Set(); chosen.forEach((r, j) => j !== i && r.hits.forEach((h) => rest.add(h)));
      if (![...chosen[i].hits].some((h) => wanted.has(h) && !rest.has(h))) chosen.splice(i, 1);
    }
    const seen = new Set();
    chosen.forEach((r) => { r.news = goals.filter((g) => r.hits.has(g.id) && !seen.has(g.id)); r.news.forEach((g) => seen.add(g.id)); });
    return { tests: chosen, runs, covered, byId, failReason: first.invalid };
  }

  Object.assign(U, { compile, explore, OPAQUE, ident, member });
})(typeof window !== 'undefined' ? window : globalThis);
