// The public pages (landing, How it works, Security, Docs) share this frame, as
// Keel's guide.tsx and Sluice's site.tsx do: a sticky nav that marks the page
// you're on, sections that rise in as you scroll, and one footer.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { demoMode } from "../auth.ts";

export const REPO = (import.meta.env.VITE_REPO_URL as string | undefined) || "https://github.com/Ultraviolet01/Countersign";
export const SRC = `${REPO}/blob/main`;
export const APP = "#/app";
export const appLabel = demoMode ? "Open the demo" : "Open app";

type Page = "how-it-works" | "security" | "docs";
const PAGES: [Page, string][] = [
  ["how-it-works", "How it works"],
  ["security", "Security"],
  ["docs", "Docs"],
];

/** Scroll to an element by id. The app's routes live in the hash, so in-page links can't use #id. */
export function scrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * Rises sections, cards and rows into view as they're scrolled to, a little
 * apart. Elements already on screen show at once; without
 * IntersectionObserver, or with reduced motion, everything just shows.
 */
export function useReveal(dep?: unknown) {
  useEffect(() => {
    if (!("IntersectionObserver" in window) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const els = [...document.querySelectorAll<HTMLElement>(".s-how > *, .s-steps > *, .s-band .s-row > *, .s-perm, .s-close > *, .dp-sec, .dp-cards > *, .dp-round > *, .dp-table tbody tr")];
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add("in");
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    els.forEach((el, i) => {
      el.classList.add("reveal");
      el.style.setProperty("--d", `${(i % 4) * 60}ms`);
      io.observe(el);
    });
    return () => io.disconnect();
  }, [dep]);
}

export function SiteNav({ current }: { current?: Page }) {
  // A green underline sits under the current page's link and slides between pages.
  const nav = useRef<HTMLElement>(null);
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);
  const [scrolled, setScrolled] = useState(false);
  useLayoutEffect(() => {
    const place = () => {
      const el = nav.current?.querySelector<HTMLElement>("a.on");
      setBar(el && el.offsetParent ? { left: el.offsetLeft, width: el.offsetWidth } : null);
    };
    place();
    const ro = new ResizeObserver(place);
    if (nav.current) ro.observe(nav.current);
    document.fonts?.ready.then(place).catch(() => {});
    return () => ro.disconnect();
  }, [current]);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <nav className={`s-nav${scrolled ? " scrolled" : ""}`} ref={nav}>
      {bar && <span className="s-nav-bar" aria-hidden="true" style={{ transform: `translateX(${bar.left}px)`, width: bar.width }} />}
      <a href="#/" className="wordmark s-logo">COUNTERSIGN</a>
      <span className="grow" />
      {PAGES.map(([to, label]) => (
        <a key={to} href={`#/${to}`} className={current === to ? "on" : undefined} aria-current={current === to ? "page" : undefined}>
          {label}
        </a>
      ))}
      <a href={REPO} target="_blank" rel="noreferrer">GitHub</a>
      <a className="btn pill small s-open" href={APP}>{appLabel}</a>
    </nav>
  );
}

export function SiteFooter() {
  return (
    <footer className="s-foot">
      <span className="muted">Built for Zura Hack: Beta Edition, Fintech and payments track</span>
      <span className="grow" />
      {PAGES.map(([to, label]) => <a key={to} href={`#/${to}`}>{label}</a>)}
      <a href={REPO} target="_blank" rel="noreferrer">Source on GitHub</a>
    </footer>
  );
}

/** The section heading nearest the top of the screen. */
function useScrollSpy(ids: string[]) {
  const [active, setActive] = useState(ids[0]);
  useEffect(() => {
    const on = () => {
      let cur = ids[0];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top < 160) cur = id;
      }
      setActive(cur);
    };
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, [ids.join(",")]);
  return active;
}

/** A long-form page: a title and lead, a contents list that follows you, then the sections. */
export function DocPage(props: { current: Page; title: string; lead: string; sections: readonly (readonly [string, string])[]; children: ReactNode }) {
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [props.current]);
  useReveal(props.current);
  const active = useScrollSpy(props.sections.map(([id]) => id));
  return (
    <div className="site">
      <SiteNav current={props.current} />
      <header className="dp-head">
        <h1>{props.title}</h1>
        <p>{props.lead}</p>
      </header>
      <div className="dp-wrap">
        <aside className="dp-toc">
          <span className="muted">On this page</span>
          {props.sections.map(([id, title]) => (
            <a key={id} href={`#/${props.current}`} className={active === id ? "on" : undefined} onClick={(e) => (e.preventDefault(), scrollTo(id))}>
              {title}
            </a>
          ))}
        </aside>
        <main className="dp-body">{props.children}</main>
      </div>
      <section className="s-close dp-close">
        <h2>Put your bills on Countersign</h2>
        <div className="row">
          <a className="btn primary pill lg" href={APP}>{appLabel}</a>
          {PAGES.filter(([to]) => to !== props.current).map(([to, label]) => (
            <a key={to} className="btn pill lg" href={`#/${to}`}>{label}</a>
          ))}
        </div>
      </section>
      <SiteFooter />
    </div>
  );
}

export function Sec({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="dp-sec" id={id}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** A link to a file in the repository. */
export const Code = ({ path, children }: { path: string; children: ReactNode }) => (
  <a className="dp-code" href={`${SRC}/${path}`} target="_blank" rel="noreferrer">{children}</a>
);

export const Cmd = ({ children }: { children: string }) => (
  <pre className="dp-pre"><code>{children}</code></pre>
);
