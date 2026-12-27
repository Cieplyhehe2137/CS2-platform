-- Adres webhooka to sekret: kto go zna, może pisać na kanale.
ALTER TABLE tournaments ADD COLUMN discord_webhook VARCHAR(250) NULL;

-- Bez gotowej treści i nicków: nazwy drużyn i termin są czytane przy wyświetlaniu.
CREATE TABLE notifications (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  tournament_id INT UNSIGNED NOT NULL,
  kind VARCHAR(20) NOT NULL,
  stage_id INT UNSIGNED NULL,
  match_key VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
  -- Zgłoszenia drużyn, których dotyczy; bez klucza obcego, bo wycofane zgłoszenie znika.
  team_a INT UNSIGNED NULL,
  team_b INT UNSIGNED NULL,
  event_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  read_at DATETIME NULL,
  KEY notifications_of_user (user_id, id),
  KEY notifications_of_match (stage_id, match_key),
  KEY notifications_age (created_at),
  CONSTRAINT notifications_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT notifications_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE,
  CONSTRAINT notifications_stage FOREIGN KEY (stage_id) REFERENCES stages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

-- Wysłane przypomnienia, żeby żadne nie poszło dwa razy.
CREATE TABLE reminders (
  ref VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  tournament_id INT UNSIGNED NOT NULL,
  CONSTRAINT reminders_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

-- Kolejka wiadomości: zapis razem ze zmianą, wysyłka po niej.
CREATE TABLE discord_outbox (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tournament_id INT UNSIGNED NOT NULL,
  body VARCHAR(2000) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  CONSTRAINT discord_outbox_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
