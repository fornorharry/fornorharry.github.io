-- What a Roblox game would log: who joined when, and every change to anyone's coins.
CREATE TABLE players  (id INTEGER PRIMARY KEY, first_seen TEXT NOT NULL);
CREATE TABLE sessions (player INTEGER NOT NULL REFERENCES players, day TEXT NOT NULL, minutes INTEGER NOT NULL);
-- A ledger: rows are only ever added. A balance is the sum of a player's rows.
CREATE TABLE ledger (
  id      INTEGER PRIMARY KEY,
  player  INTEGER NOT NULL REFERENCES players,
  day     TEXT NOT NULL,
  reason  TEXT NOT NULL,               -- quest, shop, trade, daily ...
  amount  INTEGER NOT NULL,            -- positive in, negative out
  trade   INTEGER                      -- the same number on both sides of a trade
);
CREATE INDEX sessions_by_player ON sessions (player, day);
CREATE INDEX ledger_by_player   ON ledger (player, id);
CREATE INDEX ledger_by_trade    ON ledger (trade) WHERE trade IS NOT NULL;
