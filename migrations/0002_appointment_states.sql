-- Align persisted states with Appointments.gs. This additive migration follows the already applied 0001.
ALTER TABLE appointments RENAME TO appointments_v1;
DROP TRIGGER appointments_no_overlap_insert;
DROP TRIGGER appointments_no_overlap_update;

CREATE TABLE appointments (
  id TEXT PRIMARY KEY,
  professional_id TEXT NOT NULL REFERENCES professionals(user_id) ON DELETE RESTRICT,
  client_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  service_id TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  occupied_until TEXT NOT NULL,
  service_date TEXT NOT NULL CHECK (service_date GLOB '????-??-??'),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'expired', 'no_show')),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (service_id, professional_id) REFERENCES services(id, professional_id) ON DELETE RESTRICT,
  UNIQUE(id, professional_id),
  CHECK (starts_at < ends_at AND ends_at <= occupied_until)
);
INSERT INTO appointments SELECT * FROM appointments_v1;
DROP TABLE appointments_v1;
CREATE INDEX appointments_professional_interval ON appointments(professional_id, starts_at, occupied_until);
CREATE INDEX appointments_client_recent ON appointments(client_id, starts_at DESC, id DESC);
CREATE INDEX appointments_professional_date ON appointments(professional_id, service_date, starts_at);

CREATE TRIGGER appointments_no_overlap_insert BEFORE INSERT ON appointments
WHEN NEW.status IN ('scheduled', 'confirmed') AND EXISTS (
  SELECT 1 FROM appointments AS a
  WHERE a.professional_id = NEW.professional_id AND a.status IN ('scheduled', 'confirmed')
    AND a.starts_at < NEW.occupied_until AND NEW.starts_at < a.occupied_until
)
BEGIN SELECT RAISE(ABORT, 'APPOINTMENT_OVERLAP'); END;

CREATE TRIGGER appointments_no_overlap_update BEFORE UPDATE OF professional_id, starts_at, ends_at, occupied_until, status ON appointments
WHEN NEW.status IN ('scheduled', 'confirmed') AND EXISTS (
  SELECT 1 FROM appointments AS a
  WHERE a.professional_id = NEW.professional_id AND a.id <> OLD.id AND a.status IN ('scheduled', 'confirmed')
    AND a.starts_at < NEW.occupied_until AND NEW.starts_at < a.occupied_until
)
BEGIN SELECT RAISE(ABORT, 'APPOINTMENT_OVERLAP'); END;
