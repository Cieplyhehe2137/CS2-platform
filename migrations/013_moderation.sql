-- Ukryty turniej widzą tylko jego organizatorzy i administrator; powód jest dla nich.
ALTER TABLE tournaments ADD COLUMN hidden_reason VARCHAR(300) NULL;

-- Tylko sprawy do załatwienia: decyzja administratora kasuje zgłoszenie razem z treścią.
CREATE TABLE content_reports (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reporter_id INT UNSIGNED NOT NULL,
  -- Dokładnie jedno z dwóch.
  team_id INT UNSIGNED NULL,
  tournament_id INT UNSIGNED NULL,
  reason VARCHAR(500) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  UNIQUE KEY one_report_per_team (reporter_id, team_id),
  UNIQUE KEY one_report_per_tournament (reporter_id, tournament_id),
  CONSTRAINT content_reports_reporter FOREIGN KEY (reporter_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT content_reports_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
  CONSTRAINT content_reports_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

CREATE TABLE organizer_requests (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  note VARCHAR(500) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  -- NULL: czeka na decyzję. Przyjęty wniosek znika.
  rejected_at DATETIME NULL,
  CONSTRAINT organizer_requests_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

CREATE TABLE moderation_log (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  actor_id INT UNSIGNED NULL,
  action VARCHAR(32) NOT NULL,
  -- Gracz jako konto, nigdy z nicku, żeby nick zniknął razem z kontem. Drużyna i turniej z nazwy.
  user_id INT UNSIGNED NULL,
  subject VARCHAR(200) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  CONSTRAINT moderation_log_actor FOREIGN KEY (actor_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT moderation_log_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
