-- Statystyki graczy z map rozegranych na serwerze CS2. Osobno od server_matches,
-- bo mają zostać także po usunięciu serwera z turnieju.
CREATE TABLE map_stats (
  stage_id INT UNSIGNED NOT NULL,
  match_key VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  map_index TINYINT UNSIGNED NOT NULL,
  team_a INT UNSIGNED NOT NULL,
  team_b INT UNSIGNED NOT NULL,
  map VARCHAR(20) NOT NULL,
  score_a SMALLINT UNSIGNED NOT NULL,
  score_b SMALLINT UNSIGNED NOT NULL,
  -- Suma dla każdego gracza, z niej czytają tabele i ranking.
  players JSON NOT NULL,
  -- Stan po każdej rundzie, potrzebny po cofnięciu mapy.
  rounds JSON NOT NULL,
  PRIMARY KEY (stage_id, match_key, map_index),
  CONSTRAINT map_stats_stage FOREIGN KEY (stage_id) REFERENCES stages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
