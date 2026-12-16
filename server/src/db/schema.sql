-- Countersign schema. Money is always in minor units (kobo, pesewas, cents) in BIGINT; companies.currency says which. Times are timestamptz.

CREATE TABLE IF NOT EXISTS companies (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 text NOT NULL,
  owner_user_id        text NOT NULL,
  owner_email          text,
  -- The owner's line: what the agent may do alone.
  per_payment_cap      bigint NOT NULL DEFAULT 0 CHECK (per_payment_cap >= 0),
  daily_cap            bigint NOT NULL DEFAULT 0 CHECK (daily_cap >= 0),
  cash_buffer          bigint NOT NULL DEFAULT 0 CHECK (cash_buffer >= 0),
  paused               boolean NOT NULL DEFAULT false,
  telegram_chat_id     text,
  created_at           timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE companies ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'NGN';
CREATE INDEX IF NOT EXISTS companies_owner ON companies (owner_user_id);

CREATE TABLE IF NOT EXISTS payees (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES companies(id),
  display_name         text NOT NULL,          -- what the owner or invoice calls them
  bank_code            text NOT NULL,
  account_number       text NOT NULL,
  resolved_name        text,                   -- the name the bank has on the account
  name_check           text NOT NULL CHECK (name_check IN ('match', 'mismatch', 'acknowledged', 'unavailable')),
  status               text NOT NULL CHECK (status IN ('unknown', 'allowed', 'blocked')),
  recipient_ref        text,                   -- provider's recipient id, if it needs one
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, bank_code, account_number)
);

CREATE TABLE IF NOT EXISTS bills (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES companies(id),
  payee_id             uuid NOT NULL REFERENCES payees(id),
  amount               bigint NOT NULL CHECK (amount > 0),
  first_due            timestamptz NOT NULL,
  interval_months      integer NOT NULL DEFAULT 0 CHECK (interval_months >= 0),  -- 0 = one-off
  periods              integer CHECK (periods IS NULL OR periods > 0),         -- NULL = until cancelled
  memo                 text NOT NULL DEFAULT '',
  critical             boolean NOT NULL DEFAULT false,  -- payroll, rent: paid first, never held back
  active               boolean NOT NULL DEFAULT true,
  source               text NOT NULL DEFAULT 'manual',   -- manual | invoice | import
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (interval_months > 0 OR periods IS NULL OR periods = 1)
);
CREATE INDEX IF NOT EXISTS bills_company ON bills (company_id);

CREATE TABLE IF NOT EXISTS payments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES companies(id),
  bill_id              uuid NOT NULL REFERENCES bills(id),
  period               integer NOT NULL CHECK (period >= 0),
  payee_id             uuid NOT NULL REFERENCES payees(id),
  amount               bigint NOT NULL CHECK (amount > 0),
  paid_by              text NOT NULL CHECK (paid_by IN ('agent', 'owner')),
  proposal_id          uuid,
  reference            text NOT NULL UNIQUE,   -- sent to the provider; idempotency key
  status               text NOT NULL CHECK (status IN ('pending', 'success', 'failed', 'reversed')),
  provider_status      text,
  note                 text NOT NULL DEFAULT '',
  failure_reason       text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
-- A bill period can be paid at most once: only failed or reversed payments free it again.
CREATE UNIQUE INDEX IF NOT EXISTS payments_once
  ON payments (bill_id, period) WHERE status IN ('pending', 'success');
CREATE INDEX IF NOT EXISTS payments_company_time ON payments (company_id, created_at);

CREATE TABLE IF NOT EXISTS proposals (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES companies(id),
  bill_id              uuid NOT NULL REFERENCES bills(id),
  period               integer NOT NULL CHECK (period >= 0),
  reason_code          text NOT NULL,
  note                 text NOT NULL DEFAULT '',
  status               text NOT NULL CHECK (status IN ('open', 'approved', 'rejected', 'closed')),
  decided_by           text,
  decision_note        text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  decided_at           timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS proposals_one_open
  ON proposals (bill_id, period) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS proposals_company ON proposals (company_id, status);

CREATE TABLE IF NOT EXISTS agent_tokens (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES companies(id),
  token_hash           text NOT NULL UNIQUE,   -- sha256 of the token; the token itself is shown once
  label                text NOT NULL DEFAULT 'agent',
  expires_at           timestamptz NOT NULL,
  revoked_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telegram_links (
  code                 text PRIMARY KEY,       -- one-time code the owner sends to the bot
  company_id           uuid NOT NULL REFERENCES companies(id),
  expires_at           timestamptz NOT NULL,
  used_at              timestamptz
);

-- Every decision and change, in order. Rows can be added, never changed or removed.
CREATE TABLE IF NOT EXISTS audit_log (
  id                   bigserial PRIMARY KEY,
  company_id           uuid NOT NULL REFERENCES companies(id),
  actor                text NOT NULL,          -- owner:<user id> | agent:<token id> | system | telegram:<chat id>
  action               text NOT NULL,
  detail               jsonb NOT NULL DEFAULT '{}'::jsonb,
  at                   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_company ON audit_log (company_id, id);

CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_no_change ON audit_log;
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();

-- When the agent last called the API with its key (added after the first release).
ALTER TABLE agent_tokens ADD COLUMN IF NOT EXISTS last_used_at timestamptz;

-- Alerts already sent (a key per situation), so a sweep never repeats itself.
CREATE TABLE IF NOT EXISTS alerts_sent (
  company_id           uuid NOT NULL REFERENCES companies(id),
  key                  text NOT NULL,
  sent_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, key)
);
ALTER TABLE bills ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'NGN';
