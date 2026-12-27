-- Mogą w turnieju wszystko to, co właściciel, oprócz usunięcia go i zmiany tej listy.
CREATE TABLE tournament_co_organizers (
  tournament_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (tournament_id, user_id),
  CONSTRAINT tournament_co_organizers_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE,
  CONSTRAINT tournament_co_organizers_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
