-- Local D1 foundation. No legacy data is imported.
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('client', 'professional', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
  password_hash TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (email = lower(trim(email)))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX sessions_user_expiry ON sessions(user_id, expires_at);

CREATE TABLE professionals (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  slug TEXT NOT NULL COLLATE NOCASE UNIQUE,
  publication_status TEXT NOT NULL DEFAULT 'pending' CHECK (publication_status IN ('pending', 'published', 'suspended')),
  bio TEXT NOT NULL DEFAULT '',
  min_advance_minutes INTEGER NOT NULL DEFAULT 0 CHECK (min_advance_minutes >= 0),
  max_advance_days INTEGER NOT NULL DEFAULT 45 CHECK (max_advance_days BETWEEN 1 AND 365),
  UNIQUE(user_id, slug)
);

CREATE TABLE services (
  id TEXT PRIMARY KEY,
  professional_id TEXT NOT NULL REFERENCES professionals(user_id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 1440),
  buffer_minutes INTEGER NOT NULL DEFAULT 0 CHECK (buffer_minutes BETWEEN 0 AND 1440),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  UNIQUE(id, professional_id)
);
CREATE INDEX services_professional_enabled ON services(professional_id, enabled);

CREATE TABLE business_hours (
  id TEXT PRIMARY KEY,
  professional_id TEXT NOT NULL REFERENCES professionals(user_id) ON DELETE RESTRICT,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_minute INTEGER NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute INTEGER NOT NULL CHECK (end_minute BETWEEN 1 AND 1440),
  break_start_minute INTEGER,
  break_end_minute INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  CHECK (start_minute < end_minute),
  CHECK ((break_start_minute IS NULL AND break_end_minute IS NULL) OR
    (break_start_minute >= start_minute AND break_start_minute < break_end_minute AND break_end_minute <= end_minute))
);
CREATE INDEX business_hours_professional_day ON business_hours(professional_id, weekday);

CREATE TABLE schedule_exceptions (
  id TEXT PRIMARY KEY,
  professional_id TEXT NOT NULL REFERENCES professionals(user_id) ON DELETE RESTRICT,
  service_date TEXT NOT NULL CHECK (service_date GLOB '????-??-??'),
  kind TEXT NOT NULL CHECK (kind IN ('blocked', 'open')),
  start_minute INTEGER NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute INTEGER NOT NULL CHECK (end_minute BETWEEN 1 AND 1440),
  CHECK (start_minute < end_minute)
);
CREATE INDEX exceptions_professional_date ON schedule_exceptions(professional_id, service_date);

-- UTC instants are sortable ISO 8601 strings. The application resolves civil days in America/Sao_Paulo.
CREATE TABLE appointments (
  id TEXT PRIMARY KEY,
  professional_id TEXT NOT NULL REFERENCES professionals(user_id) ON DELETE RESTRICT,
  client_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  service_id TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  occupied_until TEXT NOT NULL,
  service_date TEXT NOT NULL CHECK (service_date GLOB '????-??-??'),
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'completed', 'cancelled', 'expired', 'no_show')),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (service_id, professional_id) REFERENCES services(id, professional_id) ON DELETE RESTRICT,
  UNIQUE(id, professional_id),
  CHECK (starts_at < ends_at AND ends_at <= occupied_until)
);
CREATE INDEX appointments_professional_interval ON appointments(professional_id, starts_at, occupied_until);
CREATE INDEX appointments_client_recent ON appointments(client_id, starts_at DESC, id DESC);
CREATE INDEX appointments_professional_date ON appointments(professional_id, service_date, starts_at);

CREATE TRIGGER appointments_no_overlap_insert BEFORE INSERT ON appointments
WHEN NEW.status = 'confirmed' AND EXISTS (
  SELECT 1 FROM appointments AS a
  WHERE a.professional_id = NEW.professional_id AND a.status = 'confirmed'
    AND a.starts_at < NEW.occupied_until AND NEW.starts_at < a.occupied_until
)
BEGIN SELECT RAISE(ABORT, 'APPOINTMENT_OVERLAP'); END;

CREATE TRIGGER appointments_no_overlap_update BEFORE UPDATE OF professional_id, starts_at, ends_at, occupied_until, status ON appointments
WHEN NEW.status = 'confirmed' AND EXISTS (
  SELECT 1 FROM appointments AS a
  WHERE a.professional_id = NEW.professional_id AND a.id <> OLD.id AND a.status = 'confirmed'
    AND a.starts_at < NEW.occupied_until AND NEW.starts_at < a.occupied_until
)
BEGIN SELECT RAISE(ABORT, 'APPOINTMENT_OVERLAP'); END;

CREATE TABLE idempotency_keys (
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  operation TEXT NOT NULL,
  request_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, operation, request_id)
);

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TEXT NOT NULL,
  lease_until TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX outbox_due ON outbox(status, next_attempt_at, id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO settings(key, value) VALUES
  ('timezone', 'America/Sao_Paulo'),
  ('max_advance_days', '45'),
  ('app_name', 'Agenda de Cortes'),
  ('waitlist.enabled', 'false'),
  ('loyalty.enabled', 'false');
