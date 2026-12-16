import { useState } from "react";
import { api, type ActivityItem } from "../api.ts";
import { useCompany } from "../App.tsx";
import { Chip, Loading, errorText, toast, useLoad } from "../components/ui.tsx";
import { amount, baseCurrency, dateTime, naira } from "../format.ts";
import { ACTIVITY_TONE } from "../reasons.ts";

const TABS: [string, string, (a: ActivityItem) => boolean][] = [
  ["all", "All", () => true],
  ["agent", "Paid by the agent", (a) => a.type === "Paid by the agent"],
  ["countersigned", "Countersigned", (a) => a.type === "Countersigned"],
  ["sent", "Sent to you", (a) => a.type === "Sent to you"],
  ["refused", "Refused", (a) => a.type === "Refused" || a.type === "Rejected"],
  ["bank", "Bank updates", (a) => a.type === "Bank update"],
  ["rules", "Rule changes", (a) => a.type === "Rule change"],
];
const PERIODS: [string, string][] = [["30d", "Last 30 days"], ["month", "This month"], ["lastmonth", "Last month"], ["all", "All time"]];
const PAGE = 25;

export default function Activity() {
  const { company, version, openCount } = useCompany();
  const [tab, setTab] = useState("all");
  const [period, setPeriod] = useState("30d");
  const [shown, setShown] = useState(PAGE);
  const d = useLoad(() => api.activity(company.id, period), [company.id, version, period]);
  const items = d.data?.items ?? [];
  const filtered = items.filter(TABS.find((t) => t[0] === tab)![2]);

  const paidAgent = items.filter((a) => a.type === "Paid by the agent");
  const countersigned = items.filter((a) => a.type === "Countersigned");
  const sent = items.filter((a) => a.type === "Sent to you");
  const refused = items.filter((a) => a.type === "Refused");
  // Totals per currency: dollars are never added to naira.
  const byCur = new Map<string, number>();
  for (const a of [...paidAgent, ...countersigned]) byCur.set(a.currency, (byCur.get(a.currency) ?? 0) + Math.round(Math.abs(a.amount ?? 0) * 100));
  const moved = byCur.get(baseCurrency()) ?? 0;
  const others = [...byCur].filter(([c]) => c !== baseCurrency()).map(([c, v]) => `+ ${naira(v, { currency: c })}`).join(" · ");
  const handled = paidAgent.length + countersigned.length;
  const pct = handled ? Math.round((paidAgent.length / handled) * 100) : 0;
  const periodName = PERIODS.find((p) => p[0] === period)![1].toLowerCase();

  return (
    <>
      <div className="head">
        <div>
          <h1>Activity</h1>
          <p>Every move, the rule it checked, and who decided</p>
        </div>
        <div className="actions">
          <button className="btn" onClick={() => api.downloadReport(company.id, period).catch((e) => toast(errorText(e)))}>Export to Excel</button>
        </div>
      </div>

      <div className="grid g-4">
        <Stat label={`Paid, ${periodName}`} value={amount(moved)} unit={baseCurrency()} extra={others} />
        <Stat label="Handled alone" value={`${paidAgent.length} of ${handled}`} unit={handled ? `${pct}%` : ""} tone="green" />
        <Stat label="Waited for you" value={String(sent.length)} unit={openCount ? `${openCount} still open` : `${countersigned.length} countersigned`} tone="gold" />
        <Stat label="Refused by the rules" value={String(refused.length)} unit={refused.length ? topReason(refused) : "none"} tone="red" />
      </div>

      <div className="card" style={{ padding: 0, marginTop: 28 }}>
        <div className="between" style={{ padding: "20px 28px", flexWrap: "wrap" }}>
          <div className="tabs">
            {TABS.map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => (setTab(k), setShown(PAGE))}>{l}</button>)}
          </div>
          <select className="input" style={{ width: "auto" }} value={period} onChange={(e) => (setPeriod(e.target.value), setShown(PAGE))} aria-label="Period">
            {PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        {!d.data ? (
          <div style={{ padding: 28 }}><Loading error={d.error} /></div>
        ) : (
          <table className="t wide">
            <thead>
              <tr><th>When</th><th>What happened</th><th className="right">Amount</th><th>Outcome</th><th>Decided by</th><th>Rule checked</th><th>Reference</th></tr>
            </thead>
            <tbody>
              {filtered.length === 0 && <tr><td colSpan={7} className="muted">Nothing here for this period.</td></tr>}
              {filtered.slice(0, shown).map((a) => (
                <tr key={a.id} title={a.explanation || undefined}>
                  <td className="muted" style={{ whiteSpace: "nowrap" }}>{dateTime(a.at)}</td>
                  <td style={{ minWidth: 260 }}>{a.what}<div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{a.type}</div></td>
                  <td className="right num nowrap" style={{ color: a.amount !== null && a.amount > 0 ? "var(--green)" : undefined }}>{a.amount === null ? "—" : naira(Math.round(a.amount * 100), { sign: true, symbol: a.currency !== baseCurrency(), currency: a.currency })}</td>
                  <td className="nowrap"><Chip tone={outcomeTone(a)}>{a.outcome}</Chip></td>
                  <td className="nowrap">{a.decided_by}</td>
                  <td className="muted">{a.rule || "—"}</td>
                  <td className="nowrap">
                    {a.proposal_id ? (
                      <a className="mono" href={`#/app/approvals/${a.proposal_id}`}>{short(a.reference)} ↗</a>
                    ) : (
                      <span className="mono muted">{short(a.reference)}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="between" style={{ padding: "18px 28px" }}>
          <span className="muted">Showing {Math.min(shown, filtered.length)} of {filtered.length}</span>
          {shown < filtered.length && <button className="btn" onClick={() => setShown((s) => s + PAGE)}>Load more</button>}
        </div>
      </div>
    </>
  );
}

const short = (ref: string) => (ref.length > 12 ? `${ref.slice(0, 4)}…${ref.slice(-4)}` : ref || "—");

function outcomeTone(a: ActivityItem) {
  if (a.outcome.includes("money back") || a.outcome.startsWith("Failed")) return "red" as const;
  if (a.outcome === "Pending") return "gold" as const;
  return ACTIVITY_TONE[a.type] ?? "grey";
}

function topReason(list: ActivityItem[]) {
  const n = new Map<string, number>();
  for (const a of list) n.set(a.rule, (n.get(a.rule) ?? 0) + 1);
  const [rule, count] = [...n.entries()].sort((x, y) => y[1] - x[1])[0]!;
  return count === list.length ? (list.length === 1 ? rule.toLowerCase() : `all: ${rule.toLowerCase()}`) : `most: ${rule.toLowerCase()}`;
}

function Stat({ label, value, unit, tone, extra }: { label: string; value: string; unit?: string; tone?: "green" | "gold" | "red"; extra?: string }) {
  const colour = tone === "green" ? "var(--green)" : tone === "gold" ? "#9a6a1c" : tone === "red" ? "var(--red)" : undefined;
  return (
    <div className="card">
      <div>{label}</div>
      <div className="row" style={{ alignItems: "baseline", marginTop: 8 }}>
        <span className="big sm">{value}</span>
        {unit && <span style={{ color: colour ?? "var(--muted)", fontSize: 15 }}>{unit}</span>}
      </div>
      {extra && <div className="muted num" style={{ fontSize: 13, marginTop: 4 }}>{extra}</div>}
    </div>
  );
}
