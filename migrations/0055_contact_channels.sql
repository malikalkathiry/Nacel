-- Per-person channel rows, pattern from Chatwoot contact_inboxes (MIT, app/models/contact_inbox.rb).
ALTER TABLE contact_identities
  ALTER COLUMN contact_id DROP NOT NULL,
  ADD COLUMN lead_id uuid,
  ADD COLUMN staff_id uuid,
  ADD COLUMN supplier_id uuid,
  ADD COLUMN is_primary boolean NOT NULL DEFAULT false,
  ADD FOREIGN KEY (workspace_id, lead_id) REFERENCES leads (workspace_id, id),
  ADD FOREIGN KEY (workspace_id, staff_id) REFERENCES staff_members (workspace_id, id),
  ADD FOREIGN KEY (workspace_id, supplier_id) REFERENCES suppliers (workspace_id, id),
  ADD CONSTRAINT contact_identities_owner_check
    CHECK (num_nonnulls(contact_id, lead_id, staff_id, supplier_id) = 1),
  DROP CONSTRAINT contact_identities_channel_check,
  ADD CONSTRAINT contact_identities_channel_check CHECK (channel IN (
    'shopee', 'tokopedia', 'tiktok_shop', 'toko', 'lainnya',
    'whatsapp', 'telepon', 'email', 'instagram', 'facebook', 'threads', 'tiktok'
  )),
  DROP CONSTRAINT contact_identities_handle_check,
  ADD CONSTRAINT contact_identities_handle_check
    CHECK (char_length(btrim(handle)) BETWEEN 1 AND 254 AND handle = lower(btrim(handle)));

DROP INDEX contact_identities_channel_handle_key;
CREATE UNIQUE INDEX contact_identities_channel_handle_key
  ON contact_identities (workspace_id, channel, lower(handle))
  WHERE contact_id IS NOT NULL AND channel IN ('shopee', 'tokopedia', 'tiktok_shop', 'toko', 'lainnya');
CREATE UNIQUE INDEX contact_identities_owner_value_key
  ON contact_identities (workspace_id, coalesce(contact_id, lead_id, staff_id, supplier_id), channel, lower(handle));
CREATE UNIQUE INDEX contact_identities_owner_primary_key
  ON contact_identities (workspace_id, coalesce(contact_id, lead_id, staff_id, supplier_id), channel)
  WHERE is_primary;
CREATE INDEX contact_identities_lead_idx ON contact_identities (workspace_id, lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX contact_identities_staff_idx ON contact_identities (workspace_id, staff_id) WHERE staff_id IS NOT NULL;
CREATE INDEX contact_identities_supplier_idx
  ON contact_identities (workspace_id, supplier_id) WHERE supplier_id IS NOT NULL;

ALTER TABLE staff_members ADD COLUMN email text CHECK (email IS NULL OR char_length(email) <= 254);
GRANT UPDATE (email) ON staff_members TO nacel_app;

ALTER TABLE sales_orders
  ADD COLUMN buyer_handle_kind text CHECK (buyer_handle_kind IN (
    'shopee', 'tokopedia', 'tiktok_shop', 'toko', 'lainnya',
    'whatsapp', 'telepon', 'email', 'instagram', 'facebook', 'threads', 'tiktok'
  )),
  ADD CONSTRAINT sales_orders_buyer_handle_kind_needs_handle
    CHECK (buyer_handle_kind IS NULL OR buyer_handle IS NOT NULL);

-- The migrator has no tenant policy, so FORCE would make these reads and writes see 0 rows silently.
ALTER TABLE contacts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE leads NO FORCE ROW LEVEL SECURITY;
ALTER TABLE staff_members NO FORCE ROW LEVEL SECURITY;
ALTER TABLE suppliers NO FORCE ROW LEVEL SECURITY;
ALTER TABLE contact_identities NO FORCE ROW LEVEL SECURITY;
ALTER TABLE sales_orders NO FORCE ROW LEVEL SECURITY;

UPDATE sales_orders SET buyer_handle_kind = channel WHERE buyer_handle IS NOT NULL;

WITH cleaned AS (
  SELECT workspace_id, id, regexp_replace(phone_e164, '[[:space:]().-]', '', 'g') AS digits
  FROM contacts
  WHERE phone_e164 IS NOT NULL AND phone_e164 !~ '^\+[1-9][0-9]{6,14}$'
), normalized AS (
  SELECT workspace_id, id,
    CASE
      WHEN digits LIKE '+%' THEN digits
      WHEN digits LIKE '62%' THEN '+' || digits
      WHEN digits LIKE '0%' THEN '+62' || substr(digits, 2)
      ELSE digits
    END AS phone
  FROM cleaned
)
UPDATE contacts c
SET phone_e164 = n.phone, version = c.version + 1, updated_at = now()
FROM normalized n
WHERE c.workspace_id = n.workspace_id AND c.id = n.id AND n.phone ~ '^\+[1-9][0-9]{6,14}$';

INSERT INTO contact_identities (workspace_id, contact_id, channel, handle, verified, is_primary, created_by_type)
SELECT workspace_id, id, 'telepon', btrim(left(lower(btrim(phone_e164)), 254)), false, true, 'system'
FROM contacts
WHERE phone_e164 IS NOT NULL AND phone_e164 !~ '^\+[1-9][0-9]{6,14}$' AND btrim(phone_e164) <> '';

UPDATE contacts
SET phone_e164 = NULL, version = version + 1, updated_at = now()
WHERE phone_e164 IS NOT NULL AND phone_e164 !~ '^\+[1-9][0-9]{6,14}$';

ALTER TABLE contacts
  ADD CONSTRAINT contacts_phone_e164_check CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{6,14}$');

UPDATE contact_identities ci
SET is_primary = true
FROM contacts c
WHERE ci.workspace_id = c.workspace_id AND ci.contact_id = c.id
  AND ci.channel = 'whatsapp' AND ci.handle = c.phone_e164;

INSERT INTO contact_identities
  (workspace_id, contact_id, lead_id, staff_id, supplier_id, channel, handle, verified, is_primary, created_by_type)
SELECT s.workspace_id, s.contact_id, s.lead_id, s.staff_id, s.supplier_id, s.channel, s.handle, true, true, 'system'
FROM (
  SELECT workspace_id, id AS contact_id, NULL::uuid AS lead_id, NULL::uuid AS staff_id, NULL::uuid AS supplier_id,
    'whatsapp' AS channel, phone_e164 AS handle FROM contacts WHERE phone_e164 IS NOT NULL
  UNION ALL
  SELECT workspace_id, id, NULL, NULL, NULL, 'email', lower(btrim(email)) FROM contacts
  WHERE char_length(btrim(email)) BETWEEN 1 AND 254
  UNION ALL
  SELECT workspace_id, NULL, id, NULL, NULL, 'whatsapp', phone_e164 FROM leads WHERE phone_e164 IS NOT NULL
  UNION ALL
  SELECT workspace_id, NULL, id, NULL, NULL, 'email', lower(btrim(email)) FROM leads
  WHERE char_length(btrim(email)) BETWEEN 1 AND 254
  UNION ALL
  SELECT workspace_id, NULL, NULL, id, NULL, 'whatsapp', phone_e164 FROM staff_members WHERE phone_e164 IS NOT NULL
  UNION ALL
  SELECT workspace_id, NULL, NULL, NULL, id, 'whatsapp', phone_e164 FROM suppliers WHERE phone_e164 IS NOT NULL
  UNION ALL
  SELECT workspace_id, NULL, NULL, NULL, id, 'email', lower(btrim(email)) FROM suppliers
  WHERE char_length(btrim(email)) BETWEEN 1 AND 254
) s
WHERE NOT EXISTS (
  SELECT 1 FROM contact_identities ci
  WHERE ci.workspace_id = s.workspace_id
    AND coalesce(ci.contact_id, ci.lead_id, ci.staff_id, ci.supplier_id)
      = coalesce(s.contact_id, s.lead_id, s.staff_id, s.supplier_id)
    AND ci.channel = s.channel
    AND lower(ci.handle) = s.handle
);

ALTER TABLE contacts FORCE ROW LEVEL SECURITY;
ALTER TABLE leads FORCE ROW LEVEL SECURITY;
ALTER TABLE staff_members FORCE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE ROW LEVEL SECURITY;
ALTER TABLE contact_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE sales_orders FORCE ROW LEVEL SECURITY;
