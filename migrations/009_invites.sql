-- Zapisy tylko na zaproszenie: drużyny nie zgłaszają się same.
ALTER TABLE tournaments ADD COLUMN invite_only BOOLEAN NOT NULL DEFAULT FALSE;

-- Jednorazowe linki. Przyjęte zaproszenie znika, bo drużyna jest już na liście.
CREATE TABLE tournament_invites (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tournament_id INT UNSIGNED NOT NULL,
  token CHAR(22) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  -- Widzi tylko organizator, żeby wiedzieć, komu wysłał link.
  note VARCHAR(60) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  CONSTRAINT tournament_invites_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
