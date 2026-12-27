-- Administrator może wyłączyć turniej z rankingu, np. testowy.
ALTER TABLE tournaments ADD COLUMN ranked BOOLEAN NOT NULL DEFAULT TRUE;
