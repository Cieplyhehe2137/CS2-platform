ALTER TABLE registrations ADD COLUMN checked_in_at DATETIME NULL;
ALTER TABLE tournaments ADD COLUMN stream_url VARCHAR(200) NULL;

-- Sprawy organizacyjne meczu. Drużyny są zapisane jak w match_vetoes: gdy w meczu
-- zagra ktoś inny, wiersz znika, więc nowa drużyna nie dostanie cudzego hasła.
CREATE TABLE match_rooms (
  stage_id INT UNSIGNED NOT NULL,
  match_key VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  team_a INT UNSIGNED NOT NULL,
  team_b INT UNSIGNED NOT NULL,
  ready_a BOOLEAN NOT NULL DEFAULT FALSE,
  ready_b BOOLEAN NOT NULL DEFAULT FALSE,
  server_address VARCHAR(120) NULL,
  server_password VARCHAR(64) NULL,
  stream_url VARCHAR(200) NULL,
  -- Otwarte wezwanie sędziego; znika po załatwieniu.
  call_side ENUM('A', 'B') NULL,
  call_by INT UNSIGNED NULL,
  call_note VARCHAR(500) NULL,
  PRIMARY KEY (stage_id, match_key),
  CONSTRAINT match_rooms_stage FOREIGN KEY (stage_id) REFERENCES stages (id) ON DELETE CASCADE,
  CONSTRAINT match_rooms_caller FOREIGN KEY (call_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
