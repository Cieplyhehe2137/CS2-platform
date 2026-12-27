-- `ends_at` to plan organizatora, a `finished_at` chwila, w której zapadł ostatni wynik.
ALTER TABLE tournaments
  ADD COLUMN description TEXT NULL,
  ADD COLUMN prizes JSON NULL,
  ADD COLUMN ends_at DATETIME NULL,
  ADD COLUMN finished_at DATETIME NULL;

-- Dla turniejów zakończonych wcześniej najbliższa prawdy jest ostatnia zapisana zmiana.
UPDATE tournaments t SET finished_at = (SELECT MAX(created_at) FROM audit_log a WHERE a.tournament_id = t.id)
WHERE t.status = 'finished';

-- Osobno, żeby zwykłe odczyty turniejów nie ciągnęły obrazków.
CREATE TABLE tournament_images (
  tournament_id INT UNSIGNED NOT NULL PRIMARY KEY,
  mime VARCHAR(16) NOT NULL,
  version CHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  data MEDIUMBLOB NOT NULL,
  CONSTRAINT tournament_images_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
