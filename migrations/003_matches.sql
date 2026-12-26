-- Stan silnika: rozstawienie, pary, wyniki i wycofania. Drabinka i tabela są z niego
-- wyliczane, więc nie mają własnych tabel. NULL oznacza, że faza jeszcze nie ruszyła.
ALTER TABLE stages ADD COLUMN state JSON NULL;

CREATE TABLE match_schedule (
  stage_id INT UNSIGNED NOT NULL,
  match_key VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  scheduled_at DATETIME NOT NULL,
  PRIMARY KEY (stage_id, match_key),
  CONSTRAINT match_schedule_stage FOREIGN KEY (stage_id) REFERENCES stages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

CREATE TABLE result_reports (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  stage_id INT UNSIGNED NOT NULL,
  match_key VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  -- Strona meczu, której kapitan zgłosił wynik.
  side ENUM('A', 'B') NOT NULL,
  reported_by INT UNSIGNED NOT NULL,
  result JSON NOT NULL,
  -- superseded: zastąpione nowym zgłoszeniem albo decyzją organizatora.
  status ENUM('pending', 'disputed', 'confirmed', 'superseded') NOT NULL DEFAULT 'pending',
  note VARCHAR(500) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  KEY result_reports_match (stage_id, match_key),
  CONSTRAINT result_reports_stage FOREIGN KEY (stage_id) REFERENCES stages (id) ON DELETE CASCADE,
  CONSTRAINT result_reports_user FOREIGN KEY (reported_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

CREATE TABLE audit_log (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tournament_id INT UNSIGNED NOT NULL,
  actor_id INT UNSIGNED NOT NULL,
  action VARCHAR(32) NOT NULL,
  details JSON NOT NULL,
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  CONSTRAINT audit_log_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE,
  CONSTRAINT audit_log_actor FOREIGN KEY (actor_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
