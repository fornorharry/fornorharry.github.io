-- Of the players who joined in each week, how many came back 1, 2, 3 ... weeks later?
WITH cohort AS (
  SELECT id AS player, CAST((julianday(first_seen) - julianday('2026-09-07')) / 7 AS INTEGER) AS week
  FROM players
),
active AS (
  SELECT DISTINCT player, CAST((julianday(day) - julianday('2026-09-07')) / 7 AS INTEGER) AS week
  FROM sessions
),
size AS (SELECT week, COUNT(*) AS players FROM cohort GROUP BY week)
SELECT c.week AS joined, a.week - c.week AS later, s.players,
       ROUND(100.0 * COUNT(*) / s.players, 1) AS percent
FROM cohort c
JOIN active a USING (player)
JOIN size s ON s.week = c.week
WHERE a.week >= c.week
GROUP BY c.week, later
ORDER BY c.week, later;
