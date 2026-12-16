const { chromium } = require('playwright');
const fs = require('fs');
const overlay = fs.readFileSync(require('path').join(__dirname, 'overlay.js'), 'utf8');
const extra = `(()=>{const s=document.createElement('style');s.textContent=\`#dm-cap{bottom:auto!important;top:14px;min-width:0!important;width:calc(100vw - 24px);max-width:none!important;padding:10px 14px!important;transform:translate(-50%,-20px)!important}#dm-cap.on{transform:translate(-50%,0)!important}#dm-cap b{font-size:16px!important}#dm-cap span{font-size:12.5px!important}#dm-cap .n{width:28px!important;height:28px!important}#dm-card h1{font-size:40px!important}#dm-card p{font-size:17px!important;padding:0 24px}#dm-card .line{width:0}#dm-card.on .line{width:200px!important}\`;const add=()=>document.head.appendChild(s);document.head?add():document.addEventListener('DOMContentLoaded',add)})();`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 414, height: 736 }, recordVideo: { dir: require('path').join(__dirname, 'phone'), size: { width: 414, height: 736 } }, hasTouch: false });
  await ctx.addInitScript(overlay); await ctx.addInitScript(extra);
  const p = await ctx.newPage(); p.page = p;
  const D = (fn, ...a) => p.evaluate(([f, args]) => window.__demo[f](...args), [fn, a]);
  let n = 0; const cap = (t, s) => D('caption', String(++n), t, s);
  const tab = async (t) => { const l = p.locator('aside nav a', { hasText: t }).first(); const bb = await l.boundingBox(); await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 18 }); await sleep(200); await l.click(); await sleep(1300); };
  await p.goto('http://localhost:5191/#/app', { waitUntil: 'networkidle' });
  const demo = p.getByRole('button', { name: /Open the demo company/ }); if (await demo.count()) { await demo.click(); }
  await sleep(1800);
  await cap('Built for phones too', 'The menu becomes a tab bar along the bottom.'); await sleep(3000);
  await tab('Approvals'); await cap('Countersign on the go', 'Requests that need you, with the reason attached.'); await sleep(2600);
  await p.evaluate(() => window.scrollBy({ top: 500, behavior: 'smooth' })); await sleep(1800);
  await p.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await sleep(900);
  await tab('Activity'); await cap('Activity', 'Tables scroll inside their own box.'); await sleep(2600);
  await tab('Settings'); await cap('Settings', 'Pause every payment with one tap.'); await sleep(2800);
  await p.evaluate(() => window.scrollBy({ top: 360, behavior: 'smooth' })); await sleep(2000);
  const vp = await p.video().path(); await ctx.close(); await b.close(); console.log('VIDEO', vp);
})().catch((e) => { console.error('FAILED', e.message.split('\n')[0]); process.exit(1); });
