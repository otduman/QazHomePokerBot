import db from '../services/db';

export const upsertPlayerStats = db.prepare(`
  INSERT INTO player_stats (
    chat_id, player, best_win, best_win_game, best_win_created_at,
    longest_win_streak, current_win_streak, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(chat_id, player) DO UPDATE SET
    best_win = excluded.best_win,
    best_win_game = excluded.best_win_game,
    best_win_created_at = excluded.best_win_created_at,
    longest_win_streak = excluded.longest_win_streak,
    current_win_streak = excluded.current_win_streak,
    updated_at = excluded.updated_at
`);

export const getPlayerStats = db.prepare(`
  SELECT best_win, best_win_game, best_win_created_at, longest_win_streak, current_win_streak
  FROM player_stats
  WHERE chat_id = ? AND player = ?
`);

export const upsertGlobalStats = db.prepare(`
  INSERT INTO global_stats (chat_id, best_win, best_win_player, best_win_game, best_win_created_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(chat_id) DO UPDATE SET
    best_win = excluded.best_win,
    best_win_player = excluded.best_win_player,
    best_win_game = excluded.best_win_game,
    best_win_created_at = excluded.best_win_created_at
`);

export const getGlobalStats = db.prepare(`
  SELECT best_win, best_win_player, best_win_game, best_win_created_at
  FROM global_stats
  WHERE chat_id = ?
`);
