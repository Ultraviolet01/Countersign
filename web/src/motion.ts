/**
 * Two small touches that need a little script: a ripple where a button is pressed, and big numbers
 * that count up to their value. Both are skipped for people who prefer reduced motion.
 */
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function ripple(e: PointerEvent) {
  const btn = (e.target as HTMLElement | null)?.closest?.(".btn") as HTMLElement | null;
  if (!btn || (btn as HTMLButtonElement).disabled) return;
  const r = btn.getBoundingClientRect();
  const size = Math.max(r.width, r.height);
  const dot = document.createElement("span");
  dot.className = "ripple";
  dot.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
  btn.appendChild(dot);
  setTimeout(() => dot.remove(), 650);
}

// Numbers like "₦1,250,000" or "14" or "3.5": count up from zero once, and again when the value changes.
const NUM = /^([^\d-]*)(-?[\d,]+(?:\.\d+)?)(.*)$/;
const state = new WeakMap<Text, { shown: string; raf?: number }>();

function countUp(node: Text) {
  const text = node.data;
  const prev = state.get(node);
  if (prev && prev.shown === text) return; // our own frame, or unchanged
  const m = NUM.exec(text.trim());
  if (!m) return;
  const [, pre, num, post] = m;
  const target = Number(num!.replace(/,/g, ""));
  if (!Number.isFinite(target) || Math.abs(target) < 2) return;
  const decimals = num!.includes(".") ? num!.split(".")[1]!.length : 0;
  const grouped = num!.includes(",");
  const fmt = (v: number) => {
    const s = v.toFixed(decimals);
    return pre + (grouped ? Number(s).toLocaleString("en-NG", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : s) + post;
  };
  if (prev?.raf) cancelAnimationFrame(prev.raf);
  const t0 = performance.now();
  const dur = 750;
  const st: { shown: string; raf?: number } = { shown: text };
  state.set(node, st);
  const frame = (now: number) => {
    const k = Math.min(1, (now - t0) / dur);
    const eased = 1 - Math.pow(1 - k, 3);
    const out = k >= 1 ? text : fmt(target * eased);
    st.shown = out;
    node.data = out;
    if (k < 1) st.raf = requestAnimationFrame(frame);
  };
  st.raf = requestAnimationFrame(frame);
}

function scan(root: ParentNode) {
  root.querySelectorAll?.(".big").forEach((el) => {
    el.childNodes.forEach((n) => n.nodeType === 3 && countUp(n as Text));
  });
}

export function initMotion() {
  document.addEventListener("pointerdown", ripple, { passive: true });
  if (reduced()) return;
  const obs = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "characterData") {
        const el = m.target.parentElement;
        if (el?.classList.contains("big") && m.target.nodeType === 3) countUp(m.target as Text);
      }
      m.addedNodes.forEach((n) => n.nodeType === 1 && ((n as Element).matches?.(".big") ? (n as Element).childNodes.forEach((c) => c.nodeType === 3 && countUp(c as Text)) : scan(n as Element)));
    }
  });
  obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  scan(document);
}
