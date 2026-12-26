CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  address text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  license_no text NOT NULL DEFAULT '',
  logo bytea,
  logo_mime text,
  timezone text NOT NULL DEFAULT 'America/New_York',
  quote_prefix text NOT NULL DEFAULT 'RQ-',
  next_quote_no integer NOT NULL DEFAULT 1001,
  quote_valid_days integer NOT NULL DEFAULT 30 CHECK (quote_valid_days BETWEEN 1 AND 365),
  quote_terms text NOT NULL DEFAULT '',
  tax_rate integer NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND 30000), -- thousandths of a percent
  plan text NOT NULL DEFAULT 'proof' CHECK (plan IN ('proof','pilot','starter','growth','pro')),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES orgs(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('operator','contractor')),
  password_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((role = 'operator') = (org_id IS NULL))
);

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  acting_org_id uuid REFERENCES orgs(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE password_links (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  company text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT '',
  reports_per_month text NOT NULL DEFAULT '',
  message text NOT NULL DEFAULT '',
  handled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Everything below belongs to one contractor and is covered by row-level security.
-- Composite (org_id, id) foreign keys stop a row pointing at another contractor's row.

CREATE TABLE price_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  code text NOT NULL DEFAULT '',
  name text NOT NULL,
  unit text NOT NULL DEFAULT 'each',
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents BETWEEN 0 AND 100000000),
  taxable boolean NOT NULL DEFAULT false,
  every_quote boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (org_id, id)
);
CREATE INDEX ON price_items (org_id);

CREATE TABLE past_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  quote_ref text NOT NULL DEFAULT '',
  quote_date date,
  building text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  description text NOT NULL,
  amount_cents bigint,
  quote_id uuid,
  UNIQUE (org_id, id)
);
CREATE INDEX ON past_quotes (org_id);

CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  filename text NOT NULL,
  sha256 text NOT NULL,
  page_count integer NOT NULL,
  pages_text jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','ready','failed','reviewed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  error text,
  ai_model text,
  ai_input_tokens integer NOT NULL DEFAULT 0,
  ai_output_tokens integer NOT NULL DEFAULT 0,
  reader_notes text NOT NULL DEFAULT '',
  building text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT '',
  contact text NOT NULL DEFAULT '',
  inspection_date date,
  inspection_type text NOT NULL DEFAULT '',
  review_seconds integer NOT NULL DEFAULT 0,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, sha256)
);
CREATE INDEX ON reports (status, next_attempt_at);

CREATE TABLE report_files (
  report_id uuid PRIMARY KEY,
  org_id uuid NOT NULL,
  bytes bytea NOT NULL,
  FOREIGN KEY (org_id, report_id) REFERENCES reports(org_id, id) ON DELETE CASCADE
);

CREATE TABLE findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  report_id uuid NOT NULL,
  position integer NOT NULL,
  source text NOT NULL CHECK (source IN ('ai','person')),
  page integer NOT NULL CHECK (page >= 1),
  evidence text NOT NULL DEFAULT '',
  evidence_check text NOT NULL CHECK (evidence_check IN ('found','not_found','no_text','person')),
  system text NOT NULL,
  title text NOT NULL,
  location text NOT NULL DEFAULT '',
  severity text NOT NULL CHECK (severity IN ('impairment','critical','noncritical','not_stated')),
  code_ref text NOT NULL DEFAULT '',
  scope text NOT NULL DEFAULT '',
  work_type text NOT NULL CHECK (work_type IN ('priceable','needs_detail','site_visit')),
  question text NOT NULL DEFAULT '',
  quantity_note text NOT NULL DEFAULT '',
  match_status text NOT NULL CHECK (match_status IN ('unquoted','quoted','unclear')),
  match_reason text NOT NULL DEFAULT '',
  matched_quote_id uuid,
  review text NOT NULL DEFAULT 'pending' CHECK (review IN ('pending','approved','dismissed')),
  dismiss_reason text NOT NULL DEFAULT '',
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, report_id) REFERENCES reports(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, matched_quote_id) REFERENCES past_quotes(org_id, id) ON DELETE SET NULL (matched_quote_id)
);
CREATE INDEX ON findings (org_id, report_id);

CREATE TABLE finding_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  finding_id uuid NOT NULL,
  price_item_id uuid NOT NULL,
  position integer NOT NULL,
  qty_x100 bigint CHECK (qty_x100 > 0 AND qty_x100 <= 10000000),
  FOREIGN KEY (org_id, finding_id) REFERENCES findings(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, price_item_id) REFERENCES price_items(org_id, id) ON DELETE CASCADE
);
CREATE INDEX ON finding_lines (org_id, finding_id);

CREATE TABLE quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  report_id uuid NOT NULL,
  number text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ready','approved','sent','won','lost')),
  recipient text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  open_items jsonb NOT NULL DEFAULT '[]',
  tax_rate integer NOT NULL,
  subtotal_cents bigint NOT NULL DEFAULT 0,
  tax_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL DEFAULT 0,
  issuer jsonb,
  approved_on date,
  valid_until date,
  approval_note text NOT NULL DEFAULT '',
  sent_on date,
  closed_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, number),
  UNIQUE (org_id, report_id),
  FOREIGN KEY (org_id, report_id) REFERENCES reports(org_id, id) ON DELETE CASCADE
);

CREATE TABLE quote_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  finding_id uuid,
  position integer NOT NULL,
  heading text NOT NULL DEFAULT '',
  description text NOT NULL,
  qty_x100 bigint NOT NULL CHECK (qty_x100 > 0 AND qty_x100 <= 10000000),
  unit text NOT NULL,
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents BETWEEN 0 AND 100000000),
  taxable boolean NOT NULL,
  total_cents bigint NOT NULL,
  FOREIGN KEY (org_id, quote_id) REFERENCES quotes(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, finding_id) REFERENCES findings(org_id, id) ON DELETE SET NULL (finding_id)
);
CREATE INDEX ON quote_lines (org_id, quote_id);

ALTER TABLE past_quotes ADD FOREIGN KEY (org_id, quote_id) REFERENCES quotes(org_id, id) ON DELETE CASCADE;

CREATE TABLE followups (
  org_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  day integer NOT NULL CHECK (day IN (3,7,14)),
  done_on date NOT NULL,
  PRIMARY KEY (quote_id, day),
  FOREIGN KEY (org_id, quote_id) REFERENCES quotes(org_id, id) ON DELETE CASCADE
);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  who text NOT NULL,
  action text NOT NULL,
  detail text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_log (org_id, id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['price_items','past_quotes','reports','report_files','findings','finding_lines','quotes','quote_lines','followups','audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY own_org ON %I
      USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid OR current_setting('app.system', true) = 'on')
      WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid OR current_setting('app.system', true) = 'on')$p$, t);
  END LOOP;
END $$;
