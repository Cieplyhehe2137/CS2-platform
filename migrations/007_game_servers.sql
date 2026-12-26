-- Serwery CS2 turnieju. Hasło zdalnej konsoli nie wychodzi przez API.
CREATE TABLE game_servers (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tournament_id INT UNSIGNED NOT NULL,
  name VARCHAR(40) NOT NULL,
  address VARCHAR(120) NOT NULL,
  rcon_password VARCHAR(64) NOT NULL,
  CONSTRAINT game_servers_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

-- Mecz wczytany na serwer. Każde wczytanie to nowe id i nowy token, więc spóźnione
-- zdarzenia z poprzedniego do niczego nie pasują. Id jest zarazem numerem meczu w MatchZy.
CREATE TABLE server_matches (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  stage_id INT UNSIGNED NOT NULL,
  match_key VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  team_a INT UNSIGNED NOT NULL,
  team_b INT UNSIGNED NOT NULL,
  server_id INT UNSIGNED NOT NULL,
  token_hash BINARY(32) NOT NULL,
  phase ENUM('loading', 'loaded', 'live', 'ended') NOT NULL DEFAULT 'loading',
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  -- Wynik po każdej rundzie każdej mapy.
  maps JSON NOT NULL,
  UNIQUE KEY server_matches_once (stage_id, match_key),
  CONSTRAINT server_matches_stage FOREIGN KEY (stage_id) REFERENCES stages (id) ON DELETE CASCADE,
  CONSTRAINT server_matches_server FOREIGN KEY (server_id) REFERENCES game_servers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
