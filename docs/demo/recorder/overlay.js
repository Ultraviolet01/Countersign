// Injected into every page: cursor, click rings, captions, chapter cards, progress bar, spotlight.
(() => {
  if (window.__demo) return;
  const css = `
  #dm-root{position:fixed;inset:0;pointer-events:none;z-index:2147483000;font-family:'Inter',system-ui,-apple-system,'Segoe UI',sans-serif}
  #dm-cursor{position:fixed;left:0;top:0;width:30px;height:30px;margin:-4px 0 0 -4px;opacity:0;transition:opacity .3s;filter:drop-shadow(0 3px 5px rgba(0,0,0,.35))}
  .dm-ring{position:fixed;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;border:3px solid #2fb98f;animation:dm-ring .6s ease-out forwards}
  @keyframes dm-ring{to{transform:scale(3.4);opacity:0}}
  #dm-cap{position:fixed;left:50%;bottom:30px;transform:translate(-50%,24px);opacity:0;max-width:820px;min-width:360px;background:rgba(13,38,48,.94);color:#fff;border-radius:16px;padding:14px 22px 14px 18px;display:flex;gap:14px;align-items:center;box-shadow:0 14px 40px rgba(0,0,0,.35);transition:opacity .45s cubic-bezier(.22,1,.36,1),transform .45s cubic-bezier(.22,1,.36,1);border:1px solid rgba(255,255,255,.08)}
  #dm-cap.on{opacity:1;transform:translate(-50%,0)}
  #dm-cap .n{flex:none;width:34px;height:34px;border-radius:10px;background:#d9a441;color:#13303a;font-weight:700;display:grid;place-items:center;font-size:15px}
  #dm-cap b{display:block;font-size:19px;font-weight:600;letter-spacing:-.01em}
  #dm-cap span{display:block;font-size:14.5px;color:#b9cdd2;margin-top:2px;line-height:1.35}
  #dm-prog{position:fixed;left:0;top:0;height:4px;width:0;background:linear-gradient(90deg,#2fb98f,#d9a441);transition:width 1.2s cubic-bezier(.22,1,.36,1)}
  #dm-card{position:fixed;inset:0;background:radial-gradient(1200px 700px at 20% 10%,#16505a 0%,#0d2630 55%,#091a21 100%);color:#fff;display:grid;place-content:center;text-align:center;opacity:0;transition:opacity .6s ease;gap:10px}
  #dm-card.on{opacity:1}
  #dm-card .k{letter-spacing:.32em;text-transform:uppercase;font-size:14px;color:#d9a441;opacity:0;transform:translateY(10px);transition:all .7s .15s cubic-bezier(.22,1,.36,1)}
  #dm-card h1{font-family:'Fraunces','Georgia',serif;font-weight:600;font-size:72px;margin:6px 0 0;letter-spacing:-.02em;opacity:0;transform:translateY(16px);transition:all .8s .3s cubic-bezier(.22,1,.36,1)}
  #dm-card p{font-size:23px;color:#bcd0d4;max-width:760px;margin:6px auto 0;opacity:0;transform:translateY(12px);transition:all .8s .5s cubic-bezier(.22,1,.36,1);line-height:1.4}
  #dm-card .line{height:3px;width:0;margin:18px auto 0;background:linear-gradient(90deg,#2fb98f,#d9a441);border-radius:3px;transition:width 1.1s .6s cubic-bezier(.22,1,.36,1)}
  #dm-card.on .k,#dm-card.on h1,#dm-card.on p{opacity:1;transform:none}
  #dm-card.on .line{width:340px}
  #dm-spot{position:fixed;border-radius:14px;border:3px solid #d9a441;box-shadow:0 0 0 9999px rgba(8,22,28,.38),0 0 26px rgba(217,164,65,.6);opacity:0;transition:all .5s cubic-bezier(.22,1,.36,1)}
  #dm-spot.on{opacity:1;animation:dm-pulse 1.6s ease-in-out infinite}
  @keyframes dm-pulse{50%{border-color:#f2c667}}
  `;
  const st = document.createElement('style'); st.textContent = css;
  const root = document.createElement('div'); root.id = 'dm-root';
  root.innerHTML = `<div id="dm-prog"></div>
  <svg id="dm-cursor" viewBox="0 0 24 24"><path d="M3 2l17 8.5-7.2 2 4.2 7.6-3.2 1.7-4.2-7.7L3 19z" fill="#fff" stroke="#0d2630" stroke-width="1.6" stroke-linejoin="round"/></svg>
  <div id="dm-spot"></div>
  <div id="dm-cap"><div class="n"></div><div><b></b><span></span></div></div>
  <div id="dm-card"><div class="k"></div><h1></h1><p></p><div class="line"></div></div>`;
  const mount = () => { document.head.appendChild(st); document.body.appendChild(root); };
  document.body ? mount() : document.addEventListener('DOMContentLoaded', mount);
  const $ = (s) => root.querySelector(s);
  addEventListener('mousemove', (e) => { const c = $('#dm-cursor'); c.style.opacity = 1; c.style.transform = `translate(${e.clientX}px,${e.clientY}px)`; }, true);
  addEventListener('mousedown', (e) => { const r = document.createElement('div'); r.className = 'dm-ring'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px'; root.appendChild(r); setTimeout(() => r.remove(), 700); }, true);
  window.__demo = {
    caption(n, title, sub) { const c = $('#dm-cap'); $('#dm-cap .n').textContent = n; c.querySelector('b').textContent = title; c.querySelector('span').textContent = sub || ''; c.querySelector('span').style.display = sub ? 'block' : 'none'; c.classList.add('on'); },
    hide() { $('#dm-cap').classList.remove('on'); },
    card(k, h, p) { const c = $('#dm-card'); c.querySelector('.k').textContent = k; c.querySelector('h1').textContent = h; c.querySelector('p').textContent = p || ''; c.classList.add('on'); },
    cardOff() { $('#dm-card').classList.remove('on'); },
    progress(p) { $('#dm-prog').style.width = p + '%'; },
    spot(x, y, w, h) { const s = $('#dm-spot'); Object.assign(s.style, { left: x - 8 + 'px', top: y - 8 + 'px', width: w + 16 + 'px', height: h + 16 + 'px' }); s.classList.add('on'); },
    spotOff() { $('#dm-spot').classList.remove('on'); },
  };
})();
