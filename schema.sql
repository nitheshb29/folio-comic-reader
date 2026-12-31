CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, body TEXT NOT NULL, rev INTEGER NOT NULL, expires INTEGER);
CREATE INDEX IF NOT EXISTS expiry ON records(expires);

CREATE TABLE IF NOT EXISTS pairing_codes (code TEXT PRIMARY KEY, invite TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pairing_code_expiry ON pairing_codes(expires);
CREATE TABLE IF NOT EXISTS pairing_limits (id TEXT PRIMARY KEY, hits INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pairing_limit_expiry ON pairing_limits(expires);
