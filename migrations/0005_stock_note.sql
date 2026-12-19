ALTER TABLE stock_movements ADD COLUMN note text CHECK (char_length(note) <= 300);
