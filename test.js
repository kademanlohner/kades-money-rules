const K = require('./public/engine.js');
let pass = 0, fail = 0;
function t(name, cond, info) { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, info !== undefined ? JSON.stringify(info) : ''); } }

const today = '2026-12-06';
const now = Date.parse('2026-12-06T21:00:00Z'); // 1pm LA
function base() {
  const s = K.blankState();
  s.reset.startDate = '2026-12-01';
  s.accounts = [
    { id: 'chk', name: 'Chase checking', type: 'checking', owner: 'personal', balance: 1500, balanceDate: today },
    { id: 'kid', name: "Poppy's savings", type: 'savings', owner: 'child', balance: 900, balanceDate: today },
    { id: 'biz', name: 'Business checking', type: 'checking', owner: 'business', balance: 3000, balanceDate: today },
    { id: 'lock', name: 'Credit builder savings', type: 'savings', owner: 'personal', locked: true, balance: 500, balanceDate: today },
    { id: 'cc', name: 'Capital One card', type: 'credit', owner: 'personal', balance: 1200, balanceDate: today, apr: 29.9, limit: 3000 },
    { id: 'rh', name: 'Robinhood', type: 'brokerage', owner: 'personal', balance: 400, balanceDate: today }
  ];
  s.bills = [{ id: 'rent', name: 'Rent', amount: 800, dueDate: '2026-12-10', status: 'unpaid', repeat: 'monthly' }];
  s.reserves = [
    { id: 'em', name: 'Emergency', kind: 'emergency', amount: 200, accountId: 'chk' },
    { id: 'tax', name: 'Tax set-aside', kind: 'tax', amount: 150, accountId: 'chk' },
    { id: 'job', name: 'Job materials', kind: 'job', amount: 100, accountId: 'chk' }
  ];
  s.income = { nextDate: '2026-12-13', nextAmount: 1400, dependable: true };
  s.essentials = { perWeek: 140 };
  return s;
}

// 1. Unknown-age balance -> check balance, no allowance
{
  const s = base(); s.accounts[0].balanceDate = null;
  const pic = K.moneyPicture(s, today);
  t('unknown-age balance -> Needs checking', K.balanceStatus(s.accounts[0], today) === 'Needs checking');
  t('unknown-age balance -> no free number', pic.status === 'unknown' && pic.free === null, pic);
  t('unknown-age balance -> "Check your balance"', /Check your balance/.test(pic.missing[0].text), pic.missing);
  const r = K.checkPurchase({ need: 'groceries', cost: 40, source: 'essentials' }, s, today, now);
  t('unknown balance -> groceries yellow, not green', r.color === 'yellow' && /current balance/.test(r.reason), r);
  const s2 = base(); s2.accounts[0].balance = null;
  t('missing balance -> Unavailable, never zero', K.balanceStatus(s2.accounts[0], today) === 'Unavailable' && K.moneyPicture(s2, today).cash === null);
  const s3 = base(); s3.accounts[0].balanceDate = '2026-12-02';
  t('stale balance (4 days) -> Needs checking', K.balanceStatus(s3.accounts[0], today) === 'Needs checking');
}
// 2. Medicine during reset stays accessible
{
  const s = base();
  const r = K.checkPurchase({ need: 'medicine', cost: 25, source: 'essentials', urgent: true }, s, today, now);
  t('medicine during reset -> green', r.color === 'green' && r.necessity === 'Necessary', r);
  const s2 = base(); s2.accounts[0].balance = null;
  const r2 = K.checkPurchase({ need: 'medicine', cost: 25, source: 'essentials', urgent: true }, s2, today, now);
  t('medicine with unknown cash -> yellow (record need), not red', r2.color === 'yellow' && r2.necessity === 'Necessary', r2);
  const r3 = K.checkPurchase({ need: 'medicine', cost: 150, source: 'emergency', urgent: true }, s, today, now);
  t('urgent medicine from emergency savings -> green', r3.color === 'green', r3);
  const s4 = base(); s4.accounts[0].balance = 900; // 900-800-140-450 = shortfall
  const r4 = K.checkPurchase({ need: 'medicine', cost: 25, source: 'essentials', urgent: true }, s4, today, now);
  t('medicine with shortfall -> yellow with shortfall shown', r4.color === 'yellow' && r4.shortfall > 0, r4);
}
// 3. Discounted collectible -> WAIT
{
  const s = base();
  const r = K.checkPurchase({ need: 'cards', cost: 60, why: 'Great deal, 40% off, can resell for profit', source: 'spare' }, s, today, now);
  t('discounted collectible -> red WAIT', r.color === 'red' && /WAIT/.test(r.title) && /deal/.test(r.reason), r);
  const r2 = K.checkPurchase({ need: 'trade-new', cost: 500, source: 'spare' }, s, today, now);
  t('new speculative deposit during reset -> red', r2.color === 'red');
  const r3 = K.checkPurchase({ need: 'gift', cost: 30, source: 'borrow' }, s, today, now);
  t('BNPL/borrow for wants -> red', r3.color === 'red' && /borrowing/i.test(r3.reason));
  const r4 = K.checkPurchase({ need: 'trade-manage' }, s, today, now);
  t('managing existing trade kept separate', r4.color === 'yellow' && r4.necessity === 'Not a purchase');
  const r5 = K.checkPurchase({ need: 'job', jobName: '', cost: 80, source: 'spare' }, s, today, now);
  t('job item with no confirmed job -> red', r5.color === 'red', r5);
  const r6 = K.checkPurchase({ need: 'job', jobName: 'Smith reroof', jobConfirmed: 'yes', jobFunded: 'not-sure', cost: 80 }, s, today, now);
  t('confirmed job, funding unsure -> yellow', r6.color === 'yellow');
  const r7 = K.checkPurchase({ need: 'job', jobName: 'Smith reroof', jobConfirmed: 'yes', jobFunded: 'yes', cost: 80, source: 'spare' }, s, today, now);
  t('confirmed funded job -> green', r7.color === 'green');
}
// 4. 72 hours does not approve unfunded purchase
{
  const s = base(); s.reset.startDate = '2026-10-01'; // reset done
  const added = now - 80 * 36e5;
  s.wait = [{ id: 'w1', item: 'Booster box', price: 140, addedAt: added, status: 'waiting' }];
  let r = K.checkPurchase({ need: 'cards', cost: 140, waitId: 'w1', source: 'allowance' }, s, today, now);
  t('72h passed, not reviewed -> not green', r.color !== 'green', r);
  t('timer alone never approves (wait view)', K.waitView(s.wait[0], s, today, now).label === 'Ready for weekly review.');
  s.wait[0].reviewedAt = now - 36e5;
  r = K.checkPurchase({ need: 'cards', cost: 140, waitId: 'w1', source: 'allowance' }, s, today, now);
  t('72h + reviewed but no allowance -> not green', r.color !== 'green', r);
  s.allowance = { amount: 50, fundedOn: today };
  r = K.checkPurchase({ need: 'cards', cost: 140, waitId: 'w1', source: 'allowance' }, s, today, now);
  t('allowance too small -> red', r.color === 'red', r);
  r = K.checkPurchase({ need: 'cards', cost: 140, waitId: 'w1', source: 'spare' }, s, today, now);
  t('after reset, bill/spare money cannot pay for wants', r.color === 'red', r);
  s.allowance = { amount: 200, fundedOn: today };
  r = K.checkPurchase({ need: 'cards', cost: 140, waitId: 'w1', source: 'allowance' }, s, today, now);
  t('all four conditions met -> green', r.color === 'green', r);
  const s2 = base(); s2.reset.startDate = '2026-10-01';
  s2.wait = [{ id: 'w2', item: 'Slab', price: 90, addedAt: now - 10 * 36e5, status: 'waiting' }];
  r = K.checkPurchase({ need: 'cards', cost: 90, waitId: 'w2', source: 'allowance' }, s2, today, now);
  t('under 72h -> red with hours left', r.color === 'red' && /62 hours left/.test(r.reason), r);
}
// 5. Card purchase + card payment not double counted
{
  const tx = [
    { id: 'a', date: '2026-12-02', amount: 100, desc: 'Grocery Outlet', accountId: 'cc', kind: 'purchase', status: 'posted' },
    { id: 'b', date: '2026-12-05', amount: 100, desc: 'Capital One payment', accountId: 'chk', kind: 'card-payment', status: 'posted' }
  ];
  t('purchase + card repayment counted once', K.spentTotal(tx) === 100, K.spentTotal(tx));
}
// 6. Transfers and cash advances are not earned income
{
  const tx = [
    { date: '2026-12-01', amount: 1400, kind: 'income' },
    { date: '2026-12-02', amount: 500, kind: 'transfer' },
    { date: '2026-12-03', amount: 300, kind: 'cash-advance' },
    { date: '2026-12-03', amount: 250, kind: 'investment-sale' },
    { date: '2026-12-04', amount: 2000, kind: 'contract' }
  ];
  t('only earned pay + contract counted as earned', K.earnedTotal(tx) === 3400, K.earnedTotal(tx));
  const p = K.planPayment(base(), today, 300, 'cash-advance');
  t('cash advance gets no spending job', p.ok === false);
}
// 7. Reimport does not duplicate
{
  const batch = [
    { date: '2026-12-02', amount: 4.5, desc: 'Coffee', accountId: 'chk', kind: 'purchase', status: 'posted' },
    { date: '2026-12-02', amount: 4.5, desc: 'Coffee', accountId: 'chk', kind: 'purchase', status: 'posted' },
    { date: '2026-12-03', amount: 60, desc: 'Fred Meyer', accountId: 'chk', kind: 'purchase', status: 'posted' }
  ];
  const a = K.mergeImport([], batch);
  t('first import keeps two identical same-day coffees', a.added === 3, a);
  const b = K.mergeImport(a.list, batch);
  t('reimport adds nothing', b.added === 0 && b.skipped === 3 && b.list.length === 3, b);
}
// 8. Refunds and pending->posted
{
  let m = K.mergeImport([], [{ date: '2026-12-01', amount: 52.1, desc: 'TARGET 1234', accountId: 'chk', kind: 'purchase', status: 'pending' }]);
  m.list[0].purpose = 'essential';
  m = K.mergeImport(m.list, [{ date: '2026-12-03', amount: 52.1, desc: 'TARGET 1234 VANCOUVER', accountId: 'chk', kind: 'purchase', status: 'posted' }]);
  t('pending replaced by posted (no double)', m.list.length === 1 && m.list[0].status === 'posted' && m.replaced === 1, m);
  t('correction kept through pending->posted', m.list[0].purpose === 'essential');
  const m2 = K.mergeImport(m.list, [{ date: '2026-12-01', amount: 52.1, desc: 'TARGET 1234', accountId: 'chk', kind: 'purchase', status: 'pending' }]);
  t('late pending after posted is skipped', m2.list.length === 1, m2);
  const tx = [...m.list, { date: '2026-12-04', amount: 20, desc: 'TARGET refund', accountId: 'chk', kind: 'refund', status: 'posted' }];
  t('refund reduces spending', K.spentTotal(tx) === 32.1, K.spentTotal(tx));
}
// 9. Reserved job, tax, children's money excluded
{
  const s = base();
  const pic = K.moneyPicture(s, today);
  // cash = 1500 only (child, business, locked, credit, brokerage excluded)
  t('only personal spendable cash counted', pic.cash === 1500, pic.cash);
  // free = 1500 - 800 rent - 140 essentials(7 days) - 450 reserves = 110
  t('reserves (job/tax/emergency) excluded from free money', pic.free === 110, pic);
  t('credit limit never counted', !K.isSpendable(s.accounts.find(a => a.id === 'cc')));
  t('child money never counted', !K.isSpendable(s.accounts.find(a => a.id === 'kid')));
  const s2 = base(); s2.bills.push({ id: 'el', name: 'Electric', amount: null, dueDate: '2026-12-11', status: 'unpaid' });
  const p2 = K.moneyPicture(s2, today);
  t('unknown bill amount -> no free number', p2.free === null && p2.missing.some(x => /Electric/.test(x.text)), p2.missing);
  const s3 = base(); s3.income.nextDate = null;
  t('no payday -> no free number', K.moneyPicture(s3, today).free === null);
}
// 10. Missed check-in does not erase progress
{
  const s = base();
  s.checkins = [{ date: '2026-12-01', followed: 'yes' }, { date: '2026-12-02', followed: 'yes' }, { date: '2026-12-05', followed: 'yes' }];
  t('days on plan counts total, gaps do not reset', K.daysOnPlan(s) === 3);
  const na = K.nextAction(s, today, now);
  t('missed day -> one calm next action, not a penalty', typeof na.text === 'string' && !/fail|missed/i.test(na.text), na);
}
// 11. Reset dates
{
  const s = base(); s.reset.startDate = '2026-12-06';
  const r = K.resetInfo(s, today);
  t('30-day reset end date computed', r.end === '2027-01-04' && r.day === 1, r);
  s.rules.resetDays = 14;
  t('reset length configurable', K.resetInfo(s, today).end === '2026-12-19');
  const s2 = base(); s2.reset.startDate = null;
  t('no start date -> strict until confirmed', K.resetInfo(s2, today).strict === true);
}
// 12. Bills
{
  const b = { id: 'x', name: 'Phone', amount: 60, dueDate: '2026-12-01', status: 'unpaid', repeat: 'monthly' };
  t('past due alone -> Needs checking, not "unpaid"', K.billView(b, today).label === 'Needs checking');
  const p = K.markBillPaid({ ...b, dueDate: '2026-01-31' }, today);
  t('monthly bill advances (Jan 31 -> Feb 28)', p.dueDate === '2026-02-28' && p.status === 'unpaid', p);
  const s = base();
  const f = K.billFunding(s, today);
  t('rent covered when cash is verified', f.rent === 'Covered', f);
  const s2 = base(); s2.accounts[0].balance = 1000;
  t('rent short shows exact shortfall', K.billFunding(s2, today).rent === 'Short $250', K.billFunding(s2, today));
}
// 13. Money parsing (voice)
{
  t('parse "$1,234.50"', K.parseMoney('$1,234.50') === 1234.5);
  t('parse "forty five dollars"', K.parseMoney('forty five dollars') === 45);
  t('parse "12 dollars and 30 cents"', K.parseMoney('12 dollars and 30 cents') === 12.3);
  t('parse garbage -> null (never zero)', K.parseMoney('banana') === null && K.parseMoney('') === null);
}
// 14. DST: LA date near midnight
{
  t('LA date at 07:30 UTC is previous day', K.dateInTZ(Date.parse('2026-12-07T07:30:00Z')) === '2026-12-06');
  t('LA date after DST spring-forward', K.dateInTZ(Date.parse('2027-03-14T10:30:00Z')) === '2027-03-14');
}
// 15. Payday routine
{
  const s = base(); s.goals = [{ id: 'g', name: 'Emergency savings', kind: 'emergency', target: 1000, current: 200 }];
  const p = K.planPayment(s, today, 1400, 'income');
  t('payday plan: protect -> cushion -> highest APR', p.ok && p.steps[1].amount === 800 && /Capital One/.test(p.steps[2].text), p);
  const c = K.planPayment(s, today, 2000, 'contract', {});
  t('contract money needs job costs + tax first', c.ok === false);
}

// 16. Connected bank feed
{
  const s = K.blankState(); s.reset.startDate = '2026-12-01';
  const T = d => Date.parse(d + 'T20:00:00Z') / 1000;
  const feed = { lastSuccess: now, accounts: [
    { id: 'c1', org: 'Chase', name: 'Total Checking', balance: '1500.00', available: '1450.00', balanceDate: T('2026-12-06') },
    { id: 'cc1', org: 'Capital One', name: 'Quicksilver Credit Card', balance: '-1200.50', balanceDate: T('2026-12-06') },
    { id: 'k1', org: 'Chase', name: 'Kids Savings', balance: '900', balanceDate: T('2026-12-06') }
  ], txns: [
    { acct: 'c1', id: 'x1', posted: 0, transactedAt: T('2026-12-05'), amount: '-52.10', description: 'TARGET 1234', pending: true },
    { acct: 'cc1', id: 'y1', posted: T('2026-12-04'), amount: '-100.00', description: 'GROCERY OUTLET' },
    { acct: 'c1', id: 'x2', posted: T('2026-12-05'), amount: '-100.00', description: 'CAPITAL ONE ONLINE PMT' },
    { acct: 'cc1', id: 'y2', posted: T('2026-12-06'), amount: '100.00', description: 'PAYMENT THANK YOU' },
    { acct: 'c1', id: 'x3', posted: T('2026-12-03'), amount: '1400.00', description: 'ACME PAYROLL' }
  ] };
  let r = K.applyFeed(s, feed);
  t('feed creates 3 accounts needing setup', r.newAccounts === 3 && s.accounts.every(a => a.needsSetup), r);
  const chk = s.accounts.find(a => a.link === 'sf:c1'), cc = s.accounts.find(a => a.link === 'sf:cc1');
  t('checking uses available balance (no double pending)', chk.balance === 1450 && chk.balanceDate === '2026-12-06', chk);
  t('credit card balance stored as amount owed', cc.type === 'credit' && cc.balance === 1200.5, cc);
  t('card payment matched (not spending), payroll not auto-income', s.txns.find(x => x.desc.startsWith('CAPITAL')).kind === 'card-payment' && s.txns.find(x => x.desc === 'ACME PAYROLL').kind === 'unclassified', s.txns);
  t('spending counts card purchase once', K.spentTotal(s.txns) === 152.1, K.spentTotal(s.txns));
  t('unclassified money in is not earned income', K.earnedTotal(s.txns) === 0);
  const n1 = s.txns.length;
  r = K.applyFeed(s, feed);
  t('re-applying same feed adds nothing', s.txns.length === n1 && r.added === 0 && r.updated === 0 && r.newAccounts === 0, r);
  s.txns.find(x => x.desc === 'TARGET 1234').purpose = 'essential';
  const feed2 = JSON.parse(JSON.stringify(feed)); feed2.txns[0] = { acct: 'c1', id: 'x1', posted: T('2026-12-06'), amount: '-52.10', description: 'TARGET 1234', pending: false };
  K.applyFeed(s, feed2);
  const tg = s.txns.filter(x => x.desc === 'TARGET 1234');
  t('pending -> posted same id updates, keeps my label', tg.length === 1 && tg[0].status === 'posted' && tg[0].purpose === 'essential', tg);
  const feed3 = JSON.parse(JSON.stringify(feed2)); feed3.txns.push({ acct: 'c1', id: 'x9', posted: 0, transactedAt: T('2026-12-06'), amount: '-9.99', description: 'CARD SHOP', pending: true });
  K.applyFeed(s, feed3); feed3.txns[5].removed = true; r = K.applyFeed(s, feed3);
  t('removed pending item is reconciled away', !s.txns.some(x => x.desc === 'CARD SHOP') && r.removed === 1, r);
  const kid = s.accounts.find(a => a.link === 'sf:k1'); kid.owner = 'child'; kid.needsSetup = false;
  t('child account from bank never spendable', !K.isSpendable(kid));
  t('review list shows unknown purchases + money in', K.reviewItems(s, '2026-12-06').length === 2, K.reviewItems(s, '2026-12-06'));
  const s2 = K.blankState(); s2.reset.startDate = '2026-12-01'; K.applyFeed(s2, feed);
  t('next action asks to check new account', /New account found/.test(K.nextAction(s2, '2026-12-06', now).text));
}

// 17. Daily and weekly goals
{
  const s = K.blankState(); s.reset.startDate = '2026-12-06'; s.essentials.perWeek = 150;
  let d = K.dailyGoals(s, '2026-12-07');
  t('daily goals start open, nothing marked missed', d.goals.find(g => g.id === 'nowants').state === 'open' && d.goals.find(g => g.id === 'checkin').state === 'open', d);
  s.checkins.push({ date: '2026-12-07', followed: 'yes' });
  d = K.dailyGoals(s, '2026-12-07');
  t('check-in "yes" completes no-wants + check-in', d.goals.find(g => g.id === 'nowants').state === 'done' && d.goals.find(g => g.id === 'checkin').state === 'done');
  s.txns.push({ date: '2026-12-07', amount: 20, kind: 'purchase', purpose: 'optional' });
  d = K.dailyGoals(s, '2026-12-07');
  t('optional purchase marks today missed (recorded, kind wording)', d.goals.find(g => g.id === 'nowants').state === 'missed' && /new day/.test(d.goals.find(g => g.id === 'nowants').note));
  s.txns.push({ date: '2026-12-07', amount: 60, kind: 'purchase', purpose: 'essential' });
  const w = K.weeklyGoals(s, '2026-12-07');
  t('weekly: essentials within amount', w.goals.find(g => g.id === 'essentials').state === 'done' && w.goals.find(g => g.id === 'essentials').note === '$60 of $150', w.goals);
  t('weekly: optional $ shown during reset', w.goals.find(g => g.id === 'optional').state === 'missed');
  t('weekly: check-ins counted from reset start (not before)', w.goals.find(g => g.id === 'checkins').note === '1 of 2 days so far', w.goals.find(g => g.id === 'checkins'));
  const s3 = K.blankState(); s3.reset.startDate = '2026-12-07';
  t('weekly: days before the reset are not counted', K.weeklyGoals(s3, '2026-12-07').goals.find(g => g.id === 'checkins').note === '0 of 1 days so far');
  const s2 = K.blankState(); s2.reset.startDate = '2026-12-06';
  t('weekly: missing essentials amount asks to set it, never assumes', K.weeklyGoals(s2, '2026-12-07').goals.find(g => g.id === 'essentials').state === 'open');
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
