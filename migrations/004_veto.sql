-- Siedem map, z których drużyny banują i wybierają. NULL oznacza turniej bez veta na stronie.
ALTER TABLE tournaments ADD COLUMN map_pool JSON NULL;

-- Ruchy po kolei; kto je wykonał i co jest dalej, wynika z zasad w src/shared/veto.ts.
-- Drużyny są zapisane, bo korekta wcześniejszego wyniku może wstawić do meczu inne.
CREATE TABLE match_vetoes (
  stage_id INT UNSIGNED NOT NULL,
  match_key VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  team_a INT UNSIGNED NOT NULL,
  team_b INT UNSIGNED NOT NULL,
  moves JSON NOT NULL,
  PRIMARY KEY (stage_id, match_key),
  CONSTRAINT match_vetoes_stage FOREIGN KEY (stage_id) REFERENCES stages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
