import db from '../services/db';

export const insertGamePlayer = db.prepare(
  `INSERT INTO game_players (chat_id, game_id, player, delta) VALUES (?, ?, ?, ?)`
);

