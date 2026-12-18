ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN birth_date TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN city TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN state TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN ibge_city_code TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN profile_version INTEGER NOT NULL DEFAULT 0 CHECK (profile_version >= 0);
ALTER TABLE users ADD COLUMN platform_role TEXT NOT NULL DEFAULT '' CHECK (platform_role IN ('', 'superadmin'));
ALTER TABLE users ADD COLUMN failed_login_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0);
ALTER TABLE users ADD COLUMN locked_until TEXT;
ALTER TABLE professionals ADD COLUMN specialty TEXT NOT NULL DEFAULT '';
ALTER TABLE professionals ADD COLUMN address TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'admin'));

CREATE TABLE account_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  created_at TEXT NOT NULL
);
CREATE INDEX account_challenges_active ON account_challenges(user_id, purpose, expires_at);

CREATE TABLE admin_mfa (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  encrypted_secret TEXT NOT NULL,
  nonce TEXT NOT NULL,
  enabled_at TEXT NOT NULL
);
