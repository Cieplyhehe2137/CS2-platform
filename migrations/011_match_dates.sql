-- Czy kapitanowie mogą sami umawiać się na termin meczu.
ALTER TABLE tournaments ADD COLUMN captain_dates BOOLEAN NOT NULL DEFAULT TRUE;

-- Propozycja, na którą rywal jeszcze nie odpowiedział. Znika, gdy zmienią się drużyny albo mecz ruszy.
ALTER TABLE match_rooms
  ADD COLUMN proposal_side ENUM('A', 'B') NULL,
  ADD COLUMN proposal_at DATETIME NULL;
