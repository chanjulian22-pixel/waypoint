import { doc, ui, saveUi, save, newId } from '../store.js';
import { stackBar, meter } from '../charts.js';
import { money, pct, fmtDate, fmtMonth, relDays, esc, ICON, openSheet, toast, $ } from '../ui.js';
import { daysBetween, yearOf, addDays, addMonths, monthKey } from '../domain/dates.js';
import { taxYear } from '../domain/taxdata.js';
import { taxProfile } from '../domain/tax.js';
import { parseCents } from '../domain/money.js';
import { openLines } from '../domain/paychecks.js';
import { isAllocatable } from '../domain/allocation.js';
import { movable, planMove, addMove, removeMove } from '../domain/moves.js';
import { monthlyBudget } from '../domain/spending.js';
import { bucketColor, notice, statusPill } from './common.js';
import { liveAccountFor, openBuySheet, removeContribution, addSent } from './invest.js';
import { model } from '../model.js';

// The paycheck you picked. Kept for this visit only, so each launch opens on the next paycheck.
let picked = null;
export const showPaycheck = date => { picked = date; };

const isDone = l => l.state === 'full' || l.state === 'catchup';

/** Recent paychecks, then upcoming ones — plus an older one if that's what you're looking at. */
function paycheckList(m) {
  const list = [...m.pastPaydays.filter(p => p.date >= addDays(m.today, -62)), ...m.upcoming];
  if (picked && !list.some(p => p.date === picked)) {
    const old = m.pastPaydays.find(p => p.date === picked);
    if (old) list.unshift(old);
  }
  return list;
}

export function planView(m) {
  if (!m.hasIncome) {
    return { title: 'Plan', html: notice({ icon: ICON.info, text: 'Set up your pay to see where each paycheck goes.', actions: '<button class="btn small primary" data-action="setup">Set up my plan</button><button class="btn small" data-action="import">Import</button>' }) };
  }
  const list = paycheckList(m);
  const sel = list.find(p => p.date === picked) || list.find(p => p.date >= m.today) || list[list.length - 1];
  const plan = m.planFor(sel);
  const pay = plan.pay;
  const days = daysBetween(m.today, sel.date);
  const past = sel.date < m.today;
  let html = `<div class="chips" id="pay-chips">
    ${m.pastPaydays.length ? `<button class="chip" data-action="paycheck-history" aria-label="All past paychecks">${ICON.clock.replace('<svg', '<svg width="15" height="15" style="display:inline-block;vertical-align:-2px"')} Past</button>` : ''}
    ${list.map(p => {
      const open = m.unsent.some(u => u.date === p.date);
      const mark = p.date >= m.today || p.date < m.startedOn ? '' : open ? ' •' : ' ✓';
      return `<button class="chip${p.date === sel.date ? ' on' : ''}" data-action="pick-paycheck" data-date="${p.date}">${esc(fmtDate(p.date))}${mark}</button>`;
    }).join('')}</div>`;
  const after = () => {
    // keep the selected paycheck in view (past ones sit to its left)
    const on = $('#pay-chips .chip.on'), box = on?.parentElement;
    if (box) box.scrollLeft += on.getBoundingClientRect().left - box.getBoundingClientRect().left - 70;
  };

  if (!pay) return { title: 'Plan', html: html + notice({ text: 'No salary covers this date.' }), after };

  const lines = (plan.lines || []).filter(l => l.cents > 0 || (l.plannedCents || 0) > 0 || l.sentCents > 0 || l.movedCents);
  const moves = plan.moved?.parts || [];
  const bucket = id => m.bucketById[id];
  const toSend = lines.filter(l => l.cents > 0 || l.sentCents > 0);
  const sentCount = toSend.filter(isDone).length;
  const open = openLines(lines);
  const assigned = (plan.lines || []).reduce((a, l) => a + (l.residual ? l.cents : Math.max(l.cents, l.sentCents || 0)), 0);
  const heldCents = plan.moved?.heldCents || 0; // stays in checking for another month (negative: comes back from it)
  const sentTotal = lines.reduce((a, l) => a + (l.sentCents || 0), 0);

  html += `<div class="card">
    <div class="eyebrow">${esc(fmtDate(sel.date, { weekday: true, year: past ? true : 'auto' }))} · ${esc(relDays(days))} · paycheck ${sel.index} of the month</div>
    <div class="between" style="align-items:flex-end;margin:4px 0 12px">
      <div class="big" style="font-size:36px">${money(pay.takeHomeCents)}</div>
      ${pay.source === 'stub' ? statusPill('good', 'Pay stub') : `<button data-action="incomes">${statusPill('warn', 'Estimate')}</button>`}
    </div>
    ${plan.lines ? stackBar(lines.filter(l => l.cents > 0).map(l => ({ cents: l.cents, color: bucketColor(bucket(l.bucketId)), label: bucket(l.bucketId)?.label })), { tall: true }) : ''}
    <div class="small ink2 mt8">${plan.phase ? `${esc(plan.phase.label)}${plan.extended ? ' (continuing past its end date)' : ''}` : 'No plan phase covers this date — everything goes to the residual bucket.'}</div>
    ${past && plan.lines && sel.date < m.startedOn && !sentTotal ? '<div class="small muted">From before you set up your plan, so there’s nothing to catch up on.</div>'
      : past && plan.lines ? `<div class="small muted">You sent ${money(sentTotal)} of this paycheck${open.length ? ` · ${money(open.reduce((a, l) => a + l.leftCents, 0))} still to go` : ''}.</div>` : ''}
  </div>`;

  if (plan.error) html += notice({ icon: ICON.alert, text: esc(plan.error), actions: '<button class="btn small" data-action="edit-phases">Fix plan</button>' });

  if (plan.lines) {
    html += `<div class="card">
      <div class="card-h"><h2>Transfers</h2><span class="small muted">${sentCount}/${toSend.length} sent</span></div>
      <div class="legend" style="margin-top:0">${lines.map(l => {
        const b = bucket(l.bucketId);
        const sent = l.sentCents || 0;
        const notes = (plan.notices || []).filter(n => n.bucketId === l.bucketId);
        const inbound = (plan.notices || []).filter(n => n.to === l.bucketId);
        const sub = l.residual ? 'Gets whatever is left' : b.purpose || '';
        const diff = l.state === 'partial' ? `sent ${money(sent)} · ${money(l.leftCents)} left`
          : sent > 0 && sent !== l.cents ? `sent ${money(sent)}`
          : !l.catchUpCents && l.plannedCents != null && l.plannedCents !== l.cents ? `planned ${money(l.plannedCents)}` : '';
        return `<div class="legend-row">
          <span class="sw" style="background:${bucketColor(b)}"></span>
          <button class="lbl" style="text-align:left" data-action="edit-sent" data-date="${sel.date}" data-bucket="${esc(b.id)}" data-cents="${l.cents}">
            ${esc(b.label)}<small>${esc(sub)}</small>
            ${notes.map(n => `<small style="color:var(--ink-2)">↳ ${n.reason === 'limit' ? 'Maxed for the year' : `At its ${money(n.capCents, { whole: true })} target`} — ${money(n.cents)} to ${esc(bucket(n.to)?.label)}</small>`).join('')}
            ${inbound.map(n => `<small style="color:var(--ink-2)">↳ includes ${money(n.cents)} from ${esc(bucket(n.bucketId)?.label)}</small>`).join('')}
            ${moves.filter(x => x.bucketId === l.bucketId).map(x => `<small style="color:var(--ink-2)">↳ ${x.cents > 0 ? `${money(x.cents)} moved to ${esc(fmtMonth(x.to, { year: false }))}` : `${money(-x.cents)} from ${esc(fmtMonth(x.from, { year: false }))}`}</small>`).join('')}
            ${l.catchUpCents ? `<small style="color:var(--ink-2)">↳ includes ${money(l.catchUpCents)} catch-up — an earlier paycheck this month was raised after it was sent</small>` : ''}
            ${l.state === 'catchup' ? `<small style="color:var(--ink-2)">↳ ${money(l.leftCents)} short of the plan — your next paycheck makes it up</small>` : ''}
            ${l.overSentCents ? `<small style="color:var(--ink-2)">↳ ${money(l.overSentCents)} less than usual — that much extra went to another bucket</small>` : ''}
            ${doc.contributions.some(c => c.paycheck === sel.date && c.bucketId === l.bucketId && c.pendingBuy) ? '<small style="color:var(--ink-2)">↳ buy not logged yet — tap Log buy in Invest</small>' : ''}
          </button>
          <span class="val">${money(l.cents)}${diff ? `<small>${esc(diff)}</small>` : ''}</span>
          ${l.cents > 0 || sent > 0 ? `<button class="tick${isDone(l) ? ' on' : l.state === 'partial' ? ' part' : ''}" data-action="toggle-sent" data-date="${sel.date}" data-bucket="${esc(b.id)}" data-state="${l.state}" data-left="${l.leftCents}" aria-label="${isDone(l) ? `${esc(b.label)} sent — tap to undo` : l.state === 'partial' ? `${esc(b.label)} partly sent` : `Mark ${esc(b.label)} as sent`}">${ICON.check}</button>` : '<span style="width:30px"></span>'}
        </div>`;
      }).join('')}${moves.map(heldRow).join('')}</div>
      <div class="between mt12">
        ${assigned + heldCents === pay.takeHomeCents ? statusPill('good', `All ${money(pay.takeHomeCents)} assigned`) : statusPill('bad', `Off by ${money(Math.abs(pay.takeHomeCents - assigned - heldCents))}`)}
        ${open.length ? `<button class="btn small" data-action="send-all" data-date="${sel.date}" data-index="${sel.index}">Mark ${open.length === toSend.length ? 'all' : 'the rest'} sent</button>` : ''}
      </div>
    </div>`;
  }

  // pre-tax
  if (pay.deferralCents > 0) {
    const k = m.buckets.find(b => b.kind === 'pretax');
    const limit = taxYear(yearOf(sel.date)).limits.k401;
    const ytd = m.ytd[k?.id] || 0;
    html += `<div class="card">
      <div class="card-h"><h2>401(k) · before tax</h2><span class="small muted">not part of take-home</span></div>
      <div class="legend" style="margin-top:0">
        <div class="legend-row"><span class="sw" style="background:${bucketColor(k)}"></span><span class="lbl">Your deferral<small>${pct(pay.income.deferralRate, 0)} of gross</small></span><span class="val">${money(plan.deferralCents ?? pay.deferralCents)}</span></div>
        <div class="legend-row"><span class="sw" style="background:${bucketColor(k)};opacity:.5"></span><span class="lbl">Employer match<small>${pct(pay.income.matchRate, 0)} of gross, per paycheck</small></span><span class="val">${money(plan.matchCents ?? pay.matchCents)}</span></div>
      </div>
      <div class="mt12">${meter(ytd / limit, { color: bucketColor(k), thin: true })}</div>
      <div class="meter-legend"><span>${money(ytd, { whole: true })} deferred in ${yearOf(m.today)}</span><span>limit ${money(limit, { whole: true })}</span></div>
    </div>`;
  }

  html += taxCard(pay);
  if (plan.phase) {
    html += `<div class="card">
      <div class="card-h"><h2>${esc(plan.phase.label)}</h2><button class="link" data-action="edit-phases">Edit plan${ICON.chevR}</button></div>
      <div class="small ink2">${esc(fmtDate(plan.phase.startDate, { year: true }))} – ${esc(fmtDate(plan.phase.endDate, { year: true }))}</div>
      ${plan.phase.note ? `<p class="note mt8" style="margin-bottom:0">${esc(plan.phase.note)}</p>` : ''}
      <button class="btn block mt12" data-action="move-money" data-month="${monthKey(sel.date)}">Move money between months</button>
    </div>`;
  } else {
    html += `<button class="btn block" data-action="edit-phases">Edit plan</button>`;
  }
  return { title: 'Plan', html, after };
}

/** The part of a paycheck that stays in checking for another month, or comes back out of it. */
function heldRow(x) {
  const month = k => esc(fmtMonth(k, { year: false }));
  const early = x.to < x.from; // used before the month it comes from
  const [label, sub] = x.cents > 0
    ? (early ? ['Back into checking', `pays back what ${month(x.to)} used`] : ['Stays in checking', `set aside for ${month(x.to)}`])
    : (early ? ['Out of checking', `until ${month(x.from)} pays it back`] : ['Out of checking', `set aside in ${month(x.from)}`]);
  return `<div class="legend-row"><span class="sw" style="background:var(--muted)"></span><span class="lbl">${label}<small>${sub}</small></span><span class="val">${money(x.cents, { sign: x.cents < 0 })}</span><span style="width:30px"></span></div>`;
}

const thisYear = (k, m) => fmtMonth(k, { year: k.slice(0, 4) !== m.today.slice(0, 4) });

/**
 * Move part of a bucket's money from one month to another. It stays in checking in between, so the
 * bucket that gets the rest is the same in both months.
 */
export function openMoveSheet(m, { bucketId, cents, from, to, onSaved } = {}) {
  const now = monthKey(m.today);
  const shift = (k, n) => addMonths(k + '-01', n).slice(0, 7);
  const list = m.buckets.filter(b => isAllocatable(b) && !b.isResidual).sort((a, b) => (b.isSpending ? 1 : 0) - (a.isSpending ? 1 : 0));
  const rest = m.buckets.find(b => b.isResidual);
  if (!list.length) return;
  const start = from && from >= now ? from : now;
  const fromMonths = Array.from({ length: 13 }, (_, k) => shift(now, k));
  if (!fromMonths.includes(start)) fromMonths.push(start);
  const active = (doc.config.moves || []).filter(x => x.from >= now || x.to >= now);
  const opts = (months, on) => months.map(k => `<option value="${k}"${k === on ? ' selected' : ''}>${esc(thisYear(k, m))}</option>`).join('');
  const label = id => m.bucketById[id]?.label || 'A deleted bucket';
  openSheet({
    title: 'Move money', submitLabel: 'Move',
    body: `
      <p class="note" style="margin:4px 4px 14px">Take some of one month’s money and use it in another. It waits in checking, so ${esc(rest?.label || 'investing')} doesn’t change.</p>
      <label class="field"><span>What</span><select name="bucket">${list.map(b => `<option value="${esc(b.id)}"${b.id === bucketId ? ' selected' : ''}>${esc(b.label)}</option>`).join('')}</select></label>
      <label class="field"><span>Amount ($)</span><input name="amount" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${cents ? (cents / 100).toFixed(2) : ''}"></label>
      <div class="grid2">
        <label class="field"><span>Take it from</span><select name="from">${opts(fromMonths, start)}</select></label>
        <label class="field"><span>Use it in</span><select name="to"></select></label>
      </div>
      <div class="card" style="padding:14px 16px" id="mv-card"></div>
      <p class="err" id="mv-err"></p>
      ${active.length ? `<div class="group-h">Already moved</div><div class="card flush"><div class="rows plain" style="margin:0">${active.map(x => `<div class="row"><span class="row-main"><span class="row-title" style="display:block">${money(x.cents, { mask: false })} · ${esc(label(x.bucketId))}</span><span class="row-sub" style="display:block">${esc(thisYear(x.from, m))} → ${esc(thisYear(x.to, m))}</span></span><button type="button" class="btn small" data-undo="${esc(x.id)}">Undo</button></div>`).join('')}</div></div>` : ''}`,
    onMount: (root, sheet) => {
      const f = sheet.form.elements;
      const sync = () => {
        // Spending money can cover a month that's over (you already used it); other buckets can't be sent to anymore.
        const back = m.bucketById[f.bucket.value]?.isSpending ? 3 : 0;
        const months = Array.from({ length: 13 + back }, (_, k) => shift(now, k - back)).filter(k => k !== f.from.value);
        const want = f.to.value || to || shift(f.from.value, 1);
        f.to.innerHTML = opts(months, months.includes(want) ? want : months.find(k => k > f.from.value) || months[months.length - 1]);
        $('#mv-card', root).innerHTML = movePreview(m, readMove(m, f), rest);
      };
      root.addEventListener('input', sync);
      root.addEventListener('change', sync);
      root.addEventListener('click', e => {
        const id = e.target.closest('[data-undo]')?.dataset.undo;
        if (!id) return;
        doc.config = removeMove(doc.config, id);
        save(); sheet.close(); toast('Moved back');
        window.dispatchEvent(new Event('ledger:render'));
      });
      sync();
    },
    onSubmit: form => {
      const r = readMove(m, form.elements);
      if (r.error) { $('#mv-err', form).textContent = r.error; return false; }
      doc.config = addMove(doc.config, r.move);
      save();
      toast(`Moved ${money(r.move.cents)} from ${fmtMonth(r.move.from, { year: false })} to ${fmtMonth(r.move.to, { year: false })}`);
      window.dispatchEvent(new Event('ledger:render'));
      onSaved?.(r.move);
    },
  });
}

/** The form as a move, or what's wrong with it (`blank`: nothing typed yet). */
function readMove(m, f) {
  const b = m.bucketById[f.bucket.value], from = f.from.value, to = f.to.value;
  const cents = parseCents(f.amount.value || '');
  const when = { today: m.today, sent: doc.contributions.filter(c => c.paycheck && c.bucketId === b.id).map(c => c.paycheck) };
  const max = movable(doc.config, b.id, from, when);
  const ctx = { bucket: b, from, to, max };
  if (!f.amount.value.trim()) return { ...ctx, blank: true, error: 'Enter an amount.' };
  if (!Number.isFinite(cents) || cents <= 0) return { ...ctx, error: 'Enter a dollar amount.' };
  if (cents > max) return { ...ctx, error: max > 0 ? `${fmtMonth(from)} only has ${money(max, { mask: false })} of ${b.label} to move.` : `${fmtMonth(from)} has no ${b.label} left to move.` };
  const move = planMove(doc.config, { id: newId('m'), bucketId: b.id, cents, from, to }, when);
  if (!b.isSpending && !move.give.length) return { ...ctx, error: `${fmtMonth(to)}’s ${b.label} has already been sent.` };
  return { ...ctx, move };
}

/** What a move changes: the bucket in both months, and what the rest-of-it bucket gets (nothing, normally). */
function movePreview(m, r, rest) {
  const name = k => esc(fmtMonth(k, { year: false }));
  if (r.blank) return `<div class="small muted">${name(r.from)} has ${money(r.max, { mask: false })} of ${esc(r.bucket.label)} you can move.</div>`;
  if (r.error) return `<div class="small bad">${esc(r.error)}</div>`;
  const { move, bucket } = r;
  const alt = addMove(doc.config, move);
  const months = [move.from, move.to].sort();
  const dollars = c => money(c, { mask: false });
  const amount = (config, k) => bucket.isSpending ? monthlyBudget(config, k).cents
    : m.monthPlanned(config, bucket.id, k);
  const row = (what, a, b) => `<div class="between" style="padding:3px 0"><span class="small muted">${what}</span><strong class="num" style="white-space:nowrap">${a === b ? `${dollars(b)} · same` : `${dollars(a)} → ${dollars(b)}`}</strong></div>`;
  const span = Math.max(24, (Number(months[1].slice(0, 4)) - yearOf(m.today)) * 12 + 13);
  const gets = (proj, k) => (proj?.paychecks || []).filter(p => monthKey(p.date) === k).reduce((a, p) => a + (p.lines.find(l => l.bucketId === rest?.id)?.cents || 0), 0);
  const before = m.projection(span), after = m.tryConfig(alt, span);
  const held = move.take.reduce((a, x) => a + x.cents, 0);
  const note = !held ? `${name(move.from)}’s money was already sent, so there’s nothing to transfer. Only the two budgets change.`
    : move.to > move.from ? `Leave ${dollars(held)} in checking from the ${move.take.map(x => esc(fmtDate(x.date))).join(' and ')} paycheck${move.take.length > 1 ? 's' : ''}.${held < move.cents ? ' The rest was already sent.' : ''}`
    : `${move.to < monthKey(m.today) ? `The ${dollars(held)} ${name(move.to)} used already came out of checking.` : `${dollars(held)} comes out of checking first.`} The ${move.take.map(x => esc(fmtDate(x.date))).join(' and ')} paycheck${move.take.length > 1 ? 's put' : ' puts'} it back.`;
  const group = (title, rows) => `<div class="stub-sec" style="margin-top:0">${esc(title)}</div>${rows.join('')}`;
  return `${group(bucket.label, months.map(k => row(name(k), amount(doc.config, k), amount(alt, k))))}
    ${rest ? `<div style="height:10px"></div>${group(rest.label, months.filter(k => k >= monthKey(m.today)).map(k => row(name(k), gets(before, k), gets(after, k))))}` : ''}
    <div class="small muted mt8">${note}</div>`;
}

function taxCard(pay) {
  const ny = taxProfile().region === 'NY-NYC';
  const c = pay.pay;
  const pp = c.perPaycheck;
  const parts = [
    { key: 'take', label: 'Take-home', cents: pp.takeHome, color: 'var(--s1)' },
    { key: '401k', label: '401(k)', cents: pp.deferral, color: 'var(--s8)' },
    { key: 'other', label: 'Other pre-tax (benefits)', cents: pp.otherPreTax, color: 'var(--base)' },
    { key: 'fica', label: 'Social Security & Medicare', cents: pp.fica, color: 'var(--t1)' },
    { key: 'fed', label: 'Federal income tax', cents: pp.federal, color: 'var(--t2)' },
    { key: 'st', label: ny ? 'New York State' : 'State income tax', cents: pp.state, color: 'var(--t3)' },
    { key: 'city', label: 'New York City', cents: pp.city, color: 'var(--t4)' },
  ].filter(p => p.cents > 0);
  const mr = c.marginal;
  const keep = Math.round((1 - mr.total) * 100);
  const keepAfter = Math.round((1 - c.headroom.rateAfter) * 100);
  const stubDiff = pay.source === 'stub' ? pay.takeHomeCents - pay.estimatedTakeHomeCents : 0;
  return `<div class="card">
    <div class="card-h"><h2>Where gross pay goes</h2><span class="small muted">${money(pp.gross)} per paycheck</span></div>
    ${stackBar(parts, { tall: true })}
    <div class="legend">${parts.map(p => `<div class="legend-row"><span class="sw" style="background:${p.color}"></span><span class="lbl">${esc(p.label)}</span><span class="val">${money(p.cents)}<small>${pct(p.cents / pp.gross)}</small></span></div>`).join('')}</div>
    <div class="tiles mt12" style="margin-bottom:0">
      <div class="tile" style="box-shadow:none;background:var(--surface-2)"><div class="tile-label">Marginal rate</div><div class="tile-value">${pct(mr.total)}</div><div class="tile-note">${pct(mr.federal, 0)} federal · ${pct(mr.state, 1)} state${mr.city ? ` · ${pct(mr.city, 2)} city` : ''}</div></div>
      <div class="tile" style="box-shadow:none;background:var(--surface-2)"><div class="tile-label">Effective rate</div><div class="tile-value">${pct((pp.fica + pp.federal + pp.state + pp.city) / pp.gross)}</div><div class="tile-note">all taxes ÷ gross</div></div>
    </div>
    ${pay.income.deferralRate > 0 ? `<p class="note mt12" style="margin-bottom:0">Each extra $100 into the 401(k) costs about <strong class="ink2">$${keep}</strong> of take-home${c.headroom.usableCents > 0 ? ` for the next ${money(c.headroom.usableCents, { whole: true })} a year; after that, about $${keepAfter}` : ''}.</p>` : ''}
    ${stubDiff ? `<p class="note mt8" style="margin-bottom:0">Your pay stub is ${money(Math.abs(stubDiff))} ${stubDiff < 0 ? 'lower' : 'higher'} than this estimate — usually benefits deductions. The plan uses your stub.</p>` : ''}
    <p class="note mt8" style="margin-bottom:0">Estimate for a single filer${ny ? ' in New York City' : ' using the state rate in your settings'}${c.estimatedTables ? ` using ${c.year} tables (newer ones aren’t published yet)` : ''}. Ignores credits and other income — your pay stub is the authority.</p>
  </div>`;
}

/** Existing sent records for a paycheck + bucket; false if one has a logged buy and you'd rather keep it. */
function clearSent(date, bucketId) {
  const existing = doc.contributions.filter(c => c.paycheck === date && c.bucketId === bucketId);
  const withBuys = existing.filter(c => c.buyIds?.length);
  if (withBuys.length) {
    const what = doc.purchases.filter(p => withBuys.some(c => c.buyIds.includes(p.id))).map(p => `${p.ticker} ${+p.shares.toFixed(4)} sh`).join(', ');
    if (!confirm(`This also removes the buy you logged (${what}) from your holdings. Continue?`)) return false;
  }
  for (const c of existing) removeContribution(c);
  return true;
}

/** Mark `cents` as sent and, for an investment account, ask what was bought. */
function sendNow(date, bucketId, cents, delay = 60) {
  const c = addSent(date, bucketId, cents);
  save();
  const acct = liveAccountFor(bucketId);
  if (acct) setTimeout(() => openBuySheet(model(), acct.id, c.id), delay);
}

/** Part of a transfer has gone out: send the rest, call it done, or undo it. */
function openPartialSheet(m, date, bucketId, left) {
  const b = m.bucketById[bucketId];
  const sent = doc.contributions.filter(c => c.paycheck === date && c.bucketId === bucketId).reduce((a, c) => a + c.cents, 0);
  openSheet({
    title: b.label,
    body: `<p class="note" style="text-align:center;margin:8px 4px 16px">You’ve sent ${money(sent, { mask: false })} from the ${esc(fmtDate(date))} paycheck. ${money(left, { mask: false })} of the plan is left.</p>
      <button type="button" class="btn primary block" data-do="rest">${ICON.check}I’ve sent the other ${money(left, { mask: false })}</button>
      <button type="button" class="btn block mt12" data-do="final">That’s all I’m sending this time</button>
      <button type="button" class="btn danger block mt12" data-do="undo">Undo — nothing was sent</button>`,
    onMount: (root, sheet) => root.addEventListener('click', e => {
      const what = e.target.closest('[data-do]')?.dataset.do;
      if (!what) return;
      if (what === 'undo' && !clearSent(date, bucketId)) return;
      if (what === 'final') doc.contributions.filter(c => c.paycheck === date && c.bucketId === bucketId).forEach(c => { c.final = true; });
      sheet.close();
      if (what === 'rest') sendNow(date, bucketId, left, 260);
      save();
      window.dispatchEvent(new Event('ledger:render'));
    }),
  });
}

/** Every past paycheck, newest first, with whether its transfers went out. */
function openPaycheckHistory(m) {
  const rows = [...m.pastPaydays].reverse().map(pd => {
    const plan = m.planFor(pd);
    const lines = (plan.lines || []).filter(l => l.cents > 0 || l.sentCents > 0);
    const sent = lines.reduce((a, l) => a + (l.sentCents || 0), 0);
    const open = openLines(lines);
    const status = !plan.pay ? 'No salary on record' : !lines.length ? '' : !open.length ? `All sent · ${money(sent)}` : sent ? `${money(sent)} sent · ${money(open.reduce((a, l) => a + l.leftCents, 0))} to go` : 'Nothing marked as sent';
    return `<button type="button" class="row" data-pick="${pd.date}">
      <span class="avatar round" style="${open.length ? '' : 'background:var(--ink);color:var(--surface)'}">${open.length ? ICON.clock.replace('<svg', '<svg width="18" height="18"') : ICON.check.replace('<svg', '<svg width="18" height="18"')}</span>
      <span class="row-main"><span class="row-title" style="display:block">${esc(fmtDate(pd.date, { weekday: true, year: true }))}</span><span class="row-sub" style="display:block">${esc(status)}</span></span>
      <span class="row-end"><span class="v">${plan.pay ? money(plan.pay.takeHomeCents) : '—'}</span></span></button>`;
  });
  openSheet({
    title: 'Past paychecks',
    body: `<div class="card flush"><div class="rows" style="margin:0">${rows.join('') || '<div class="empty">No past paychecks yet.</div>'}</div></div>
      <p class="note mt12">Each one shows the plan as it stands now next to what you actually sent. Tap one to open it.</p>`,
    onMount: (root, sheet) => root.addEventListener('click', e => {
      const b = e.target.closest('[data-pick]');
      if (!b) return;
      picked = b.dataset.pick;
      sheet.close();
      window.dispatchEvent(new Event('ledger:render'));
    }),
  });
}

export const planActions = {
  'pick-paycheck': el => { picked = el.dataset.date; return 'render'; },
  'open-paycheck': el => { picked = el.dataset.date; ui.tab = 'plan'; saveUi(); return 'render'; },
  'paycheck-history': (el, m) => openPaycheckHistory(m),
  'move-money': (el, m) => openMoveSheet(m, { from: el.dataset.month }),
  'toggle-sent': (el, m) => {
    const { date, bucket, state } = el.dataset;
    if (state === 'partial') { openPartialSheet(m, date, bucket, Number(el.dataset.left)); return; }
    if (state === 'full' || state === 'catchup') {
      if (!clearSent(date, bucket)) return;
      save();
      return 'render';
    }
    sendNow(date, bucket, Number(el.dataset.left));
    return 'render';
  },
  'send-all': (el, m) => {
    const sel = { date: el.dataset.date, index: Number(el.dataset.index) };
    const plan = m.planFor(sel);
    let toLog = 0;
    for (const l of openLines(plan.lines)) { if (addSent(sel.date, l.bucketId, l.leftCents).pendingBuy) toLog++; }
    save();
    toast(toLog ? `Marked as sent — log ${toLog} buy${toLog > 1 ? 's' : ''} in Invest when ${toLog > 1 ? 'they fill' : 'it fills'}` : 'All transfers marked as sent');
    return 'render';
  },
  'edit-sent': (el, m) => {
    const { date, bucket } = el.dataset;
    const b = m.bucketById[bucket];
    if (doc.contributions.some(c => c.paycheck === date && c.bucketId === bucket && c.buyIds?.length)) {
      toast('This transfer has a logged buy — untick it first to change the amount.', true);
      return;
    }
    const done = doc.contributions.filter(c => c.paycheck === date && c.bucketId === bucket).reduce((a, c) => a + c.cents, 0);
    openSheet({
      title: b.label,
      submitLabel: 'Save',
      body: `<p class="note" style="text-align:center;margin-top:8px">How much did you actually send from the ${esc(fmtDate(date))} paycheck?</p>
        <div class="amount-input"><span>$</span><input name="amount" inputmode="decimal" value="${((done || Number(el.dataset.cents)) / 100).toFixed(2)}"></div>
        <p class="note" style="text-align:center">Planned: ${money(Number(el.dataset.cents))}. Enter 0 to mark it as not sent.</p><p class="err" id="s-err"></p>`,
      onSubmit: form => {
        const c = parseCents(form.elements.amount.value);
        if (!Number.isFinite(c) || c < 0) { $('#s-err', form).textContent = 'Enter an amount.'; return false; }
        if (!clearSent(date, bucket)) return false;
        const added = c > 0 ? addSent(date, bucket, c) : null;
        save();
        window.dispatchEvent(new Event('ledger:render'));
        const acct = added && liveAccountFor(bucket);
        if (acct) setTimeout(() => openBuySheet(model(), acct.id, added.id), 260);
      },
    });
  },
};
