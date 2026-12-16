// New bill (typed, from an invoice, or imported from Excel), Add payee, and Export.
import { useEffect, useState } from "react";
import { api, type Bank, type InvoiceDraft, type Payee, type PayeeWarning } from "../api.ts";
import { Field, useCompany } from "../App.tsx";
import { naira, symbol, toKobo } from "../format.ts";
import { CURRENCIES } from "../currency.ts";
import { Modal, errorText, toast } from "./ui.tsx";

const bankCache = new Map<string, Bank[]>();
function useBanks(currency: string) {
  const [banks, setBanks] = useState<Bank[]>(bankCache.get(currency) ?? []);
  useEffect(() => {
    const hit = bankCache.get(currency);
    if (hit) return setBanks(hit);
    api.banks(currency).then((r) => (bankCache.set(currency, r.banks), setBanks(r.banks)), () => {});
  }, [currency]);
  return banks;
}

const acctPattern = (cur: string) => (cur === "NGN" ? "\\d{10}" : "[A-Za-z0-9]{6,20}");
const acctLabel = (cur: string) => (cur === "NGN" ? "Account number (10 digits)" : "Account number");

/** Pick the currency a payee or bill is in; the company's own comes first. */
function CurrencyPick({ value, onChange, own, label = "Currency" }: { value: string; onChange: (c: string) => void; own: string; label?: string }) {
  return (
    <Field label={label}>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {[...CURRENCIES].sort((a, b) => (a.code === own ? -1 : b.code === own ? 1 : 0)).map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}{c.code === own ? " (yours)" : ""}</option>)}
      </select>
    </Field>
  );
}

const Warnings = ({ list }: { list: PayeeWarning[] }) =>
  list.length ? (
    <div className="notice" style={{ marginBottom: 12 }}>
      {list.map((w) => <div key={w.code + w.message}>⚠️ {w.message}</div>)}
    </div>
  ) : null;

// ------------------------------------------------------------ payees

export function AddPayeeModal({ onClose, onAdded, initial }: { onClose: () => void; onAdded?: (p: Payee) => void; initial?: Partial<{ name: string; bank: string; account: string }> }) {
  const { company, refresh } = useCompany();
  const [cur, setCur] = useState(company.currency);
  const banks = useBanks(cur);
  const [name, setName] = useState(initial?.name ?? "");
  const [bank, setBank] = useState(initial?.bank ?? "");
  const [account, setAccount] = useState(initial?.account ?? "");
  const [approve, setApprove] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ payee: Payee; warnings: PayeeWarning[] } | null>(null);

  if (result) {
    const p = result.payee;
    return (
      <Modal title="Payee added" onClose={() => (onAdded?.(p), onClose())}>
        <Warnings list={result.warnings} />
        <div className="kv"><span>Payee</span><span>{p.display_name}</span></div>
        <div className="kv"><span>Account</span><span className="mono">{p.bank_code} · {p.account_number_masked}</span></div>
        <div className="kv"><span>Bank's name on the account</span><strong>{p.resolved_name ?? "Not returned"}</strong></div>
        <div className="kv"><span>Status</span><span>{p.status === "allowed" ? "Approved" : p.status === "blocked" ? "Blocked" : "Not approved yet"}</span></div>
        {p.name_check === "mismatch" && (
          <p className="muted" style={{ fontSize: 14 }}>The agent won't pay this account alone until you accept the bank's name in Rules, or block it.</p>
        )}
        <div className="foot">
          {p.name_check === "mismatch" && (
            <button className="btn danger" onClick={() => api.setPayee(company.id, p.id, "blocked").then(() => (toast("Payee blocked."), refresh(), onClose()))}>Block it</button>
          )}
          <button className="btn primary" onClick={() => (onAdded?.(p), onClose())}>Done</button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Add payee" sub="We ask the bank whose name is on the account before anything is paid." onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          try {
            const r = await api.addPayee(company.id, { display_name: name, bank_code: bank, account_number: account.replace(/\s/g, ""), status: approve ? "allowed" : "unknown", currency: cur });
            setResult(r);
            refresh();
          } catch (x) {
            setErr(errorText(x));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Name, as on the invoice"><input className="input" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <CurrencyPick value={cur} onChange={(c) => (setCur(c), setBank(""))} own={company.currency} label="Account is in" />
        <Field label="Bank">
          <select className="input" required value={bank} onChange={(e) => setBank(e.target.value)}>
            <option value="">Choose a bank</option>
            {banks.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
          </select>
        </Field>
        <Field label={acctLabel(cur)}><input className="input mono" required pattern={acctPattern(cur)} value={account} onChange={(e) => setAccount(e.target.value)} /></Field>
        <label className="check"><input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} /> Approve now, so the agent may pay this payee inside your limits</label>
        {err && <div className="error" style={{ marginTop: 12 }}>{err}</div>}
        <div className="foot">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? "Checking with the bank…" : "Add payee"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------- bills

type Mode = "type" | "invoice" | "import";

export function NewBillModal({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<Mode>("type");
  const [draft, setDraft] = useState<InvoiceDraft | null>(null);
  return (
    <Modal title="New bill" sub="The agent can only ever pay bills listed here, to the payee on file." onClose={onClose} wide>
      <div className="tabs" style={{ marginBottom: 18 }}>
        <button className={mode === "type" ? "on" : ""} onClick={() => setMode("type")}>Type it in</button>
        <button className={mode === "invoice" ? "on" : ""} onClick={() => setMode("invoice")}>From an invoice</button>
        <button className={mode === "import" ? "on" : ""} onClick={() => setMode("import")}>Import from Excel</button>
      </div>
      {mode === "type" && <BillForm draft={draft} onDone={onClose} />}
      {mode === "invoice" && <InvoiceRead onDraft={(d) => (setDraft(d), setMode("type"))} />}
      {mode === "import" && <ImportExcel onDone={onClose} />}
    </Modal>
  );
}

function BillForm({ draft, onDone }: { draft: InvoiceDraft | null; onDone: () => void }) {
  const { company, refresh } = useCompany();
  const [cur, setCur] = useState(draft?.currency ?? company.currency);
  const banks = useBanks(cur);
  const [payees, setPayees] = useState<Payee[]>([]);
  useEffect(() => {
    api.payees(company.id).then((r) => setPayees(r.payees.filter((p) => p.status !== "blocked")), () => {});
  }, [company.id]);
  const known = draft?.account_number ? payees.find((p) => p.account_number === draft.account_number && (!draft.bank_code || p.bank_code === draft.bank_code)) : undefined;
  const [payeeId, setPayeeId] = useState<string>("");
  const [newName, setNewName] = useState(draft?.vendor_name ?? "");
  const [newBank, setNewBank] = useState(draft?.bank_code ?? "");
  const [newAccount, setNewAccount] = useState(draft?.account_number ?? "");
  const [amt, setAmt] = useState(draft?.amount ? String(draft.amount / 100) : "");
  const [due, setDue] = useState(draft?.due_date ?? new Date().toISOString().slice(0, 10));
  const [repeat, setRepeat] = useState(draft?.interval_months ?? 0);
  const [memo, setMemo] = useState(draft?.memo ?? "");
  const [critical, setCritical] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<PayeeWarning[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (known) setPayeeId(known.id);
    else if (draft) setPayeeId("new");
  }, [known?.id, draft]);

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          let pid = payeeId;
          if (pid === "new") {
            // A payee from an invoice is not approved until its first payment is countersigned.
            const r = await api.addPayee(company.id, { display_name: newName, bank_code: newBank, account_number: newAccount.replace(/\s/g, ""), status: draft ? "unknown" : "allowed", currency: cur });
            pid = r.payee.id;
            setWarnings(r.warnings);
          }
          await api.addBill(company.id, { payee_id: pid, amount: toKobo(amt), first_due: due, interval_months: repeat, periods: null, memo, critical, currency: cur });
          toast("Bill listed. The agent will look at it on its next round.");
          refresh();
          onDone();
        } catch (x) {
          setErr(errorText(x));
        } finally {
          setBusy(false);
        }
      }}
    >
      {draft && (draft.warning_signs.length > 0 || draft.needs_review.length > 0) && (
        <div className="notice" style={{ marginBottom: 14 }}>
          {draft.warning_signs.map((w) => <div key={w}>⚠️ {w}</div>)}
          {draft.needs_review.length > 0 && <div>Check before saving: {draft.needs_review.join(", ")}</div>}
        </div>
      )}
      <Warnings list={warnings} />
      <Field label="Payee">
        <select className="input" required value={payeeId} onChange={(e) => setPayeeId(e.target.value)}>
          <option value="">Choose a payee</option>
          {payees.map((p) => <option key={p.id} value={p.id}>{p.display_name} · {p.account_number_masked}{p.status === "unknown" ? " (not approved yet)" : ""}</option>)}
          <option value="new">A new payee…</option>
        </select>
      </Field>
      {payeeId === "new" && (
        <div className="card" style={{ padding: "16px 18px", marginBottom: 14, background: "#f7f9f8" }}>
          <Field label="Name, as on the invoice"><input className="input" required value={newName} onChange={(e) => setNewName(e.target.value)} /></Field>
          <div className="grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <Field label="Bank">
              <select className="input" required value={newBank} onChange={(e) => setNewBank(e.target.value)}>
                <option value="">Choose a bank</option>
                {banks.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
              </select>
            </Field>
            <Field label="Account number"><input className="input mono" required pattern={acctPattern(cur)} value={newAccount} onChange={(e) => setNewAccount(e.target.value)} /></Field>
          </div>
          <span className="muted" style={{ fontSize: 13 }}>The bank's name for this account is checked when you save.{draft ? " A payee read from an invoice needs your countersignature on its first payment." : ""}</span>
        </div>
      )}
      <CurrencyPick value={cur} onChange={setCur} own={company.currency} label="Pay in" />
      <div className="grid" style={{ gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
        <Field label={`Amount (${symbol(cur)})`}><input className="input num" required inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></Field>
        <Field label="First due"><input className="input" type="date" required value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <Field label="Repeats">
          <select className="input" value={repeat} onChange={(e) => setRepeat(Number(e.target.value))}>
            <option value={0}>Once</option>
            <option value={1}>Monthly</option>
            <option value={3}>Quarterly</option>
            <option value={6}>Every 6 months</option>
            <option value={12}>Yearly</option>
          </select>
        </Field>
      </div>
      <Field label="What it's for"><input className="input" maxLength={200} value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Office internet, monthly" /></Field>
      <label className="check"><input type="checkbox" checked={critical} onChange={(e) => setCritical(e.target.checked)} /> Critical (salaries, rent): paid first, never held back to wait for money</label>
      {cur !== company.currency && (
        <p className="muted" style={{ fontSize: 14 }}>This bill is in {cur}, and your limits are in {company.currency}. It is paid from your {cur} balance, and always comes to you to countersign.</p>
      )}
      {cur === company.currency && amt && toKobo(amt) > company.per_payment_cap && (
        <p className="muted" style={{ fontSize: 14 }}>{naira(toKobo(amt))} is over your {naira(company.per_payment_cap)} per-payment limit, so it will come to you to countersign.</p>
      )}
      {err && <div className="error" style={{ marginTop: 12 }}>{err}</div>}
      <div className="foot">
        <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "List bill"}</button>
      </div>
    </form>
  );
}

function InvoiceRead({ onDraft }: { onDraft: (d: InvoiceDraft) => void }) {
  const { company } = useCompany();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div>
      <p className="muted">Upload a photo or PDF of the invoice. Claude reads it into a draft bill. Nothing is saved until you check it and press List bill.</p>
      <input
        className="input"
        style={{ paddingTop: 9 }}
        type="file"
        accept="application/pdf,image/png,image/jpeg,image/webp"
        disabled={busy}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          setBusy(true);
          setErr(null);
          try {
            onDraft((await api.readInvoice(company.id, f)).draft);
          } catch (x) {
            setErr(errorText(x));
          } finally {
            setBusy(false);
          }
        }}
      />
      {busy && <p className="muted">Reading the invoice…</p>}
      {err && <div className="error" style={{ marginTop: 12 }}>{err}</div>}
    </div>
  );
}

function ImportExcel({ onDone }: { onDone: () => void }) {
  const { company, refresh } = useCompany();
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div>
      <p className="muted">
        Up to 50 bills in one Excel workbook (or CSV). Every line is checked first, and nothing is saved if one is wrong. Payees not on file are added with their bank name checked, but not approved: their first payment comes to you.
      </p>
      <button className="linkbtn" style={{ color: "var(--green)", marginBottom: 14 }} onClick={() => api.downloadTemplate().catch((e) => toast(errorText(e)))}>
        Download the template (.xlsx)
      </button>
      <input
        className="input"
        style={{ paddingTop: 9 }}
        type="file"
        accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
        disabled={busy}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          setBusy(true);
          setErr(null);
          setProblems([]);
          try {
            const r = await api.importBills(company.id, f);
            const fresh = r.results.filter((x) => x.newPayee).length;
            toast(`${r.imported} bills listed${fresh ? `, ${fresh} new payees waiting for your approval` : ""}.`);
            refresh();
            onDone();
          } catch (x) {
            const body = (x as { body?: { problems?: string[] } }).body;
            if (body?.problems) setProblems(body.problems);
            else setErr(errorText(x));
          } finally {
            setBusy(false);
          }
        }}
      />
      {busy && <p className="muted">Checking every line…</p>}
      {problems.length > 0 && (
        <div className="error" style={{ marginTop: 12 }}>
          Nothing was saved. Fix these lines and try again:
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      )}
      {err && <div className="error" style={{ marginTop: 12 }}>{err}</div>}
    </div>
  );
}

// ------------------------------------------------------------ export

export function ExportModal({ onClose }: { onClose: () => void }) {
  const { company } = useCompany();
  const [period, setPeriod] = useState("month");
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Export to Excel" sub="The treasury report: Summary, Activity, Ledger, Upcoming, Forecast, Payees, Bills, Rule changes and Accounts." onClose={onClose}>
      <div className="field">
        <label>Period</label>
        <div className="tabs">
          {[["month", "This month"], ["lastmonth", "Last month"], ["30d", "Last 30 days"], ["all", "All time"]].map(([k, l]) => (
            <button key={k} className={period === k ? "on" : ""} onClick={() => setPeriod(k!)}>{l}</button>
          ))}
        </div>
      </div>
      <div className="foot">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button
          className="btn primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await api.downloadReport(company.id, period);
              onClose();
            } catch (e) {
              toast(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Preparing…" : "Download .xlsx"}
        </button>
      </div>
    </Modal>
  );
}
