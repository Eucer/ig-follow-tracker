-- Ya aplicado en la base D1 "ig-follow-tracker". Se deja como referencia.
CREATE TABLE IF NOT EXISTS accounts (
  username   TEXT PRIMARY KEY,
  added_at   INTEGER NOT NULL,
  full_name  TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS snapshots (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  username  TEXT NOT NULL,
  ts        INTEGER NOT NULL,
  followers INTEGER NOT NULL,
  following INTEGER NOT NULL,
  posts     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_snap_user_ts ON snapshots(username, ts);
INSERT OR IGNORE INTO accounts (username, added_at) VALUES ('westcol', unixepoch());
