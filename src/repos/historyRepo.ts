import db from '../services/db';

// Returns recent winner performance metrics for a chat, most recent first.
// Metric definition mirrors badge.computeMetric but uses KZT so the ratio cancels conversion:
// metric = (winner_delta_kzt / total_buyins_kzt) * sqrt(players/4)
export function getWinnerMetrics(chatId: number, maxGameIdExclusive?: number, limit: number = 500): number[] {
  const rows = db.prepare(
    `SELECT w.delta AS delta_kzt, agg.total_pos AS total_pos_kzt, agg.players AS players
     FROM game_players w
     JOIN (
       SELECT chat_id, game_id,
              SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS total_pos,
              COUNT(*) AS players
       FROM game_players
       WHERE chat_id = ?
         AND (? IS NULL OR game_id < ?)
       GROUP BY chat_id, game_id
     ) agg
       ON agg.chat_id = w.chat_id AND agg.game_id = w.game_id
     WHERE w.chat_id = ?
       AND (? IS NULL OR w.game_id < ?)
       AND w.delta > 0
       AND agg.total_pos > 0
     ORDER BY w.game_id DESC, w.id DESC
     LIMIT ?`
  ).all(chatId, maxGameIdExclusive ?? null, maxGameIdExclusive ?? null, chatId, maxGameIdExclusive ?? null, maxGameIdExclusive ?? null, limit) as { delta_kzt: number; total_pos_kzt: number; players: number }[];

  const metrics: number[] = [];
  for (const r of rows) {
    const players = Math.max(1, r.players);
    const total = Math.max(1, r.total_pos_kzt);
    const frac = r.delta_kzt / total;
    const scale = Math.sqrt(players / 4);
    const m = frac * scale;
    if (Number.isFinite(m) && m > 0) metrics.push(m);
  }
  return metrics;
}

