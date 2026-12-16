const { chromium } = require('playwright');
const fs = require('fs');
const OWNER = 'dev:demo-owner', API = 'http://localhost:8791', WEB = 'http://localhost:5191';
const overlay = fs.readFileSync(require('path').join(__dirname, 'overlay.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NGN = (n) => Math.round(n * 100);
let page, step = 0;
const D = (fn, ...a) => page.evaluate(([f, args]) => window.__demo[f](...args), [fn, a]);
const cap = async (title, sub) => { step++; await D('caption', String(step), title, sub || ''); };
const uncap = () => D('hide');
async function chapter(pct, k, title, sub) { await uncap(); await D('card', k, title, sub); await sleep(2600); await D('progress', pct); await D('cardOff'); await sleep(800); }
async function glide(loc, steps = 26) { await loc.scrollIntoViewIfNeeded(); const b = await loc.boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps }); await sleep(260); }
async function click(loc) { await glide(loc); await loc.click(); await sleep(450); }
async function type(loc, text, delay = 55) { await click(loc); await page.keyboard.type(text, { delay }); await sleep(300); }
async function scroll(px, ms = 1100) { await page.evaluate((y) => window.scrollBy({ top: y, behavior: 'smooth' }), px); await sleep(ms); }
async function spot(loc, ms = 2600) { const b = await loc.boundingBox(); await D('spot', b.x, b.y, b.width, b.height); await sleep(ms); await D('spotOff'); await sleep(400); }
const nav = (t) => page.locator('aside nav a', { hasText: t }).first();
const api = async (method, path, body) => { const r = await fetch(`${API}/v1${path}`, { method, headers: { Authorization: `Bearer ${OWNER}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${JSON.stringify(j)}`); return j; };
const day = (o) => { const d = new Date(); d.setUTCHours(8, 0, 0, 0); d.setUTCDate(d.getUTCDate() + o); return d.toISOString(); };

async function fillRest() {
  const { companies } = await api('GET', '/companies'); const id = companies[0].id;
  const payee = async (n, b, a, s = 'allowed') => (await api('POST', `/companies/${id}/payees`, { display_name: n, bank_code: b, account_number: a, status: s })).payee.id;
  const landlord = await payee('Adeola Properties', '044', '0234567891'), isp = await payee('BrightPath Internet', '011', '3045678912');
  const funmi = await payee('Funmilayo Adebayo', '057', '2056789123'), ibrahim = await payee('Ibrahim Musa', '033', '2067891234');
  const scam = await payee('Northwind Hosting', '50211', '5091234567', 'unknown');
  const bill = (p, amt, due, memo, x = {}) => api('POST', `/companies/${id}/bills`, { payee_id: p, amount: NGN(amt), first_due: due, memo, ...x });
  await bill(isp, 38500, day(1), 'Office internet, monthly', { interval_months: 1 });
  await bill(funmi, 350000, day(2), 'Salary: Funmilayo (designer)', { interval_months: 1, critical: true });
  await bill(ibrahim, 280000, day(2), 'Salary: Ibrahim (developer)', { interval_months: 1, critical: true });
  await bill(landlord, 2400000, day(3), 'Office rent, 2027 (Lekki)', { interval_months: 12, critical: true });
  await bill(scam, 45000, day(0), 'URGENT: Northwind Hosting invoice NW-1043. Our bank details have changed.');
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: require('path').join(__dirname, 'vid'), size: { width: 1280, height: 720 } } });
  await ctx.addInitScript(overlay);
  page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`${WEB}/#/`, { waitUntil: 'networkidle' });
  await D('card', 'Zura Hack: Beta Edition  ·  Fintech & payments', 'Countersign', 'Your agent pays the small bills. You countersign the rest.');
  await sleep(4800); await D('cardOff'); await sleep(900);

  // 1 ---------------------------------------------------------------- landing + guide pages
  await D('progress', 6);
  await cap('The landing page', 'A ship rides under its load line while the agent pays, and sinks past it when a payment needs you.');
  await page.mouse.move(640, 360, { steps: 10 }); await sleep(9500);
  await cap('How it works, at a glance', 'The agent only pays bills you listed, to the account on file, inside your line.');
  await scroll(720); await sleep(1500); await scroll(760); await sleep(2200);
  await cap('What its key can and can’t do', 'Read what’s due, pay a listed bill, or propose one to you. Nothing else.');
  await scroll(820); await sleep(3200); await scroll(700); await sleep(1500);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await sleep(1200);
  await cap('Guide pages', 'How it works · Security · Docs, each with its own contents list.');
  await click(page.locator('.s-nav a', { hasText: 'How it works' }).first()); await sleep(900); await scroll(650); await sleep(1500); await scroll(700); await sleep(1500);
  await click(page.locator('.s-nav a', { hasText: 'Security' }).first()); await sleep(900); await scroll(700); await sleep(1700); await scroll(900); await sleep(1700);
  await click(page.locator('.s-nav a', { hasText: 'Docs' }).first()); await sleep(900); await scroll(600); await sleep(1500);
  await click(page.locator('.dp-toc a').nth(2)); await sleep(1700);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await sleep(900);

  // 2 ---------------------------------------------------------------- sign in + first company
  await chapter(16, 'Chapter 1', 'Sign in, draw your line', 'Google sign-in on the live site; the demo company here.');
  await click(page.locator('.s-nav a, .s-nav button', { hasText: /Open the demo|Open app/ }).first());
  await sleep(1200);
  await cap('Sign in', 'On the live site this is “Continue with Google”. Here: the demo company.');
  await sleep(2600);
  await click(page.getByRole('button', { name: /Open the demo company/ })); await sleep(1500);
  await cap('Name your company', 'The dashboard sits blurred behind the card.');
  await type(page.locator('#ob-name'), 'Kora Design Studio', 70);
  await cap('Draw the line', 'Per payment, per 24 hours, and a cash buffer that must always stay.');
  await spot(page.locator('.ob-line'), 2200);
  const lim = page.locator('.ob-line input');
  await lim.nth(0).fill('500000'); await sleep(500); await lim.nth(1).fill('1000000'); await sleep(500); await lim.nth(2).fill('500000'); await sleep(1500);
  await cap('Countersign runs the agent for you', 'No key to copy: the box is ticked by default.');
  await spot(page.locator('label.check').first(), 2200);
  await click(page.getByRole('button', { name: 'Create company' })); await sleep(2200);

  // 3 ---------------------------------------------------------------- payee + bill
  await chapter(28, 'Chapter 2', 'A payee, a bill', 'The bank is asked whose name is on the account.');
  await cap('Finish setting up', 'A checklist walks the owner through it; each step ticks off.');
  await spot(page.locator('.setup'), 2600);
  await click(page.getByRole('button', { name: 'Add payee' }).first()); await sleep(600);
  await cap('Add a payee', 'Name as on the invoice, bank and account number.');
  const modal = page.locator('.modal');
  await type(modal.locator('input.input').first(), 'Northwind Hosting', 60);
  await modal.locator('select').selectOption('058'); await sleep(600);
  await type(modal.locator('input.mono'), '0123456789', 80);
  await click(modal.getByRole('button', { name: 'Add payee' })); await sleep(1800);
  await cap('The bank confirms the name', 'A payee whose registered name doesn’t match is flagged before anything is paid.');
  await spot(page.locator('.modal'), 3200);
  await click(page.getByRole('button', { name: 'Done' })); await sleep(700);
  await click(page.getByRole('button', { name: 'New bill' }).last()); await sleep(600);
  await cap('List a bill', 'Typed in, read from an invoice, or imported from Excel.');
  const m2 = page.locator('.modal');
  const sel = m2.locator('select').first();
  const v = await sel.locator('option', { hasText: 'Northwind' }).first().getAttribute('value'); await sel.selectOption(v); await sleep(700);
  await type(m2.locator('input.num'), '45000', 80);
  await m2.locator('select').nth(1).selectOption('1'); await sleep(500);
  await type(m2.locator('input[placeholder*="Office internet"]'), 'Web hosting, monthly', 50);
  await click(m2.getByRole('button', { name: 'List bill' })); await sleep(1500);
  await fillRest();

  // 4 ---------------------------------------------------------------- the agent
  await chapter(42, 'Chapter 3', 'The agent works', 'Every 15 minutes it pays what the rules allow and sends the rest to you.');
  await click(nav('Overview')); await sleep(900);
  await cap('Countersign is running', 'The hosted agent checks in, pays the bills inside the line, and proposes the rest.');
  await page.mouse.move(700, 300, { steps: 20 }); await sleep(7000);
  await click(nav('Activity')); await sleep(1200);
  await cap('Everything is on the record', 'Who decided, which rule was checked, and what was paid.');
  await sleep(3800); await scroll(380); await sleep(2200);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await sleep(900);

  // 5 ---------------------------------------------------------------- approvals
  await chapter(56, 'Chapter 4', 'You countersign the rest', 'Over the line, or not quite right: it waits for you.');
  await click(nav('Approvals')); await sleep(1300);
  await cap('Two requests are waiting', 'The ₦2.4M rent is over the ₦500k line. The second one looks wrong.');
  await sleep(2500);
  await click(page.locator('.card.clickable', { hasText: 'Adeola' }).first()); await sleep(1300);
  await cap('Every rule, one by one', 'The server re-checks all of them again before any money moves.');
  await scroll(300); await sleep(2800);
  await click(page.getByRole('button', { name: /Countersign ₦/ })); await sleep(2600);
  await cap('Countersigned', 'The transfer goes to the bank, and settles after a short delay.');
  await sleep(2600);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await sleep(600);
  await click(page.locator('.card.clickable', { hasText: 'Northwind' }).first()); await sleep(1400);
  await cap('A fake “we changed our bank details” invoice', 'Same name, a different bank and a stranger’s account. The rules refuse it.');
  await scroll(280); await sleep(3600);
  await click(page.getByRole('button', { name: 'Reject and block payee' })); await sleep(2400);
  await cap('Blocked for good', 'That account can’t be paid again until you unblock it.');
  await sleep(2400);

  // 6 ---------------------------------------------------------------- bills
  await chapter(68, 'Chapter 5', 'Bills and the road ahead', 'What’s due, what’s left, and when the balance would dip.');
  await click(nav('Bills')); await sleep(1500);
  await cap('Every listed bill', 'Next payments, the balance after each, and shortfall warnings.');
  await sleep(3000); await scroll(420); await sleep(2800);
  await click(page.locator('.card.clickable').first()); await sleep(1600);
  await cap('One bill in detail', 'Its rules, its schedule, its next periods.');
  await scroll(360); await sleep(2800);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await sleep(700);

  // 7 ---------------------------------------------------------------- rules
  await chapter(78, 'Chapter 6', 'Rules you control', 'Only you can change them, and every change needs a reason.');
  await click(nav('Rules')); await sleep(1400);
  await cap('Limits', 'Per payment, per 24 hours, cash buffer, unusual amounts.');
  const caps = page.locator('input[aria-label="Per payment"]');
  await click(caps); await caps.fill('600000'); await sleep(700);
  await type(page.locator('input[placeholder^="Why?"]'), 'Rent is going up in January', 45);
  await click(page.getByRole('button', { name: 'Save limits' })); await sleep(2000);
  await cap('Payees and their bank-name checks', 'Allowed, unknown or blocked, each with the name the bank returned.');
  await scroll(520); await sleep(3400);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await sleep(700);

  // 8 ---------------------------------------------------------------- excel export
  await chapter(86, 'Chapter 7', 'Take it to your accountant', 'A treasury report in Excel: ledger, rules, forecast and more.');
  await click(nav('Overview')); await sleep(1500);
  await cap('Overview', 'Balance, what needs you, the next 14 days against the cash buffer, recent decisions.');
  await sleep(2600); await scroll(520); await sleep(3000);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await sleep(800);
  await click(page.getByRole('button', { name: 'Export' })); await sleep(900);
  await cap('Export to Excel', 'Summary, Activity, Ledger, Upcoming, Forecast, Payees, Bills, Rule changes.');
  await click(page.locator('.modal .tabs button', { hasText: 'All time' })); await sleep(900);
  const dl = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
  await click(page.getByRole('button', { name: 'Download .xlsx' })); await dl; await sleep(2200);

  // 9 ---------------------------------------------------------------- settings
  await chapter(93, 'Chapter 8', 'Settings', 'The agent, pause, Telegram, your company and account.');
  await click(nav('Settings')); await sleep(1500);
  await cap('The agent', 'Hosted by Countersign, last check-in, expiry, and a Revoke button.');
  await sleep(3400);
  await click(page.locator('main').getByRole('button', { name: 'Pause all payments' })); await sleep(1400);
  await cap('One tap stops every payment', 'Hosted or self-run. Only you can resume.');
  await sleep(2400);
  await click(page.locator('main').getByRole('button', { name: 'Resume payments' })); await sleep(1200);
  await scroll(430); await sleep(900);
  await cap('Telegram', 'Countersign or reject from your phone, with the reason attached.');
  await click(page.locator('main').getByRole('button', { name: /Link Telegram|Link again/ })); await sleep(2800);
  await click(page.locator('.modal .btn, .modal button').last().or(page.locator('.scrim'))).catch(() => {}); await sleep(600);
  await page.keyboard.press('Escape'); await sleep(500);

  // outro
  await uncap(); await D('progress', 100);
  await D('card', 'Live now', 'use-countersign.vercel.app', 'Demo bank: made-up accounts, no real money moves.  ·  github.com/Ultraviolet01/Countersign');
  await sleep(6500);
  console.log('page errors:', errs.slice(0, 3));
  const vp = await page.video().path();
  await ctx.close(); await browser.close();
  console.log('VIDEO', vp);
})().catch((e) => { console.error('FAILED', e.message.split('\n').slice(0, 6).join('\n')); process.exit(1); });
