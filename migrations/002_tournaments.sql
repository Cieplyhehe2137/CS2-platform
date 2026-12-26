CREATE TABLE tournaments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_id INT UNSIGNED NOT NULL,
  game VARCHAR(16) NOT NULL DEFAULT 'cs2',
  slug VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  name VARCHAR(60) NOT NULL,
  rules TEXT NOT NULL,
  status ENUM('draft', 'published', 'running', 'finished') NOT NULL DEFAULT 'draft',
  max_teams TINYINT UNSIGNED NOT NULL,
  registration_ends_at DATETIME NOT NULL,
  starts_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  CONSTRAINT tournaments_owner FOREIGN KEY (owner_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

CREATE TABLE stages (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tournament_id INT UNSIGNED NOT NULL,
  position TINYINT UNSIGNED NOT NULL,
  format VARCHAR(32) NOT NULL,
  config JSON NOT NULL,
  UNIQUE KEY stages_position (tournament_id, position),
  CONSTRAINT stages_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

CREATE TABLE registrations (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tournament_id INT UNSIGNED NOT NULL,
  team_id INT UNSIGNED NOT NULL,
  status ENUM('pending', 'accepted', 'rejected') NOT NULL DEFAULT 'pending',
  -- Tylko kolejność: po wypisaniu drużyny mogą zostać luki.
  seed INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
  UNIQUE KEY registrations_team (tournament_id, team_id),
  UNIQUE KEY registrations_tournament (id, tournament_id),
  CONSTRAINT registrations_tournament_fk FOREIGN KEY (tournament_id) REFERENCES tournaments (id) ON DELETE CASCADE,
  CONSTRAINT registrations_team_fk FOREIGN KEY (team_id) REFERENCES teams (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;

-- Kopia składu z chwili zgłoszenia. tournament_id jest tu po to, żeby baza sama
-- pilnowała, że gracz występuje w turnieju tylko w jednej drużynie.
CREATE TABLE registration_players (
  registration_id INT UNSIGNED NOT NULL,
  tournament_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  role ENUM('player', 'substitute') NOT NULL,
  PRIMARY KEY (registration_id, user_id),
  UNIQUE KEY registration_players_once (tournament_id, user_id),
  CONSTRAINT registration_players_registration FOREIGN KEY (registration_id, tournament_id)
    REFERENCES registrations (id, tournament_id) ON DELETE CASCADE,
  CONSTRAINT registration_players_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
