-- Is the economy inflating? Coins made and spent each week, the total in circulation, and how
-- much of it the richest 1% hold.
WITH weekly AS (
  SELECT CAST((julianday(day) - julianday('2026-09-07')) / 7 AS INTEGER) AS week,
         SUM(MAX(amount, 0)) FILTER (WHERE trade IS NULL)  AS made,
         -SUM(MIN(amount, 0)) FILTER (WHERE trade IS NULL) AS spent,
         SUM(amount) AS net
  FROM ledger GROUP BY week
),
balance AS (
  SELECT player, SUM(amount) AS coins, PERCENT_RANK() OVER (ORDER BY SUM(amount)) AS rank
  FROM ledger GROUP BY player
)
SELECT week, made, spent,
       SUM(net) OVER (ORDER BY week) AS circulating,
       ROUND(100.0 * net / NULLIF(SUM(net) OVER (ORDER BY week) - net, 0), 1) AS growth_percent,
       (SELECT ROUND(100.0 * SUM(coins) FILTER (WHERE rank >= 0.99) / SUM(coins), 1) FROM balance) AS top_1_percent
FROM weekly ORDER BY week;
