// First-run welcome, the guided setup that builds a plan from a few questions, the pay schedule and
// tax settings, and the About / privacy page.
import { doc, save, newId, APP_NAME } from '../store.js';
import { money, fmtDate, esc, ICON, openSheet, toast, todayISO, $ } from '../ui.js';
import { PAY_SCHEDULES, paySchedule, setPaySchedule, payPeriodsPerYear, nextPayday, parts } from '../domain/dates.js';
import { setTaxProfile, taxProfile } from '../domain/tax.js';
import { payFor } from '../domain/allocation.js';
import { parseCents } from '../domain/money.js';

const rerender = () => window.dispatchEvent(new Event('ledger:render'));
const dollars = c => (c ? (c / 100).toFixed(c % 100 ? 2 : 0) : '');

export function welcome() {
  return `
    <section class="hero" style="padding-top:8px">
      <div class="hero-value" style="font-size:34px;line-height:1.1">Give every paycheck a plan</div>
      <p class="ink2" style="margin:10px 0 0;font-size:16.5px">${APP_NAME} splits each paycheck between bills, spending money, savings and investing, then shows where that takes you.</p>
    </section>
    <div class="card">
      ${[['🧾', 'A plan for each paycheck', 'See what to move where on payday, and tick it off.'],
        ['🛒', 'A spending budget that follows the plan', 'Log purchases in seconds, including ones work or family pays back.'],
        ['📈', 'Investments and goals', 'Live prices, what you put in versus what it earned, and when you’ll hit each target.'],
        ['💳', 'The right card every time', 'Which card earns most on each purchase, and whether annual fees pay off.']]
        .map(([e, t, s]) => `<div class="row-flex" style="align-items:flex-start;padding:8px 0"><span class="avatar">${e}</span><div class="row-main"><div class="row-title" style="white-space:normal">${t}</div><div class="row-sub" style="white-space:normal">${s}</div></div></div>`).join('')}
    </div>
    <button class="btn primary block" data-action="setup">${ICON.arrow}Set up my plan · 3 minutes</button>
    <a class="btn block mt12" href="?demo" style="text-decoration:none">Look around with sample numbers</a>
    <button class="btn block mt12" data-action="import">Import a backup (from ${APP_NAME} or Ledger)</button>
    <p class="note" style="margin:18px 4px 6px">Private by design: everything you enter stays on this device. There’s no account and nothing is uploaded. <button class="link" style="font-size:13px" data-action="about">How it works</button></p>
    <p class="note" style="margin:0 4px 16px">${APP_NAME} is a planning tool, not financial, tax or investment advice.</p>`;
}

// ---------------------------------------------------------------- pay schedule + tax fields (shared)
function payFields(s, tax) {
  return `
    <label class="field"><span>How often are you paid?</span><select name="sched">${Object.entries(PAY_SCHEDULES).map(([k, v]) => `<option value="${k}" ${s.type === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
    <label class="field" data-for="biweekly weekly" hidden><span>Any payday (your last one is fine)</span><input name="anchor" type="date" value="${esc(s.anchor || '')}"></label>
    <label class="field" data-for="monthly" hidden><span>Day of the month</span><select name="day">${[...Array(28)].map((_, i) => `<option value="${i + 1}" ${String(s.day) === String(i + 1) ? 'selected' : ''}>${i + 1}</option>`).join('')}<option value="last" ${s.day === 'last' ? 'selected' : ''}>Last day</option></select></label>
    <label class="field"><span>Where you pay income tax</span><select name="region">
      <option value="flat" ${tax.region !== 'NY-NYC' ? 'selected' : ''}>A US state (I’ll enter the rate)</option>
      <option value="NY-NYC" ${tax.region === 'NY-NYC' ? 'selected' : ''}>New York City (state + city tables)</option></select></label>
    <label class="field" data-tax="flat"><span>State income tax rate (%)</span><input name="stateRate" inputmode="decimal" value="${tax.region === 'NY-NYC' ? '5' : +((tax.stateRate ?? 0.05) * 100).toFixed(2)}"><div class="hint">Roughly what your state takes: 0 in Texas or Florida, about 4–6 in most states, up to 9+ in California. Only used to estimate take-home until you enter a pay stub.</div></label>`;
}
function wirePayFields(root, f) {
  const sync = () => {
    for (const el of root.querySelectorAll('[data-for]')) el.hidden = !el.dataset.for.split(' ').includes(f.sched.value);
    for (const el of root.querySelectorAll('[data-tax]')) el.hidden = f.region.value !== el.dataset.tax;
  };
  f.sched.addEventListener('change', sync);
  f.region.addEventListener('change', sync);
  sync();
}
/** Read the fields: { schedule, tax } or an error message. */
function readPayFields(f) {
  const type = f.sched.value;
  const schedule = { type };
  if (type === 'biweekly' || type === 'weekly') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.anchor.value)) return 'Pick any one of your paydays so the dates line up.';
    schedule.anchor = f.anchor.value;
  }
  if (type === 'monthly') schedule.day = f.day.value === 'last' ? 'last' : Number(f.day.value);
  if (f.region.value === 'NY-NYC') return { schedule, tax: { region: 'NY-NYC' } };
  const rate = Number(f.stateRate.value);
  if (!(rate >= 0 && rate <= 15)) return 'State tax rate should be between 0 and 15%.';
  return { schedule, tax: { region: 'flat', stateRate: rate / 100 } };
}

export function openPaySettings() {
  openSheet({
    title: 'Pay schedule & taxes', submitLabel: 'Save',
    body: `${payFields(paySchedule(), taxProfile())}
      <p class="note">Changing how often you’re paid changes the paydays in your plan. Amounts in your plan are per paycheck, so check them afterwards. Transfers you already marked as sent stay as they are.</p>
      <p class="err" id="ps-err"></p>`,
    onMount: (root, sheet) => wirePayFields(root, sheet.form.elements),
    onSubmit: form => {
      const r = readPayFields(form.elements);
      if (typeof r === 'string') { $('#ps-err', form).textContent = r; return false; }
      Object.assign(doc.config.profile, r);
      save(); toast('Saved'); rerender();
    },
  });
}

// ---------------------------------------------------------------- guided setup
/** A monthly amount as what each paycheck sends: { p1, p2 } (first paycheck of the month, others). */
export function perPaycheck(monthlyCents, type) {
  if (!(monthlyCents > 0)) return { p1: 0, p2: 0 };
  if (type === 'monthly') return { p1: monthlyCents, p2: 0 };
  if (type === 'weekly' || type === 'biweekly') { const each = Math.round(monthlyCents * 12 / PAY_SCHEDULES[type].perYear); return { p1: each, p2: each }; }
  const p1 = Math.round(monthlyCents / 2);
  return { p1, p2: monthlyCents - p1 };
}

export function openSetup() {
  const money$ = (name, label, hint = '', placeholder = '0') => `<label class="field"><span>${label}</span><input name="${name}" inputmode="decimal" autocomplete="off" placeholder="${placeholder}">${hint ? `<div class="hint">${hint}</div>` : ''}</label>`;
  openSheet({
    title: 'Set up your plan', submitLabel: 'Create',
    body: `
      <div class="group-h" style="margin-top:4px">1 · Your pay</div>
      ${payFields({ type: 'semi-15-last' }, { region: 'flat', stateRate: 0.05 })}
      ${money$('gross', 'Yearly salary before tax ($)', '', 'e.g. 65000')}
      ${money$('takeHome', 'Take-home per paycheck ($)', 'From a pay stub or your bank deposit. Leave empty and it’s estimated from your salary.', 'recommended')}
      <div class="grid2">
        <label class="field"><span>401(k) from your pay (%)</span><input name="def" inputmode="decimal" placeholder="0"></label>
        <label class="field"><span>Employer match (%)</span><input name="match" inputmode="decimal" placeholder="0"></label>
      </div>
      <div class="group-h">2 · Each month</div>
      ${money$('bills', 'Rent and fixed bills ($ a month)', 'Rent, utilities, phone, insurance, subscriptions.')}
      ${money$('spending', 'Spending money ($ a month)', 'Food, going out, shopping — your day-to-day budget. This is what the Spending tab tracks.')}
      <div class="group-h">3 · Saving and investing</div>
      ${money$('efTarget', 'Emergency fund goal ($)', 'A common goal is 3–6 months of bills and spending.', 'e.g. 10000')}
      <div class="grid2">${money$('efNow', 'In it today ($)')}${money$('efMonthly', 'Add each month ($)')}</div>
      ${money$('roth', 'Roth IRA ($ a month)', 'Optional. Stops by itself at the yearly IRS limit.')}
      <div class="card" style="padding:14px 16px"><div class="between"><span class="small muted">Left to invest, per paycheck</span><strong id="su-rest">—</strong></div><div class="small muted mt8" id="su-detail">Whatever isn’t assigned above goes to your brokerage account automatically.</div></div>
      <p class="err" id="su-err"></p>
      <p class="note">You can change every number later in Settings, and add cards, accounts, loans and more.</p>`,
    onMount: (root, sheet) => {
      const f = sheet.form.elements;
      wirePayFields(root, f);
      const draft = () => build(f);
      const preview = () => {
        const d = draft();
        const el = $('#su-rest', root), det = $('#su-detail', root);
        if (typeof d === 'string' || !d.takeHome) { el.textContent = '—'; return; }
        el.textContent = money(d.rest1, { mask: false }) + (d.rest2 !== d.rest1 && d.schedule.type !== 'monthly' ? ` / ${money(d.rest2, { mask: false })}` : '');
        el.style.color = Math.min(d.rest1, d.rest2) < 0 ? 'var(--bad)' : '';
        det.textContent = `${d.estimated ? 'Estimated take-home' : 'Take-home'} ${money(d.takeHome, { mask: false })} per paycheck · ${PAY_SCHEDULES[d.schedule.type].perYear} paychecks a year.`;
      };
      root.addEventListener('input', preview);
      root.addEventListener('change', preview);
    },
    onSubmit: form => {
      const d = build(form.elements);
      const err = msg => { $('#su-err', form).textContent = msg; return false; };
      if (typeof d === 'string') return err(d);
      if (Math.min(d.rest1, d.rest2) < 0) return err(`That plans ${money(-Math.min(d.rest1, d.rest2), { mask: false })} more per paycheck than you take home. Lower an amount above.`);
      const today = todayISO();
      const cfg = doc.config;
      // The plan covers this whole month (so its budget is right), but paydays before today aren’t owed.
      Object.assign(cfg.profile, { schedule: d.schedule, tax: d.tax, startedOn: today });
      cfg.incomes = [{ id: newId('i'), label: 'My job', from: today.slice(0, 8) + '01', annualGrossCents: d.gross, deferralRate: d.def, matchRate: d.match, otherPreTaxDeductionsCents: 0, actualTakeHomeCents: d.stub }];
      cfg.buckets = [
        ...(d.bills ? [{ id: 'bills', label: 'Rent & bills', kind: 'expense', color: 6, purpose: 'Rent, utilities and other fixed costs' }] : []),
        { id: 'spending', label: 'Spending money', kind: 'expense', isSpending: true, color: 7, purpose: 'Day-to-day spending' },
        { id: 'emergency', label: 'Emergency fund', kind: 'capped', assetClass: 'cash', targetCents: d.efTarget || 1000000, color: 3, expectedAnnualReturn: 0.04, purpose: 'For job loss or a big surprise bill' },
        ...(d.roth ? [{ id: 'roth', label: 'Roth IRA', kind: 'limited', assetClass: 'equity', limitKey: 'ira', color: 1, expectedAnnualReturn: 0.07, lockedUntilAge: 59.5, account: 'roth', purpose: 'Retirement investing' }] : []),
        { id: 'brokerage', label: 'Investing', kind: 'investment', assetClass: 'equity', isResidual: true, color: 2, expectedAnnualReturn: 0.07, account: 'taxable', purpose: 'Long-term growth · gets whatever is left' },
        ...(d.def > 0 ? [{ id: 'k401', label: '401(k)', kind: 'pretax', assetClass: 'equity', limitKey: 'k401', color: 8, expectedAnnualReturn: 0.07, lockedUntilAge: 59.5, account: '401k', purpose: 'Pre-tax · paid by payroll' }] : []),
      ];
      const amounts = {};
      for (const [id, v] of [['bills', d.bills], ['spending', d.spending], ['emergency', d.efMonthly], ['roth', d.roth]]) if (v) amounts[id] = perPaycheck(v, d.schedule.type);
      cfg.phases = [{ id: newId('p'), label: 'My plan', startDate: today.slice(0, 8) + '01', endDate: `${parts(today).y + 5}-12-31`, amounts, note: 'Created by the guided setup.' }];
      cfg.sweeps = [{ id: 'emergency-full', watch: 'emergency', to: 'brokerage' }, ...(d.roth ? [{ id: 'roth-maxed', watch: 'roth', to: 'brokerage' }] : [])];
      if (d.efNow) doc.snapshots.push({ id: newId('s'), bucketId: 'emergency', date: today, cents: d.efNow, at: Date.now() });
      save();
      const next = nextPayday(today);
      toast(next ? `You’re set — next paycheck ${fmtDate(next.date)}` : 'You’re set');
      rerender();
    },
  });
}

/** Read the setup form into numbers (cents) with what's left per paycheck; a string is an error. */
function build(f) {
  const pay = readPayFields(f);
  if (typeof pay === 'string') return pay;
  const c = name => { const v = f[name].value.trim(); return v ? parseCents(v) : 0; };
  const vals = Object.fromEntries(['gross', 'takeHome', 'bills', 'spending', 'efTarget', 'efNow', 'efMonthly', 'roth'].map(n => [n, c(n)]));
  for (const [k, v] of Object.entries(vals)) if (!(v >= 0)) return `Check the amount for ${k === 'gross' ? 'your salary' : 'each field'} — numbers only.`;
  if (!(vals.gross > 0)) return 'Enter your yearly salary before tax.';
  const def = (Number(f.def.value) || 0) / 100, match = (Number(f.match.value) || 0) / 100;
  if (!(def >= 0 && def <= 1) || !(match >= 0 && match <= 1)) return '401(k) percentages should be between 0 and 100.';
  // Estimate take-home with these settings (the schedule and tax profile apply app-wide).
  const before = { s: paySchedule(), t: taxProfile() };
  setPaySchedule(pay.schedule); setTaxProfile(pay.tax);
  const est = payFor(todayISO(), [{ from: '2000-01-01', annualGrossCents: vals.gross, deferralRate: def, matchRate: match }], payPeriodsPerYear());
  setPaySchedule(before.s); setTaxProfile(before.t);
  const takeHome = vals.takeHome || est.takeHomeCents;
  const sum = k => ['bills', 'spending', 'efMonthly', 'roth'].reduce((a, n) => a + perPaycheck(vals[n], pay.schedule.type)[k], 0);
  return { ...vals, ...pay, def, match, stub: vals.takeHome || null, estimated: !vals.takeHome, takeHome, rest1: takeHome - sum('p1'), rest2: takeHome - sum('p2') };
}

// ---------------------------------------------------------------- about
export function openAbout() {
  openSheet({
    title: `About ${APP_NAME}`,
    body: `
      <div class="group-h" style="margin-top:4px">Your data</div>
      <div class="card"><p style="margin:0 0 8px">Everything you enter is saved in this browser on this device. There is no account, no server and no tracking.</p>
        <p style="margin:0 0 8px">Two things reach the internet: the app’s own files, and — only if you add a free Finnhub key for live prices — the ticker symbols you hold, sent to Finnhub with your key.</p>
        <p style="margin:0">Because it lives on your device, clearing this site’s data or losing the phone loses it. Use <strong>Settings → Export backup</strong> now and then; the file can be imported on any device.</p></div>
      <div class="group-h">What it isn’t</div>
      <div class="card"><p style="margin:0 0 8px">${APP_NAME} is a planning and tracking tool. It is not financial, tax, legal or investment advice, and it doesn’t recommend any investment.</p>
        <p style="margin:0 0 8px">Tax figures are estimates for a single filer taking the standard deduction. Your pay stub is the authority — enter your real take-home and the plan uses that.</p>
        <p style="margin:0">Card rewards and credits change. Each card shows when its terms were last checked and a link to the issuer; confirm before relying on them. Forecasts assume the returns you set and are not a promise.</p></div>
      <div class="group-h">How the plan works</div>
      <div class="card"><p style="margin:0">Each paycheck is split between <em>buckets</em>: bills, spending money, savings with a target, accounts with a yearly limit, and one investing bucket that gets whatever is left. When a savings target or limit is reached, its share moves on automatically. The forecast runs every future paycheck through the same rules.</p></div>`,
  });
}

export const setupActions = {
  setup: () => openSetup(),
  'pay-settings': () => openPaySettings(),
  about: () => openAbout(),
};
