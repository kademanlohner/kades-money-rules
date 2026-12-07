/* Kade's Money Rules — deterministic money engine.
   Pure functions only: no screen code, no AI, no network.
   Unknown values stay null. Nothing missing is ever treated as zero. */
const KMR = (() => {
  const TZ = 'America/Los_Angeles';

  /* ---------- dates (Los Angeles time, DST-safe) ---------- */
  function dateInTZ(ms = Date.now()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  }
  function hourInTZ(ms = Date.now()) {
    return Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date(ms)));
  }
  function weekdayInTZ(ms = Date.now()) { // 0 = Sunday
    const d = dateInTZ(ms); return new Date(parseD(d)).getUTCDay();
  }
  function parseD(s) { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); }
  function fmtD(ms) { return new Date(ms).toISOString().slice(0, 10); }
  function addDays(s, n) { return fmtD(parseD(s) + n * 864e5); }
  function daysBetween(a, b) { return Math.round((parseD(b) - parseD(a)) / 864e5); }
  function isDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parseD(s)); }
  function addMonths(s, n) {
    const [y, m, d] = s.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 + n, 1));
    const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(d, last));
    return fmtD(t.getTime());
  }
  function weekStart(today) { return addDays(today, -new Date(parseD(today)).getUTCDay()); } // Sunday

  /* ---------- numbers ---------- */
  const isNum = x => typeof x === 'number' && isFinite(x);
  const r2 = x => Math.round(x * 100) / 100;
  function sum(list) { // null if any value unknown
    let t = 0; for (const v of list) { if (!isNum(v)) return null; t += v; } return r2(t);
  }
  const WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  function wordsToNumber(str) {
    const parts = str.toLowerCase().replace(/-/g, ' ').split(/\s+/).filter(Boolean);
    let total = 0, cur = 0, seen = false;
    for (const p of parts) {
      if (p in WORDS) { cur += WORDS[p]; seen = true; }
      else if (p === 'hundred') { cur = (cur || 1) * 100; seen = true; }
      else if (p === 'thousand') { total += (cur || 1) * 1000; cur = 0; seen = true; }
      else if (p === 'and' || p === 'a') continue;
      else return null;
    }
    return seen ? total + cur : null;
  }
  /* "$1,234.50", "45", "forty five dollars", "12 dollars and 30 cents" -> number, else null */
  function parseMoney(input) {
    if (isNum(input)) return r2(input);
    if (typeof input !== 'string') return null;
    let s = input.trim().toLowerCase();
    if (!s) return null;
    const dc = s.match(/^(.+?)\s*dollars?(?:\s*(?:and)?\s*(.+?)\s*cents?)?$/);
    if (dc) {
      const d = parseMoney(dc[1]); const c = dc[2] ? parseMoney(dc[2]) : 0;
      return d === null || c === null ? null : r2(d + c / 100);
    }
    s = s.replace(/[$,\s]/g, '');
    if (/^\d+(\.\d{1,2})?$/.test(s) || /^\.\d{1,2}$/.test(s)) return r2(Number(s));
    const w = wordsToNumber(input.replace(/dollars?|bucks?/gi, ''));
    return w === null ? null : r2(w);
  }
  function money(x) {
    if (!isNum(x)) return 'Needs checking';
    const neg = x < 0; const v = Math.abs(x);
    const s = v.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
    return neg ? '−' + s : s;
  }

  /* ---------- defaults ---------- */
  function blankState() {
    return {
      v: 1, updatedAt: 0, demo: false,
      rules: { resetDays: 30, waitHours: 72 },
      reset: { startDate: null },
      accounts: [], bills: [], reserves: [], goals: [], wait: [],
      income: { nextDate: null, nextAmount: null, dependable: null, accountId: null },
      essentials: { perWeek: null },
      allowance: { amount: null, fundedOn: null },
      checkins: [], purchases: [], txns: [], history: [], weekly: [], returns: [],
      settings: { textSize: 21, readAloud: true, voice: true, morningOn: true, morningTime: '09:00', reminderTime: '20:00', quietStart: '22:00', quietEnd: '08:00', weeklyReview: true },
      ui: { screen: 'home', stack: [], wiz: null }
    };
  }

  /* ---------- reset ---------- */
  function resetInfo(state, today) {
    const len = state.rules.resetDays;
    const start = state.reset && state.reset.startDate;
    if (!start) return { status: 'not-set', len, strict: true };
    const end = addDays(start, len - 1);
    if (today < start) return { status: 'upcoming', start, end, len, strict: true, daysUntil: daysBetween(today, start) };
    if (today > end) {
      const day = daysBetween(start, today) + 1;
      let phase = day <= 60 ? 'Days 31–60: consider a funded allowance.' : day <= 90 ? 'Days 61–90: set up automation when ready.' : 'Past day 90: keep your rules steady.';
      return { status: 'done', start, end, len, strict: false, day, phase };
    }
    return { status: 'active', start, end, len, strict: true, day: daysBetween(start, today) + 1, daysLeft: daysBetween(today, end) };
  }

  /* ---------- accounts ---------- */
  const SPEND_TYPES = ['checking', 'savings', 'cash'];
  const DEBT_TYPES = ['credit', 'loan'];
  function isSpendable(a) {
    return a.owner === 'personal' && SPEND_TYPES.includes(a.type) && !a.locked;
  }
  function freshDays(a) { return a.type === 'checking' || a.type === 'cash' ? 1 : 7; }
  function balanceStatus(a, today) {
    if (!isNum(a.balance)) return 'Unavailable';
    if (!isDate(a.balanceDate)) return 'Needs checking';
    const age = daysBetween(a.balanceDate, today);
    if (age < 0 || age > freshDays(a)) return 'Needs checking';
    return 'Verified';
  }
  function whyNotSpendable(a) {
    if (a.owner === 'child') return "Child's money. Never counted as yours.";
    if (a.owner === 'business') return 'Business money. Kept separate.';
    if (a.locked) return 'Locked money. Not counted as spendable.';
    if (a.type === 'credit') return 'A credit limit is not money you have.';
    if (a.type === 'loan') return 'A loan balance is money owed.';
    if (a.type === 'brokerage') return 'Brokerage money is not spending money.';
    if (a.type === 'retirement') return 'Retirement money is for later.';
    return null;
  }

  /* ---------- bills ---------- */
  function billView(b, today) {
    let status = b.status;
    let label = { unpaid: 'Unpaid', paid: 'Paid', scheduled: 'Scheduled', unverified: 'Needs checking' }[status] || 'Needs checking';
    let note = '';
    if (status === 'unpaid' && isDate(b.dueDate) && b.dueDate < today) { label = 'Needs checking'; note = 'Due date passed. Was it paid?'; }
    if (!isDate(b.dueDate) && status !== 'paid') { label = 'Needs checking'; note = 'Add the due date.'; }
    const days = isDate(b.dueDate) ? daysBetween(today, b.dueDate) : null;
    let when = '';
    if (days !== null) when = days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow' : days < 0 ? `Was due ${-days} day${days === -1 ? '' : 's'} ago` : `Due in ${days} days`;
    return { label, note, days, when, predicted: b.confirmed === false };
  }
  function advanceDue(b) {
    if (!isDate(b.dueDate)) return null;
    if (b.repeat === 'monthly') return addMonths(b.dueDate, 1);
    if (b.repeat === 'yearly') return addMonths(b.dueDate, 12);
    if (b.repeat === 'weekly') return addDays(b.dueDate, 7);
    if (b.repeat === 'every2weeks') return addDays(b.dueDate, 14);
    return null;
  }
  function markBillPaid(b, today) {
    const next = advanceDue(b);
    const out = { ...b, lastPaidOn: today, lastPaidDue: b.dueDate };
    if (next) { out.dueDate = next; out.status = 'unpaid'; } else out.status = 'paid';
    return out;
  }

  /* ---------- money picture ---------- */
  function moneyPicture(state, today) {
    const missing = [];
    const spend = state.accounts.filter(isSpendable);
    if (!spend.length) missing.push({ text: 'Add your checking account.', go: 'newAccount' });
    for (const a of spend) {
      const s = balanceStatus(a, today);
      if (s !== 'Verified') missing.push({ text: `Check your balance: ${a.name}.`, go: 'account', id: a.id });
    }
    const inc = state.income || {};
    let horizon, paydayKnown = isDate(inc.nextDate) && inc.nextDate >= today;
    if (!paydayKnown) { missing.push({ text: 'Add your next payday.', go: 'payday' }); horizon = addDays(today, 14); }
    else horizon = inc.nextDate;

    const dueBills = state.bills.filter(b => b.status !== 'paid' && (!isDate(b.dueDate) || b.dueDate <= horizon));
    for (const b of dueBills) {
      if (!isDate(b.dueDate)) missing.push({ text: `Add the due date: ${b.name}.`, go: 'bill', id: b.id });
      else if (!isNum(b.amount)) missing.push({ text: `Check the amount: ${b.name}.`, go: 'bill', id: b.id });
    }
    const commitments = sum(dueBills.filter(b => isDate(b.dueDate)).map(b => b.amount));

    const days = Math.max(0, daysBetween(today, horizon));
    const pw = state.essentials && state.essentials.perWeek;
    if (!isNum(pw)) missing.push({ text: 'Set your weekly essentials amount.', go: 'essentials' });
    const essentials = isNum(pw) ? r2(pw * Math.max(days, 1) / 7) : null;

    const res = state.reserves.filter(r => !r.accountId || spend.some(a => a.id === r.accountId));
    for (const r of res) if (!isNum(r.amount)) missing.push({ text: `Check the amount set aside: ${r.name}.`, go: 'reserve', id: r.id });
    const reserves = sum(res.map(r => r.amount));

    const allowance = isNum(state.allowance && state.allowance.amount) ? state.allowance.amount : 0;
    const cash = sum(spend.map(a => a.balance));
    const known = !missing.length && cash !== null && commitments !== null && essentials !== null && reserves !== null;
    const free = known ? r2(cash - commitments - essentials - reserves - allowance) : null;
    const status = !known ? 'unknown' : free < 0 ? 'shortfall' : 'ok';
    return { status, missing, cash, commitments, essentials, reserves, allowance, free, horizon, paydayKnown, dueBills, days };
  }

  /* Which bills before payday are covered, in due-date order. */
  function billFunding(state, today) {
    const pic = moneyPicture(state, today);
    const out = {};
    if (pic.cash === null || pic.reserves === null) {
      for (const b of state.bills) out[b.id] = b.status === 'paid' ? 'Paid' : 'Needs checking';
      return out;
    }
    let pool = r2(pic.cash - pic.reserves - pic.allowance);
    const due = pic.dueBills.filter(b => isDate(b.dueDate)).sort((a, b) => a.dueDate < b.dueDate ? -1 : 1);
    for (const b of due) {
      if (!isNum(b.amount)) { out[b.id] = 'Needs checking'; continue; }
      if (pool >= b.amount) { out[b.id] = 'Covered'; pool = r2(pool - b.amount); }
      else { out[b.id] = 'Short ' + money(r2(b.amount - Math.max(pool, 0))); pool = Math.min(pool, 0); }
    }
    for (const b of state.bills) if (!out[b.id]) out[b.id] = b.status === 'paid' ? 'Paid' : 'After payday';
    return out;
  }

  /* ---------- purchase check ---------- */
  const ESSENTIAL = ['groceries', 'medicine', 'housing', 'kids', 'transport', 'debt'];
  const OPTIONAL = ['cards', 'hobby', 'gift', 'takeout', 'subscription', 'trade-new', 'other'];
  const NEED_LABEL = { groceries: 'Basic groceries', medicine: 'Health care or medicine', housing: 'Housing or utilities', kids: "Children's basic needs", transport: 'Essential transportation', debt: 'Required debt payment', job: 'Materials for a job', cards: 'Trading cards or collectibles', hobby: 'Hobby or upgrade', gift: 'A gift', takeout: 'Takeout or a treat', subscription: 'New subscription', 'trade-new': 'New trade or trading deposit', 'trade-manage': 'Managing a trade I already have', other: 'Something else' };
  function emergencyTotal(state) {
    const em = state.reserves.filter(r => r.kind === 'emergency');
    return em.length ? sum(em.map(r => r.amount)) : null;
  }
  function checkPurchase(p, state, today, nowMs) {
    const reset = resetInfo(state, today);
    const H = state.rules.waitHours;
    const R = (color, reason, extra = {}) => ({
      color, title: color === 'green' ? 'Fits your plan.' : color === 'red' ? 'Outside your plan. Add to WAIT.' : 'Check this first.',
      reason, necessity: 'Optional', funding: 'Not confirmed', shortfall: null, ...extra
    });

    if (p.need === 'trade-manage') {
      return R('yellow', 'Managing a trade you already have is separate. Do not add new money.', { necessity: 'Not a purchase', title: 'Check this first.' });
    }

    let need = p.need;
    let jobNote = '';
    if (need === 'job') {
      if (!p.jobName || p.jobConfirmed !== 'yes') { need = 'other'; jobNote = 'No confirmed job needs this. '; }
      else {
        if (!isNum(p.cost)) return R('yellow', 'We need the full cost first.', { necessity: 'Needed for a job' });
        if (p.jobFunded !== 'yes') return R('yellow', `Make sure ${p.jobName} pays for this first.`, { necessity: 'Needed for a job', funding: 'Not funded yet' });
        if (p.source === 'borrow') return R('yellow', 'The job is funded. Pay with the job money, not borrowing.', { necessity: 'Needed for a job', funding: 'Job money' });
        return R('green', `${p.jobName} is confirmed and funded.`, { necessity: 'Needed for a job', funding: 'Funded by the job' });
      }
    }

    if (ESSENTIAL.includes(need)) {
      const N = { necessity: 'Necessary' };
      if (!isNum(p.cost)) return R('yellow', 'We need the full cost first.', N);
      if (p.source === 'not-sure' || !p.source) return R('yellow', 'Pick which money pays for this.', N);
      if (p.source === 'borrow') return R('yellow', 'This is necessary. Borrowing needs a careful look. Record the need.', { ...N, funding: 'Borrowing' });
      if (p.source === 'emergency') {
        const em = emergencyTotal(state);
        if (em === null) return R('yellow', 'We need your emergency savings amount first.', N);
        if (em >= p.cost && p.urgent) return R('green', 'Urgent need. Emergency savings covers it. Record it after.', { ...N, funding: 'Emergency savings' });
        if (em >= p.cost) return R('yellow', 'Emergency savings is for urgent needs. Is this urgent?', { ...N, funding: 'Emergency savings' });
        return R('yellow', `Emergency savings is short by ${money(r2(p.cost - em))}.`, { ...N, funding: 'Not enough', shortfall: r2(p.cost - em) });
      }
      const pic = moneyPicture(state, today);
      if (pic.status === 'unknown') return R('yellow', 'We need a current balance first. ' + pic.missing[0].text, { ...N, funding: 'Not confirmed', fix: pic.missing[0] });
      if (p.source === 'essentials' || p.source === 'bill') {
        const pw = state.essentials.perWeek;
        if (p.source === 'essentials' && p.cost > pw) return R('yellow', `This is more than your weekly essentials amount (${money(pw)}).`, { ...N, funding: 'Over the essentials amount' });
        if (pic.status === 'shortfall') return R('yellow', `This is necessary. Your plan is short by ${money(-pic.free)} before payday.`, { ...N, funding: 'Short', shortfall: -pic.free });
        return R('green', p.source === 'bill' ? 'This bill money is already planned.' : 'Paid from your everyday essentials money.', { ...N, funding: 'Planned' });
      }
      if (p.source === 'spare' || p.source === 'allowance') {
        if (pic.free >= p.cost) return R('green', 'You have unassigned money that covers it.', { ...N, funding: 'Covered' });
        const short = r2(p.cost - Math.max(pic.free, 0));
        return R('yellow', `This is necessary. You are short by ${money(short)}.`, { ...N, funding: 'Short', shortfall: short });
      }
      return R('yellow', 'Pick which money pays for this.', N);
    }

    /* optional */
    const deal = p.why && /deal|sale|discount|auction|resell|resale|profit|invest|flip|limited/i.test(p.why);
    const dealNote = deal ? ' A deal or resale chance does not make it necessary.' : '';
    if (p.source === 'borrow') return R('red', jobNote + 'No borrowing for wants.' + dealNote, { funding: 'Borrowing' });
    if (reset.strict) {
      const when = reset.status === 'active' ? `Reset day ${reset.day} of ${reset.len}.` : 'Your reset rules are on.';
      return R('red', jobNote + `Optional items wait. ${when}` + dealNote);
    }
    const w = p.waitId ? state.wait.find(x => x.id === p.waitId && x.status === 'waiting') : null;
    if (!w) return R('red', jobNote + `Optional items wait ${H} hours first.` + dealNote);
    const hrs = (nowMs - w.addedAt) / 36e5;
    if (hrs < H) return R('red', `Still on WAIT. ${Math.ceil(H - hrs)} hours left.`, { title: 'Still on WAIT.' });
    if (!w.reviewedAt) return R('yellow', 'Review it at your weekly money check first.');
    if (p.source !== 'allowance') return R('red', 'That money has a job. Only your funded allowance can pay for wants.', { title: 'Outside your plan.' });
    const al = state.allowance && state.allowance.amount;
    if (!isNum(al)) return R('yellow', 'We need your allowance amount first.');
    const cost = isNum(p.cost) ? p.cost : w.price;
    if (!isNum(cost)) return R('yellow', 'We need the full cost first.');
    if (al < cost) return R('red', `Your allowance is ${money(al)}. It does not cover this.`, { title: 'Outside your plan.', funding: 'Not enough' });
    return R('green', 'Waited, reviewed, and your allowance covers it.', { funding: 'Allowance' });
  }

  /* ---------- WAIT list ---------- */
  function waitView(w, state, today, nowMs) {
    const reset = resetInfo(state, today);
    const H = state.rules.waitHours;
    const hrs = (nowMs - w.addedAt) / 36e5;
    if (w.status !== 'waiting') return { label: { bought: 'Bought', removed: 'Removed', 'decided-no': 'Decided no', override: 'Bought (override)' }[w.status] || w.status, ready: false };
    if (reset.strict) return { label: reset.status === 'active' ? `Waiting. Reset ends ${reset.end}.` : 'Waiting.', ready: false };
    if (hrs < H) return { label: `Waiting. ${Math.ceil(H - hrs)} hours left.`, ready: false };
    if (!w.reviewedAt) return { label: 'Ready for weekly review.', ready: true };
    return { label: 'Reviewed. Needs allowance check.', ready: false };
  }

  /* ---------- transactions ---------- */
  const normDesc = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  function baseKey(t) { return `${t.accountId}|${t.date}|${Number(t.amount).toFixed(2)}|${normDesc(t.desc)}`; }
  /* Merge an import safely: no duplicates, pending replaced by posted. */
  function mergeImport(existing, incoming) {
    const list = existing.map(t => ({ ...t }));
    const keys = new Set(list.map(t => t.importKey).filter(Boolean));
    const seen = {};
    let added = 0, skipped = 0, replaced = 0;
    for (const raw of incoming) {
      const b = raw.importKey ? raw.importKey : baseKey(raw);
      seen[b] = (seen[b] || 0) + 1;
      const key = raw.importKey ? raw.importKey : `${b}#${seen[b]}`;
      if (keys.has(key)) { skipped++; continue; }
      const t = { ...raw, importKey: key };
      if (t.status === 'posted') {
        const i = list.findIndex(p => p.status === 'pending' && p.accountId === t.accountId &&
          normDesc(p.desc).slice(0, 8) === normDesc(t.desc).slice(0, 8) &&
          Math.abs(p.amount - t.amount) <= Math.max(1, p.amount * 0.25) &&
          Math.abs(daysBetween(p.date, t.date)) <= 5);
        if (i >= 0) {
          const old = list[i];
          list[i] = { ...t, id: old.id, purpose: old.purpose || t.purpose, note: old.note || t.note, corrections: old.corrections, replacedPending: old.importKey };
          keys.add(key); replaced++; continue;
        }
      } else if (t.status === 'pending') {
        const dup = list.some(p => p.status === 'posted' && p.accountId === t.accountId && normDesc(p.desc).slice(0, 8) === normDesc(t.desc).slice(0, 8) && Math.abs(p.amount - t.amount) <= Math.max(1, t.amount * 0.25) && Math.abs(daysBetween(p.date, t.date)) <= 5);
        if (dup) { skipped++; continue; }
      }
      if (!t.id) t.id = 't' + key.replace(/[^a-z0-9]/gi, '').slice(-24) + list.length;
      list.push(t); keys.add(key); added++;
    }
    return { list, added, skipped, replaced };
  }
  /* View A: what I spent. Purchases minus refunds. Card payments and transfers are not spending. */
  function spentTotal(txns, from, to) {
    let t = 0;
    for (const x of txns) {
      if (from && x.date < from) continue; if (to && x.date > to) continue;
      if (x.kind === 'purchase') t += x.amount;
      else if (x.kind === 'refund') t -= x.amount;
    }
    return r2(t);
  }
  /* Only earned pay and contract receipts count as earned income. */
  const EARNED = ['income', 'contract'];
  function earnedTotal(txns, from, to) {
    let t = 0;
    for (const x of txns) {
      if (from && x.date < from) continue; if (to && x.date > to) continue;
      if (EARNED.includes(x.kind)) t += x.amount;
    }
    return r2(t);
  }
  function incomeKindLabel(k) {
    return { income: 'Earned pay', contract: 'Contract payment', transfer: 'Transfer between my accounts', 'cash-advance': 'Cash advance (borrowed)', loan: 'Loan money (borrowed)', 'investment-sale': 'Investment sale', refund: 'Refund', other: 'Other money', unclassified: 'Money in (needs a label)', 'card-payment': 'Credit card payment', purchase: 'Purchase' }[k] || k;
  }


  /* ---------- connected bank data (SimpleFIN feed) ---------- */
  function guessType(name) {
    const n = String(name || '').toLowerCase();
    if (/credit|card|visa|mastercard|amex|discover/.test(n)) return 'credit';
    if (/\bira\b|401|roth|retire/.test(n)) return 'retirement';
    if (/brokerage|invest|stock|individual|robinhood|webull/.test(n)) return 'brokerage';
    if (/loan|mortgage|auto|student/.test(n)) return 'loan';
    if (/saving|reserve|vault/.test(n)) return 'savings';
    return 'checking';
  }
  const num = v => { const x = typeof v === 'number' ? v : parseFloat(v); return isFinite(x) ? x : null; };
  function hashId(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return 'a' + (h >>> 0).toString(36); }
  /* Apply a bank feed to the app state. Idempotent: running it twice changes nothing. */
  function applyFeed(state, feed) {
    const res = { newAccounts: 0, added: 0, updated: 0, removed: 0 };
    if (!feed || !Array.isArray(feed.accounts)) return res;
    const seen = new Set();
    for (const fa of feed.accounts) {
      const link = 'sf:' + fa.id; seen.add(link);
      let a = state.accounts.find(x => x.link === link);
      if (!a) {
        a = { id: hashId(link), name: [fa.org, fa.name].filter(Boolean).join(' · ') || 'Bank account', type: guessType(fa.name + ' ' + (fa.org || '')), owner: 'personal', locked: false, link, needsSetup: true };
        state.accounts.push(a); res.newAccounts++;
      }
      const bal = num(fa.balance), avail = num(fa.available);
      if (DEBT_TYPES.includes(a.type)) a.balance = bal === null ? null : r2(-bal);
      else a.balance = avail !== null ? r2(avail) : bal;
      a.balanceDate = isNum(fa.balanceDate) && fa.balanceDate > 0 ? dateInTZ(fa.balanceDate * 1000) : null;
      a.source = 'SimpleFIN (connected)'; a.connected = true; a.lastRetrieval = feed.lastSuccess || null; a.connProblem = null;
      a.bankName = fa.name; a.org = fa.org || '';
    }
    for (const a of state.accounts) if (a.link && !seen.has(a.link)) { a.connProblem = 'Not in the latest bank data.'; }
    const byLink = {}; for (const a of state.accounts) if (a.link) byLink[a.link] = a;
    const idx = {}; state.txns.forEach((t, i) => { if (t.importKey) idx[t.importKey] = i; });
    const fresh = []; const removeKeys = new Set();
    for (const ft of (feed.txns || [])) {
      const a = byLink['sf:' + ft.acct]; if (!a) continue;
      const key = `sf:${ft.acct}:${ft.id}`;
      if (ft.removed) { removeKeys.add(key); continue; }
      const amt = num(ft.amount); if (amt === null) continue;
      const when = (ft.posted && ft.posted > 0 ? ft.posted : ft.transactedAt) || 0;
      const date = when ? dateInTZ(when * 1000) : null; if (!date) continue;
      const status = ft.pending ? 'pending' : 'posted';
      const debt = DEBT_TYPES.includes(a.type);
      let kind;
      if (amt < 0) kind = 'purchase';
      else if (debt) kind = /refund|return|reversal|credit adj/i.test(ft.description) ? 'refund' : 'transfer';
      else kind = /refund|return|reversal/i.test(ft.description) ? 'refund' : 'unclassified';
      const t = { importKey: key, accountId: a.id, date, amount: r2(Math.abs(amt)), desc: ft.description || 'Bank item', status, kind, source: 'SimpleFIN' };
      if (kind === 'purchase') t.purpose = 'unknown';
      if (key in idx) {
        const old = state.txns[idx[key]];
        const ch = old.status !== t.status || old.amount !== t.amount || old.date !== t.date || old.desc !== t.desc;
        if (ch) { Object.assign(old, { status: t.status, amount: t.amount, date: t.date, desc: t.desc }); res.updated++; }
        if (old.accountId !== a.id) old.accountId = a.id;
      } else fresh.push(t);
    }
    if (removeKeys.size) { const before = state.txns.length; state.txns = state.txns.filter(t => !removeKeys.has(t.importKey)); res.removed = before - state.txns.length; }
    if (fresh.length) {
      const m = mergeImport(state.txns, fresh);
      m.list.forEach(t => { if (!t.id) t.id = 't' + hashId(t.importKey).slice(1); });
      state.txns = m.list; res.added = m.added; res.updated += m.replaced;
    }
    matchTransfers(state);
    return res;
  }
  /* Match money moving between my own accounts so it is not counted as spending or income. */
  function matchTransfers(state) {
    const acct = id => state.accounts.find(a => a.id === id);
    const outs = state.txns.filter(t => !t.matched && !t.kindSet && t.accountId && t.kind === 'purchase' && t.source === 'SimpleFIN');
    const ins = state.txns.filter(t => !t.matched && !t.kindSet && t.accountId && (t.kind === 'unclassified' || t.kind === 'transfer') && t.source === 'SimpleFIN');
    for (const o of outs) {
      const oa = acct(o.accountId); if (!oa || DEBT_TYPES.includes(oa.type)) continue;
      const i = ins.find(x => !x.matched && x.accountId !== o.accountId && x.amount === o.amount && Math.abs(daysBetween(o.date, x.date)) <= 3);
      if (!i) continue;
      const ia = acct(i.accountId);
      o.kind = ia && DEBT_TYPES.includes(ia.type) ? 'card-payment' : 'transfer'; delete o.purpose;
      i.kind = 'transfer'; o.matched = i.importKey; i.matched = o.importKey;
    }
  }
  function reviewItems(state, today) {
    const from = addDays(today, -14);
    return state.txns.filter(t => t.date >= from && ((t.kind === 'purchase' && t.purpose === 'unknown') || t.kind === 'unclassified'));
  }


  /* ---------- daily and weekly goals (tracked from what you already do) ---------- */
  function dailyGoals(state, today) {
    const ci = state.checkins.find(c => c.date === today);
    const rev = reviewItems(state, today).length;
    const soon = state.bills.filter(b => b.status !== 'paid' && b.status !== 'scheduled' && isDate(b.dueDate) && daysBetween(today, b.dueDate) <= 1);
    const optToday = state.txns.filter(t => t.date === today && t.kind === 'purchase' && t.purpose === 'optional');
    const ovToday = state.purchases.filter(p => dateInTZ(p.at) === today && p.status === 'override');
    const missed = optToday.length > 0 || ovToday.length > 0 || !!(ci && ci.followed === 'not-fully');
    const g = [
      { id: 'nowants', text: 'No optional spending today', state: missed ? 'missed' : ci && ci.followed === 'yes' ? 'done' : 'open', note: missed ? 'Recorded. Tomorrow is a new day.' : ci ? '' : 'Ask "Can I buy this?" before buying anything.', go: 'buy' },
      { id: 'labels', text: 'Label new bank items', state: rev ? 'open' : 'done', note: rev ? `${rev} waiting` : '', go: 'review' },
      { id: 'bills', text: 'Check bills due today or tomorrow', state: soon.length ? 'open' : 'done', note: soon.length ? soon.map(b => b.name).join(', ') : '', go: soon.length ? 'bill' : null, id2: soon.length ? soon[0].id : null },
      { id: 'checkin', text: 'Do your evening check-in', state: ci ? 'done' : 'open', note: '', go: 'checkin' }
    ];
    return { goals: g, done: g.filter(x => x.state === 'done').length, total: g.length };
  }
  function weeklyGoals(state, today) {
    const ws = weekStart(today); const rsd = state.reset && state.reset.startDate; const from = rsd && rsd > ws && rsd <= today ? rsd : ws; const daysSoFar = daysBetween(from, today) + 1;
    const cis = state.checkins.filter(c => c.date >= from && c.date <= today);
    const onPlan = cis.filter(c => c.followed === 'yes').length;
    const week = state.txns.filter(t => t.date >= ws && t.date <= today && t.kind === 'purchase' && isNum(t.amount));
    const sumP = p => r2(week.filter(t => t.purpose === p).reduce((a, t) => a + t.amount, 0));
    const refunds = 0;
    const optional = sumP('optional'), essential = sumP('essential');
    const pw = state.essentials && state.essentials.perWeek;
    const overdue = state.bills.filter(b => b.status === 'unpaid' && isDate(b.dueDate) && b.dueDate < today);
    const weeklyDone = state.weekly.some(w => w.date >= ws);
    const strict = resetInfo(state, today).strict;
    const last = state.weekly[0] || null;
    const g = [
      { id: 'checkins', text: 'Check in every day', state: cis.length >= daysSoFar ? 'done' : 'open', note: `${cis.length} of ${daysSoFar} days so far` },
      { id: 'onplan', text: 'Follow your plan every day', state: onPlan >= daysSoFar ? 'done' : 'open', note: `${onPlan} of ${daysSoFar} days on plan` },
      { id: 'optional', text: strict ? '$0 on optional things' : 'Optional things only from your allowance', state: strict ? (optional === 0 ? 'done' : 'missed') : 'open', note: strict ? (optional === 0 ? 'On track' : `${money(optional)} recorded this week`) : `${money(optional)} this week` },
      { id: 'essentials', text: 'Essentials within your weekly amount', state: isNum(pw) ? (essential <= pw ? 'done' : 'missed') : 'open', note: isNum(pw) ? `${money(essential)} of ${money(pw)}` : 'Set your weekly essentials amount first.', go: isNum(pw) ? null : 'essentials' },
      { id: 'bills', text: 'Every necessary bill paid on time', state: overdue.length ? 'open' : 'done', note: overdue.length ? `${overdue.length} to check` : 'On track', go: overdue.length ? 'bill' : null, id2: overdue.length ? overdue[0].id : null },
      { id: 'weekly', text: 'Saturday money check', state: weeklyDone ? 'done' : 'open', note: weeklyDone ? 'Done' : 'Saturday', go: 'weekly' }
    ];
    return { goals: g, done: g.filter(x => x.state === 'done').length, total: g.length, priority: last ? last.priority : null, priorityFor: last ? (last.date < ws ? 'This week' : 'Next week') : null, refunds };
  }

  /* ---------- debts ---------- */
  function debtPlan(state) {
    const debts = state.accounts.filter(a => DEBT_TYPES.includes(a.type) && a.owner === 'personal');
    const withApr = debts.filter(d => isNum(d.apr)).sort((a, b) => b.apr - a.apr);
    const noApr = debts.filter(d => !isNum(d.apr));
    return { order: withApr, missingApr: noApr, focus: withApr[0] || null, total: sum(debts.map(d => d.balance)) };
  }

  /* ---------- payment received: give it a job ---------- */
  function planPayment(state, today, amount, kind, opts = {}) {
    if (!EARNED.includes(kind)) return { ok: false, reason: `${incomeKindLabel(kind)} is not earned income. It does not get a spending job.` };
    if (!isNum(amount) || amount <= 0) return { ok: false, reason: 'We need the cleared amount first.' };
    let left = amount; const steps = [];
    if (kind === 'contract') {
      const job = isNum(opts.jobCosts) ? opts.jobCosts : null;
      const tax = isNum(opts.tax) ? opts.tax : null;
      if (job === null || tax === null) return { ok: false, reason: 'Contract money needs job costs and tax set-aside first.' };
      const jt = Math.min(left, r2(job + tax));
      steps.push({ n: 1, text: 'Job costs and tax set-aside', amount: jt }); left = r2(left - jt);
    }
    const pic = moneyPicture(state, today);
    if (pic.status === 'unknown') {
      steps.push({ n: 1, text: 'Protect bills and essentials first. ' + pic.missing[0].text, amount: null });
      return { ok: true, steps, left, unknown: true };
    }
    const protect = Math.min(left, Math.max(0, -pic.free));
    steps.push({ n: 1, text: 'Protect bills, minimums and essentials before payday', amount: r2(protect) }); left = r2(left - protect);
    const em = state.goals.find(g => g.kind === 'emergency');
    if (!em || !isNum(em.target) || !isNum(em.current)) {
      steps.push({ n: 2, text: 'Cash cushion: set a target amount first', amount: null });
      return { ok: true, steps, left, needsCushion: true };
    }
    const cush = Math.min(left, Math.max(0, r2(em.target - em.current)));
    steps.push({ n: 2, text: `Cash cushion (${em.name})`, amount: cush }); left = r2(left - cush);
    const dp = debtPlan(state);
    if (dp.focus && isNum(dp.focus.balance) && dp.focus.balance > 0) {
      const d = Math.min(left, dp.focus.balance);
      steps.push({ n: 3, text: `Extra payment: ${dp.focus.name} (${dp.focus.apr}% APR)`, amount: r2(d) }); left = r2(left - d);
    } else if (dp.missingApr.length) {
      steps.push({ n: 3, text: 'High-interest debt: add missing APRs first', amount: null });
      return { ok: true, steps, left };
    }
    if (left > 0) { steps.push({ n: 4, text: 'Long-term savings or investing', amount: left }); left = 0; }
    return { ok: true, steps, left };
  }

  /* ---------- progress ---------- */
  function goalProgress(g) {
    if (!isNum(g.target) || !isNum(g.current) || g.target <= 0) return null;
    if (g.kind === 'debt') { // target = starting balance, current = balance now
      const paid = g.target - g.current; return Math.max(0, Math.min(1, paid / g.target));
    }
    return Math.max(0, Math.min(1, g.current / g.target));
  }
  function daysOnPlan(state) { return state.checkins.filter(c => c.followed === 'yes').length; }

  /* ---------- next action ---------- */
  function nextAction(state, today, nowMs) {
    const hour = hourInTZ(nowMs);
    const ui = state.ui || {};
    const RESUME = { buy: 'Finish checking your purchase.', checkin: 'Finish your check-in.' };
    if (ui.wiz && RESUME[ui.wiz.id] && (ui.wiz.step > 0 || ui.wiz.summary)) return { text: RESUME[ui.wiz.id], go: 'resume', color: ui.wiz.id === 'buy' ? 'yellow' : 'purple' };
    const reset = resetInfo(state, today);
    if (reset.status === 'not-set') return { text: 'Confirm your reset start date.', go: 'reset', color: 'purple' };
    const bills = state.bills.filter(b => b.status !== 'paid' && b.status !== 'scheduled' && isDate(b.dueDate))
      .sort((a, b) => a.dueDate < b.dueDate ? -1 : 1);
    const overdue = bills.find(b => b.dueDate < today);
    if (overdue) return { text: `Check if ${overdue.name} was paid.`, go: 'bill', id: overdue.id, color: 'blue' };
    const soon = bills.find(b => daysBetween(today, b.dueDate) <= 1);
    if (soon) return { text: `Check the bill due ${soon.dueDate === today ? 'today' : 'tomorrow'}: ${soon.name}.`, go: 'bill', id: soon.id, color: 'blue' };
    const setup = state.accounts.find(a => a.needsSetup);
    if (setup) return { text: `New account found: ${setup.name}. Check it.`, go: 'acctSetup', id: setup.id, color: 'blue' };
    const rev = reviewItems(state, today);
    if (rev.length) return { text: `Review ${rev.length} new bank item${rev.length === 1 ? '' : 's'}.`, go: 'review', color: 'yellow' };
    const doneToday = state.checkins.some(c => c.date === today);
    if (!doneToday && hour >= 17) return { text: 'Complete your check-in.', go: 'checkin', color: 'purple' };
    const pic = moneyPicture(state, today);
    if (pic.missing.length) { const m = pic.missing[0]; return { text: m.text, go: m.go, id: m.id, color: 'yellow' }; }
    if (!reset.strict) {
      const ready = state.wait.find(w => waitView(w, state, today, nowMs).ready);
      if (ready && weekdayInTZ(nowMs) === 6) return { text: 'Review this purchase.', go: 'weekly', color: 'yellow' };
    }
    const ws = weekStart(today);
    if (state.settings.weeklyReview && weekdayInTZ(nowMs) === 6 && !state.weekly.some(w => w.date >= ws)) return { text: 'Do your weekly money check.', go: 'weekly', color: 'purple' };
    if (!doneToday) return { text: 'Complete your check-in tonight.', go: 'checkin', color: 'purple' };
    return { text: 'Done for today.', go: null, color: 'green', done: true };
  }

  return {
    TZ, dateInTZ, hourInTZ, weekdayInTZ, addDays, addMonths, daysBetween, isDate, weekStart,
    isNum, r2, sum, parseMoney, money, blankState,
    resetInfo, isSpendable, balanceStatus, whyNotSpendable, SPEND_TYPES, DEBT_TYPES,
    billView, markBillPaid, advanceDue, moneyPicture, billFunding,
    ESSENTIAL, OPTIONAL, NEED_LABEL, checkPurchase, waitView, emergencyTotal,
    mergeImport, applyFeed, matchTransfers, reviewItems, guessType, spentTotal, earnedTotal, incomeKindLabel, EARNED,
    debtPlan, planPayment, goalProgress, daysOnPlan, nextAction, dailyGoals, weeklyGoals
  };
})();
if (typeof module !== 'undefined') module.exports = KMR;
