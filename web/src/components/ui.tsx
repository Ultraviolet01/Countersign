// Small shared pieces: icons, chips, modal, toast, and a data hook.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../api.ts";

const paths: Record<string, string> = {
  overview: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  approvals: "M3 13l3-8h12l3 8v6H3zM3 13h5l1.5 2.5h5L16 13h5",
  activity: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01",
  rules: "M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  bills: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  pause: "M9 5v14M15 5v14",
  check: "M5 12.5l4.5 4.5L19 7.5",
  shield: "M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z",
  alert: "M12 8v5M12 16.5v.01M12 3l9 16H3z",
  x: "M6 6l12 12M18 6L6 18",
  anchor: "M12 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM12 7v14M5 13a7 7 0 0 0 14 0M8 10h8",
  arrow: "M4 12h15M14 7l5 5-5 5",
};

export function Icon({ name, size = 22, stroke = 1.6 }: { name: keyof typeof paths | string; size?: number; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={paths[name] ?? ""} />
    </svg>
  );
}

/** The plimsoll line: a ring on a bar, Countersign's mark for "the owner's line". */
export function LineMark({ size = 34, color = "var(--gold)" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size * 0.6} viewBox="0 0 34 20" aria-hidden>
      <circle cx="17" cy="10" r="7.5" fill="none" stroke={color} strokeWidth="2" />
      <path d="M1 10h32" stroke={color} strokeWidth="2" />
    </svg>
  );
}

export type Tone = "green" | "gold" | "red" | "grey";
export const Chip = ({ tone, children, dot = true }: { tone: Tone; children: ReactNode; dot?: boolean }) => (
  <span className={`chip ${tone}${dot ? "" : " nodot"}`}>{children}</span>
);

export function Modal({ title, sub, onClose, children, wide }: { title: string; sub?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={title} style={wide ? { width: "min(720px, 100%)" } : undefined}>
        <div className="between">
          <h2>{title}</h2>
          <button className="linkbtn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        {sub && <p className="muted" style={{ marginTop: 0 }}>{sub}</p>}
        {children}
      </div>
    </div>
  );
}

let pushToast: (t: string) => void = () => {};
export const toast = (t: string) => pushToast(t);
export function Toasts() {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<number>();
  pushToast = (t) => {
    setText(t);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setText(null), 3800);
  };
  return text ? <div className="toast" role="status">{text}</div> : null;
}

export const errorText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

/** Load data; `reload` re-runs it. Keeps the last data while reloading so screens do not flash. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  useEffect(() => {
    let live = true;
    run()
      .then((d) => live && (setData(d), setError(null)))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [run, n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}

export const Loading = ({ error }: { error?: string | null }) => (error ? <div className="error">{error}</div> : <div className="skel-wrap" aria-busy="true" aria-label="Loading"><div className="skel" style={{ height: 38, width: "38%" }} /><div className="skel" style={{ height: 120 }} /><div className="skel" style={{ height: 120 }} /><div className="skel" style={{ height: 80, width: "70%" }} /></div>);
