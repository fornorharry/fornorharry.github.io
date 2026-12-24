-- Finds item duplication. An honest trade moves coins from one player to the other, so the
-- two rows add up to zero. A duped one creates coins. Then the made-up coins are followed
-- through later trades, to find where they were passed on to.
WITH RECURSIVE bad AS (
  SELECT trade, SUM(amount) AS created
  FROM ledger WHERE trade IS NOT NULL
  GROUP BY trade HAVING SUM(amount) <> 0
),
tainted(player, since, hops) AS (
  SELECT l.player, l.id, 0
  FROM ledger l JOIN bad USING (trade)
  WHERE l.amount > 0
  UNION                                 -- not UNION ALL, so rings of traders end
  SELECT got.player, got.id, t.hops + 1
  FROM tainted t
  JOIN ledger gave ON gave.player = t.player AND gave.id > t.since AND gave.amount < 0 AND gave.trade IS NOT NULL
  JOIN ledger got  ON got.trade = gave.trade AND got.amount > 0
  WHERE t.hops < 4
)
SELECT player, MIN(hops) AS hops,
       (SELECT SUM(amount) FROM ledger WHERE ledger.player = tainted.player) AS balance
FROM tainted GROUP BY player ORDER BY hops, balance DESC;
