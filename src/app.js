(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const SAMPLES = {
    'Plain function': `export function shippingCost(weight: number, country: string, express = false): number {
  if (weight <= 0) {
    throw new Error('Weight must be positive');
  }
  let cost = weight > 20 ? 50 : 10;
  if (country !== 'IN') {
    cost += 25;
  }
  return express ? cost * 2 : cost;
}`,
    'Component method': `onSubmit(): void {
  if (this.form.invalid) {
    this.form.markAllAsTouched();
    return;
  }
  this.loading = true;
  this.authService.login(this.form.value).subscribe({
    next: (res) => {
      this.loading = false;
      if (res.token) {
        this.router.navigate(['/home']);
      } else {
        this.errorMessage = res.message || 'Login failed';
      }
    },
    error: (err) => {
      this.loading = false;
      this.errorMessage = err.status === 401 ? 'Wrong password' : 'Server error';
    },
  });
}`,
    'Async service method': `async removeUser(id: number): Promise<boolean> {
  const user = this.users.find((u) => u.id === id);
  if (!user) return false;
  try {
    await this.userService.remove(id);
    this.toast.success(\`Removed \${user.name}\`);
    return true;
  } catch (e) {
    this.toast.error('Could not remove user');
    return false;
  }
}`,
  };
  const src = $('source'), out = $('output'), cls = $('className'), path = $('importPath'), status = $('status');
  let result = null;

  for (const name of Object.keys(SAMPLES)) $('samples').add(new Option(name, name));
  $('samples').addEventListener('change', (e) => { if (!e.target.value) return; src.value = SAMPLES[e.target.value]; e.target.value = ''; generate(); });

  function setStatus(text, kind) { status.textContent = text; status.dataset.kind = kind || ''; }
  const el = (tag, cl, text) => { const n = document.createElement(tag); if (cl) n.className = cl; if (text !== undefined) n.textContent = text; return n; };

  async function generate() {
    const btn = $('generate');
    btn.disabled = true;
    setStatus('Generating…');
    $('report').replaceChildren(); $('warnings').replaceChildren(); out.textContent = '';
    $('copy').disabled = $('download').disabled = true;
    await new Promise((r) => setTimeout(r, 20));
    try {
      result = await UTGen.generate(src.value, { className: cls.value.trim() || 'MyComponent', importPath: path.value.trim(), onProgress: async (n) => { setStatus(`Generating tests for ${n}…`); await new Promise((r) => setTimeout(r, 0)); } });
      out.textContent = result.code;
      $('copy').disabled = $('download').disabled = false;
      show(result);
    } catch (e) {
      result = null;
      setStatus(e.message, 'bad');
    }
    btn.disabled = false;
  }

  function show({ report, warnings }) {
    const all = report.flatMap((r) => r.branches);
    const hit = all.filter((b) => b.covered).length;
    const tests = report.reduce((n, r) => n + r.tests, 0);
    const ok = hit === all.length && report.every((r) => r.tests);
    setStatus(`${tests} ${tests === 1 ? 'test' : 'tests'}. ${all.length ? `${hit} of ${all.length} branches covered.` : 'No branches to cover.'}`, ok ? 'good' : 'warn');
    for (const w of warnings) $('warnings').append(el('li', '', w));
    for (const r of report) {
      const missed = r.branches.filter((b) => !b.covered);
      const d = el('details'); d.open = missed.length > 0 || !!r.error;
      const s = el('summary');
      s.append(el('code', '', r.name), el('span', missed.length || !r.tests ? 'warn' : 'good', r.branches.length ? `${r.branches.length - missed.length}/${r.branches.length} branches` : 'no branches'), el('span', 'dim', `${r.tests} ${r.tests === 1 ? 'test' : 'tests'}`));
      d.append(s);
      if (r.error || !r.tests) d.append(el('p', 'warn', r.error || 'No working inputs were found for this function.'));
      if (r.crashes) d.append(el('p', 'warn', `${r.crashes} of the tests record a crash (for example reading a property of undefined). Look for NOTE in the spec.`));
      const ul = el('ul');
      for (const b of [...missed, ...r.branches.filter((x) => x.covered)]) { const li = el('li', b.covered ? 'good' : 'warn'); li.append(el('b', '', b.covered ? 'Covered' : 'Missed'), el('span', 'dim', `line ${b.line}`), el('code', '', b.label)); ul.append(li); }
      d.append(ul); $('report').append(d);
    }
  }

  $('generate').addEventListener('click', generate);
  src.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); generate(); }
  });
  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(out.textContent); } catch { const r = document.createRange(); r.selectNodeContents(out); getSelection().removeAllRanges(); getSelection().addRange(r); document.execCommand('copy'); }
    $('copy').textContent = 'Copied'; setTimeout(() => ($('copy').textContent = 'Copy'), 1200);
  });
  $('download').addEventListener('click', () => {
    const a = el('a'); a.href = URL.createObjectURL(new Blob([out.textContent], { type: 'text/plain' }));
    a.download = result.importPath.split('/').pop() + '.spec.ts'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
})();
