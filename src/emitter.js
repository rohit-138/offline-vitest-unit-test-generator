/*
 * Step 3: writing the spec.
 * Turns the selected runs into readable Vitest code. Assertions are the observed results.
 */
(function (root) {
  'use strict';
  const rx = root.rxjs;
  const U = root.UTGen;
  const { find, RAW, ident, member } = U;

  const q = (s) => {
    if (s.includes(RAW)) {
      const parts = s.split(RAW); // text, raw, text, raw, text
      if (parts.length === 3 && !parts[0] && !parts[2]) return parts[1];
      return '`' + parts.map((p, i) => (i % 2 ? '${' + p + '}' : p.replace(/[`\\$]/g, '\\$&'))).join('') + '`';
    }
    if (s.length > 24 && new Set(s).size === 1) return `${q(s[0])}.repeat(${s.length})`;
    if (s.includes("'") && !s.includes('"')) return JSON.stringify(s);
    return "'" + JSON.stringify(s).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'").replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + "'";
  };
  const key = (k) => (ident(k) ? k : q(k));
  const wrap = (open, items, close, pad = '') => {
    if (!items.length) return open + close;
    const one = `${open}${pad}${items.join(', ')}${pad}${close}`;
    if (one.length <= 80 && !one.includes('\n')) return one;
    return `${open}\n${items.map((i) => '  ' + i.replace(/\n/g, '\n  ')).join(',\n')},\n${close}`;
  };

  /** Value -> code usable inside toEqual. `weak` means nothing meaningful can be asserted. */
  function serialize(value, run, names) {
    const seen = new Set();
    let raws = false;
    const go = (v, d) => {
      if (v === null) return 'null';
      switch (typeof v) {
        case 'undefined': return 'undefined';
        case 'boolean': return String(v);
        case 'number': return Object.is(v, -0) ? '-0' : String(v);
        case 'bigint': return `${v}n`;
        case 'string': if (v.includes(RAW)) raws = true; return q(v);
        case 'symbol': return 'expect.anything()';
      }
      if (U.OPAQUE.has(v)) return 'expect.anything()';
      if (names && names.has(v)) return names.get(v);
      if (typeof v === 'function') return 'expect.any(Function)';
      if (v instanceof Date || Object.prototype.toString.call(v) === '[object Date]') return isNaN(v) ? 'new Date(NaN)' : `new Date('${v.toISOString()}')`;
      if (v instanceof Error) return 'expect.any(Error)';
      if (v instanceof RegExp) return String(v);
      if (v instanceof rx.Observable || v instanceof Promise) return 'expect.anything()';
      if (seen.has(v) || d > 8) return 'expect.anything()';
      seen.add(v);
      try {
        if (Array.isArray(v)) return wrap('[', Array.from(v, (x) => go(x, d + 1)), ']');
        if (v instanceof Set) return `new Set(${wrap('[', [...v].map((x) => go(x, d + 1)), ']')})`;
        if (v instanceof Map) return `new Map<any, any>(${wrap('[', [...v].map(([a, b]) => `[${go(a, d + 1)}, ${go(b, d + 1)}]`), ']')})`;
        const p = Object.getPrototypeOf(v);
        if (p !== Object.prototype && p !== null) return 'expect.anything()';
        return wrap('{', Object.keys(v).map((k) => `${key(k)}: ${go(v[k], d + 1)}`), '}', ' ');
      } finally { seen.delete(v); }
    };
    const code = go(value, 0);
    return { code, weak: code === 'expect.anything()', raws };
  }
  U.serialize = serialize;
  const isPrim = (v) => v === null || (typeof v !== 'object' && typeof v !== 'function');

  // ---------------------------------------------------------------- inputs -> code
  function inputCode(run, ctx) {
    const at = (p) => run.visited.get(p);
    const objLit = (pairs) => wrap('{', pairs.map(([k, v]) => `${key(k)}: ${v}`), '}', ' ');
    const go = (path) => {
      const v = at(path);
      if (!v) return 'undefined';
      const s = v.shape, c = v.chosen;
      const props = () => [...s.props.keys()].filter((k) => k !== c.without && at(`${path}.${k}`)).map((k) => [k, go(`${path}.${k}`)]);
      switch (c.t) {
        case 'lit': return typeof c.v === 'string' ? q(c.v) : Object.is(c.v, -0) ? '-0' : String(c.v);
        case 'empty': return '{}';
        case 'obj': if (c.inst) { ctx.classes.add(c.inst); return `Object.assign(Object.create(${c.inst}.prototype), ${objLit(props())})`; } return objLit(props());
        case 'error': return errCode(path);
        case 'arr': return wrap('[', Array.from({ length: c.n }, (_, i) => (s.props.has(String(i)) ? go(`${path}.${i}`) : s.elem ? go(`${path}.[${i}]`) : String(i + 1))), ']');
        case 'date': return c.iso === null ? 'new Date(NaN)' : `new Date('${c.iso}')`;
        case 'set': return `new Set(${wrap('[', Array.from({ length: c.n }, (_, i) => (s.elem ? go(`${path}.[${i}]`) : String(i))), ']')})`;
        case 'map': return `new Map<any, any>(${wrap('[', Array.from({ length: c.n }, (_, i) => `[${s.key ? go(`${path}.k${i}`) : q(`key${i}`)}, ${s.elem ? go(`${path}.[${i}]`) : i}]`), ']')})`;
        case 'dict': {
          const pairs = props(); const used = new Set(pairs.map((p) => p[0]));
          for (let i = 0; i < c.n; i++) {
            const kc = s.key && at(`${path}.k${i}`) && at(`${path}.k${i}`).chosen;
            let k = kc && kc.t === 'lit' ? kc.v : `key${i + 1}`;
            if ((typeof k !== 'string' && typeof k !== 'number') || used.has(String(k))) k = `key${i + 1}`;
            k = String(k); used.add(k);
            pairs.push([k, s.elem ? go(`${path}.[${i}]`) : String(i + 1)]);
          }
          return wrap('{', pairs.map(([k, x]) => `${k.includes(RAW) ? `[${q(k)}]` : key(k)}: ${x}`), '}', ' ');
        }
        case 'json': return `JSON.stringify(${s.json ? go(`${path}.json`) : '{}'})`;
        case 'prom': return c.mode === 'err' ? `Promise.reject(${err(path, s)})` : `Promise.resolve(${s.inner ? go(`${path}.inner`) : ''})`;
        case 'obs': {
          let o;
          if (c.mode === 'never') { ctx.rx.add('Observable'); o = 'new Observable<any>()'; }
          else if (c.mode === 'empty') { ctx.rx.add('EMPTY'); o = s.props.size ? 'EMPTY.pipe()' : 'EMPTY'; }
          else if (c.mode === 'err') { ctx.rx.add('throwError'); const e = err(path, s); o = `throwError(() => ${e[0] === '{' ? `(${e})` : e})`; }
          else { ctx.rx.add('of'); o = `of(${s.inner ? go(`${path}.inner`) : 'undefined'})`; }
          const p = props();
          return p.length ? `Object.assign(${o}, ${objLit(p)})` : o;
        }
        case 'fn': {
          const f = 'vi.fn()' + behaviour(path, s, c);
          const p = props();
          return p.length ? `Object.assign(${f}, ${objLit(p)})` : f;
        }
      }
      return 'undefined';
    };
    /** The .mockXxx() suffix that gives a mock its behaviour. */
    const behaviour = (path, s, c) => {
      const cbs = [...s.cbs].map(([i, shapes]) => `args[${i}](${shapes.map((_, j) => go(`${path}.cb${i}.${j}`)).join(', ')});`);
      const retAt = !s.flags.voidFn && s.ret && at(`${path}.ret()`);
      if (cbs.length) {
        const tail = c.fail ? ` throw ${err(path, s)};` : retAt && !(retAt.chosen.t === 'lit' && retAt.chosen.v === undefined) ? ` return ${go(`${path}.ret()`)};` : '';
        return `.mockImplementation((...args: any[]) => { ${cbs.join(' ')}${tail} })`;
      }
      if (c.fail) return `.mockImplementation(() => { throw ${err(path, s)}; })`;
      if (!retAt) return '';
      const rc = retAt.chosen;
      if (rc.t === 'lit' && rc.v === undefined) return '';
      if (rc.t === 'prom') return rc.mode === 'err' ? `.mockRejectedValue(${err(`${path}.ret()`, retAt.shape)})` : `.mockResolvedValue(${retAt.shape.inner ? go(`${path}.ret().inner`) : 'undefined'})`;
      return `.mockReturnValue(${go(`${path}.ret()`)})`;
    };
    const err = (path, s) => (s.err ? go(`${path}.err`) : `new Error('Test error')`);
    const errCode = (path) => {
      const v = at(path);
      let msg = "'Test error'"; const rest = [];
      for (const k of v.shape.props.keys()) { if (!at(`${path}.${k}`)) continue; const code = go(`${path}.${k}`); if (k === 'message' && /^['"`]/.test(code)) msg = code; else rest.push([k, code]); }
      const e = `new Error(${msg})`;
      return rest.length ? `Object.assign(${e}, ${objLit(rest)})` : e;
    };
    return { go, behaviour };
  }

  // ---------------------------------------------------------------- names
  function title(run, target, used) {
    const news = run.news.filter((g) => !g.soft).concat(run.news.filter((g) => g.soft));
    let conds = news.slice(0, 2).map((g) => g.label);
    if (!conds.length) conds = [];
    let what;
    const val = run.value;
    if (run.kind === 'throw') what = 'throws';
    else if (run.kind === 'reject') what = 'rejects';
    else if (run.kind === 'observable') what = run.obsFailed ? 'emits an error' : run.emitted.length ? 'emits a value' : 'emits nothing';
    else if (isPrim(val) && val !== undefined && !String(val).includes(RAW)) { const t = String(val); what = `returns ${typeof val === 'string' ? `"${t.length > 30 ? t.slice(0, 29) + '…' : t}"` : t}`; }
    else if (val === undefined) what = 'runs';
    else what = 'returns the result';
    let name = what + (conds.length ? ` when ${conds.join(' and ')}` : target.goals.length ? ' with default inputs' : '');
    name = name.replace(/[\u0001\n]/g, '');
    let n = name, i = 2;
    while (used.has(n)) n = `${name} (${i++})`;
    used.add(n);
    return n;
  }

  // ---------------------------------------------------------------- one test
  function testCode(run, target, ctx, used) {
    const L = [];
    const gen = inputCode(run, ctx);
    const reserved = new Set(['result', 'emitted', 'error', 'promise', 'assertion', ctx.instance(target), 'vi', 'expect', 'it', 'describe', 'of', 'throwError', ...ctx.allNames]);
    const self = target.isStatic ? target.className : ctx.instance(target);
    const names = new Map();
    const argNames = [];
    const flushNeeded = run.promises && (run.kind === 'return' || run.kind === 'throw' || run.kind === 'observable');
    const isAsync = run.kind === 'promise' || run.kind === 'reject' || flushNeeded || target.usesTimers;

    // --- arrange
    if (target.random) L.push(`vi.spyOn(Math, 'random').mockReturnValue(${gen.go('random')});`);
    for (const e of target.externals) {
      if (!e.shape) continue;
      const path = `ext:${e.name}`;
      const v = run.visited.get(path);
      if (!v) continue;
      if (e.role === 'global') { L.push(`vi.stubGlobal('${e.name}', ${gen.go(path)});`); continue; }
      const s = v.shape, c = v.chosen;
      if (c.t === 'fn') { const b = gen.behaviour(path, s, c); L.push(b ? `(${e.name} as any)${b};` : `(${e.name} as any).mockReset();`); }
      else L.push(`Object.assign(${e.name} as any, ${gen.go(path)});`);
    }

    // --- expectations are computed first, because they decide which members must exist
    const ex = [];
    const sub = (expr) => expr && expr.replace('$self', self).replace(/\$arg(\d+)/, (_, i) => argNames[i]);
    target.params.forEach((p, i) => {
      let n = p.name; while (reserved.has(n)) n += 'Arg'; reserved.add(n); argNames[i] = n;
      if (!isPrim(run.args[i])) names.set(run.args[i], n);
    });
    const observed = new Set();
    for (const [k, v] of run.stateAfter || []) {
      const wrote = run.writes.has(k);
      const code = serialize(v, run, names);
      const was = run.beforeCode && run.beforeCode.get(k);
      if (code.weak || run.unstable) continue;
      if (!wrote && was && was.code === serialize(v, run).code) continue;
      if (typeof v === 'function' || code.code.length > 1500) continue;
      ex.push(assertEq(member(self, k), v, code.code)); observed.add(k);
    }
    run.args.forEach((a, i) => {
      if (isPrim(a) || typeof a === 'function') return;
      const now = serialize(a, run); if (now.weak || now.code === run.argCode[i].code || run.unstable) return;
      ex.push(assertEq(argNames[i], a, now.code));
    });
    for (const m of run.mocks) {
      if (!m.expr || !m.calls.length || /onDestroy$/.test(m.expr)) continue;
      const target0 = sub(m.expr);
      const lines = new Set();
      for (const args of m.calls.slice(0, 3)) {
        const parts = args.map((a) => serialize(a, run, names));
        lines.add(run.unstable ? `expect(${target0}).toHaveBeenCalled();` : `expect(${target0}).toHaveBeenCalledWith(${parts.map((p) => p.code).join(', ')});`);
      }
      // a pure getter such as a signal read is noise
      if (m.calls.every((c) => !c.length) && m.shape.ret && run.mocks.length > 1 && !/\(\)|\./.test(target0.slice(self.length + 1))) continue;
      ex.push(...lines);
    }
    const needed = new Set([...run.reads]);
    const noResult = run.kind === 'return' && run.value === undefined || run.kind === 'promise' && run.value === undefined;
    if (!ex.length && noResult) {
      for (const m of run.mocks) {
        if (!m.expr || m.calls.length || !m.expr.startsWith('$self') || /onDestroy$/.test(m.expr)) continue;
        needed.add(/^\$self(?:\.([\w$]+)|\["([^"]+)"\])/.exec(m.expr).slice(1).find(Boolean));
        ex.push(`expect(${sub(m.expr)}).not.toHaveBeenCalled();`);
        if (ex.length >= 3) break;
      }
    }

    if (target.className && !target.isStatic) {
      const pairs = [...find(target.self).props.keys()].filter((k) => needed.has(k) && run.visited.has(`this.${k}`)).map((k) => `${key(k)}: ${gen.go(`this.${k}`)}`);
      L.push(`const ${self} = ${ctx.factory(target.className)}(${pairs.length ? wrap('{', pairs, '}', ' ') : ''});`);
    } else if (target.isStatic) for (const k of find(target.self).props.keys()) if (needed.has(k) && run.visited.has(`this.${k}`)) L.push(`vi.spyOn(${self} as any, ${q(k)})${gen.behaviour(`this.${k}`, run.visited.get(`this.${k}`).shape, run.visited.get(`this.${k}`).chosen) || '.mockReturnValue(undefined)'};`);

    const argCode = target.params.map((p, i) => {
      const code = gen.go(`arg:${p.name}`);
      if (isPrim(run.args[i])) return code;
      const usedLater = ex.some((l) => new RegExp(`(^|[^\\w$.'])${argNames[i].replace(/\$/g, '\\$')}([^\\w$':]|$)`).test(l)) || run.value === run.args[i];
      if (!usedLater && code.length < 50 && !p.rest) return code;
      L.push(`const ${argNames[i]}: any = ${code};`);
      return p.rest ? `...${argNames[i]}` : argNames[i];
    });
    while (argCode.length && argCode[argCode.length - 1] === 'undefined' && target.params[argCode.length - 1].optional) argCode.pop();
    if (L.length) L.push('');

    // --- act
    const callee = target.className ? (target.isStatic ? `(${self} as any)` : self) + (ident(target.name) ? '.' + target.name : `[${q(target.name)}]`) : `(${target.name} as any)`;
    const call = target.kind === 'getter' ? callee : `${callee}(${argCode.join(', ')})`;
    const advance = `await vi.advanceTimersByTimeAsync(${U.ADVANCE});`;
    const native = run.nativeError;
    if (run.crash) L.push('// NOTE: the function crashes with these inputs. This may be a missing null check.');
    const errArg = run.error instanceof Error && !native && run.error.message && !run.error.message.includes('opaque') ? q(run.error.message) : '';
    const valueCode = serialize(run.value, run, names);
    if (target.kind === 'setter') {
      if (run.kind === 'throw') L.push(`expect(() => { ${callee} = ${argCode[0]}; }).toThrow(${errArg});`);
      else L.push(`${callee} = ${argCode[0]};`);
    } else if (run.kind === 'throw') L.push(`expect(() => ${call}).toThrow(${errArg});`);
    else if (run.kind === 'reject') {
      const isErr = run.error instanceof Error;
      const m = isErr ? `rejects.toThrow(${errArg})` : `rejects.toEqual(${serialize(run.error, run, names).code})`;
      if (target.usesTimers) L.push(`const assertion = expect(${call}).${m};`, advance, 'await assertion;');
      else L.push(`await expect(${call}).${m};`);
    } else if (run.kind === 'promise') {
      if (target.usesTimers) L.push(`const promise = ${call};`, advance, `${run.value === undefined && ex.length ? '' : 'const result = '}await promise;`);
      else L.push(`${run.value === undefined && ex.length ? '' : 'const result = '}await ${call};`);
      if (!(run.value === undefined && ex.length)) ex.unshift(resultAssert(run, valueCode));
    } else if (run.kind === 'observable') {
      L.push('const emitted: any[] = [];');
      if (run.obsFailed) L.push('let error: any;', `${call}.subscribe({ next: (value: any) => emitted.push(value), error: (e: any) => (error = e) });`);
      else L.push(`${call}.subscribe((value: any) => emitted.push(value));`);
      const e = serialize(run.emitted, run, names);
      const f = [run.unstable || run.emitted.length >= 20 ? `expect(emitted.length).toBeGreaterThan(0);` : `expect(emitted).toEqual(${e.code});`];
      if (run.obsFailed) f.push(run.obsError instanceof Error ? (run.crash ? 'expect(error).toBeInstanceOf(Error);' : `expect(error.message).toBe(${q(String(run.obsError.message))});`) : `expect(error).toEqual(${serialize(run.obsError, run, names).code});`);
      ex.unshift(...f);
    } else if (run.value === undefined && ex.length) L.push(`${call};`);
    else { L.push(`const result = ${call};`); ex.unshift(resultAssert(run, valueCode)); }

    if (run.kind !== 'promise' && run.kind !== 'reject') {
      if (target.usesTimers) L.push(advance);
      else if (flushNeeded) { ctx.flush = true; L.push('await flushPromises();'); }
    }
    // --- assert
    if (ex.length) { if (run.kind !== 'throw' && run.kind !== 'reject') L.push(''); L.push(...ex); }
    if (target.kind === 'setter' && !ex.length && run.kind !== 'throw') L.push(`expect(${self}).toBeDefined();`);

    const name = title(run, target, used);
    run.name = name;
    return `it(${q(name)}, ${isAsync ? 'async ' : ''}() => {\n${indent(L.join('\n'))}\n});`;
  }
  const indent = (s) => s.replace(/^(?=.)/gm, '  ');
  function assertEq(expr, v, code) { return `expect(${expr}).${isPrim(v) ? (v === undefined ? 'toBeUndefined()' : v === null ? 'toBeNull()' : `toBe(${code})`) : `toEqual(${code})`};`; }
  function resultAssert(run, c) {
    if (run.unstable || c.weak) return run.value === undefined ? 'expect(result).toBeUndefined();' : 'expect(result).toBeDefined();';
    return assertEq('result', run.value, c.code);
  }

  // ---------------------------------------------------------------- the file
  const kebab = (n) => n.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').toLowerCase();
  function defaultPath(className, fnName) {
    if (!className) return `./${kebab(fnName || 'functions')}`;
    const m = /^(.*?)(Component|Service|Directive|Pipe|Guard|Resolver|Interceptor|Store)?$/.exec(className);
    return `./${kebab(m[1] || className)}${m[2] ? '.' + m[2].toLowerCase() : ''}`;
  }
  U.defaultPath = defaultPath;

  function emitFile(model, results, importPath) {
    const classes = new Set(), rxNames = new Set();
    const many = model.classNames.length > 1;
    const ctx = {
      classes, rx: rxNames, flush: false, allNames: [...model.topNames, ...model.externals.map((e) => e.name), 'createInstance', 'flushPromises'],
      instance: (t) => { const m = /(Component|Service|Directive|Pipe|Guard|Resolver|Interceptor|Store)$/.exec(t.className || ''); return m ? m[1].toLowerCase() : 'instance'; },
      factory: (c) => (many ? `create${c}` : 'createInstance'),
    };
    const groups = new Map();
    for (const r of results) {
      if (!r.tests.length) continue;
      const used = new Set();
      const body = r.tests.map((run) => testCode(run, r.target, ctx, used)).join('\n\n');
      const label = r.target.name + (r.target.kind === 'getter' ? ' (getter)' : r.target.kind === 'setter' ? ' (setter)' : '');
      const g = r.target.className || '';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(`describe(${q(label)}, () => {\n${indent(body)}\n});`);
    }
    const targets = results.filter((r) => r.tests.length).map((r) => r.target);
    const some = (f) => targets.some(f);

    const imports = [], mocks = [], head = [];
    const own = new Set(targets.map((t) => t.className || t.name));
    const bodyText = [...groups.values()].flat().join('\n');
    const usesName = (n) => new RegExp(`(^|[^\\w$.'"])${n.replace(/\$/g, '\\$')}(?![\\w$])`, 'm').test(bodyText.replace(/'(?:[^'\\\n]|\\.)*'/g, "''"));
    classes.forEach((c) => { if (model.topNames.includes(c)) own.add(c); });
    const mod = new Map();
    for (const e of model.externals) {
      if (e.role === 'global' || e.role === 'rxjs' || e.role === 'untilDestroyed') continue;
      const isMock = e.role === 'value';
      if (!isMock && !usesName(e.name)) continue;
      if (isMock && !targets.some((t) => t.externals.some((x) => x.name === e.name))) continue;
      const m = e.module || './TODO';
      if (!mod.has(m)) mod.set(m, []);
      mod.get(m).push({ ...e, isMock });
    }
    for (const [m, list] of mod) {
      const named = list.filter((e) => e.imported !== 'default' && e.imported !== '*').map((e) => (e.imported === e.name ? e.name : `${e.imported} as ${e.name}`));
      const def = list.find((e) => e.imported === 'default'), ns = list.find((e) => e.imported === '*');
      if (def || named.length) imports.push(`import ${[def && def.name, named.length && `{ ${named.join(', ')} }`].filter(Boolean).join(', ')} from '${m}';`);
      if (ns) imports.push(`import * as ${ns.name} from '${m}';`);
      const mocked = list.filter((e) => e.isMock);
      if (mocked.length) {
        const stub = (e) => {
          const s = find(targets.map((t) => t.externals.find((x) => x.name === e.name)).find(Boolean).shape);
          if (e.imported === '*') return [...s.props.keys()].map((k) => `${key(k)}: vi.fn()`).join(', ');
          return `${e.imported}: ${s.kinds.has('fn') || s.ret ? 'vi.fn()' : '{}'}`;
        };
        mocks.push(`vi.mock('${m}', async (importOriginal) => ({\n  ...(await importOriginal<any>()),\n${mocked.map((e) => `  ${stub(e)},`).join('\n')}\n}));`);
      }
    }
    if (rxNames.size) imports.unshift(`import { ${[...rxNames].sort().join(', ')} } from 'rxjs';`);
    imports.push(`import { ${[...own].join(', ')} } from '${importPath}';`);

    const before = [], after = [];
    if (some((t) => t.usesTimers)) before.push(`vi.useFakeTimers({ now: new Date('${U.NOW_ISO}') });`);
    else if (some((t) => t.usesDate)) before.push(`vi.useFakeTimers({ now: new Date('${U.NOW_ISO}'), toFake: ['Date'] });`);
    new Set(targets.flatMap((t) => t.console)).forEach((m) => before.push(`vi.spyOn(console, '${m}').mockImplementation(() => {});`));
    if (before.some((b) => b.includes('useFakeTimers'))) after.push('vi.useRealTimers();');
    if (some((t) => t.externals.some((e) => e.role === 'global'))) after.push('vi.unstubAllGlobals();');
    if (before.some((b) => b.includes('spyOn')) || some((t) => t.random || t.isStatic)) after.push('vi.restoreAllMocks();');
    if (mocks.length) after.push('vi.resetAllMocks();');
    const vitest = [after.length && 'afterEach', before.length && 'beforeEach', 'describe', 'expect', 'it', 'vi'].filter(Boolean);
    if (vitest.includes('vi') && !/\bvi\./.test(bodyText + before + after + mocks)) vitest.pop();
    head.push(`import { ${vitest.join(', ')} } from 'vitest';`, ...imports);
    if (mocks.length) head.push('', ...mocks);

    const helpers = [];
    for (const c of new Set(targets.filter((t) => t.className && !t.isStatic).map((t) => t.className))) {
      helpers.push(`/** Creates a ${c} without running its constructor, so no TestBed or template is needed. */
function ${ctx.factory(c)}(members: Record<string, unknown> = {}): any {
  const instance = Object.create(${c}.prototype);
  for (const [name, value] of Object.entries(members)) {
    Object.defineProperty(instance, name, { value, writable: true, enumerable: true, configurable: true });
  }
  return instance;
}`);
    }
    if (ctx.flush) helpers.push(some((t) => t.usesTimers) ? 'const flushPromises = () => vi.advanceTimersByTimeAsync(0);' : 'const flushPromises = () => new Promise((resolve) => setTimeout(resolve));');

    const hooks = [];
    if (before.length) hooks.push(`beforeEach(() => {\n${indent(before.join('\n'))}\n});`);
    if (after.length) hooks.push(`afterEach(() => {\n${indent(after.join('\n'))}\n});`);
    const suites = [...groups].map(([g, list]) => (g ? `describe('${g}', () => {\n${indent(list.join('\n\n'))}\n});` : list.join('\n\n')));
    return [head.join('\n'), ...helpers, ...hooks, ...suites].join('\n\n') + '\n';
  }

  // ---------------------------------------------------------------- public API
  /** generate(source, {className, importPath, timeMs}) -> {code, report, warnings} */
  U.generate = async function (source, options = {}) {
    if (!source.trim()) throw new Error('Paste a function first.');
    const model = U.analyze(source, options);
    const compiled = U.compile(model);
    const results = [];
    for (const target of model.targets) {
      if (options.onProgress) await options.onProgress(target.name);
      results.push({ target, ...(await U.explore(model, compiled, target, options)) });
    }
    const first = model.targets[0];
    const importPath = options.importPath || defaultPath(first.className, first.name);
    const code = emitFile(model, results, importPath);
    const warnings = model.warnings.slice();
    if (/vi\.mock\(/.test(code)) warnings.push('The spec uses vi.mock for imported code. This works when you run Vitest directly, but "ng test" with Angular\'s own Vitest builder does not support vi.mock for relative imports.');
    const report = results.map((r) => ({
      name: r.target.name, className: r.target.className || '', kind: r.target.kind, tests: r.tests.length, runs: r.runs, error: r.error || null,
      crashes: r.tests.filter((t) => t.crash).length,
      branches: r.target.goals.filter((g) => !g.soft).map((g) => ({ label: g.label, line: g.line, covered: r.covered.has(g.id) })),
    }));
    return { code, report, warnings, importPath };
  };
})(typeof window !== 'undefined' ? window : globalThis);
