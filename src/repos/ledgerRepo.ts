import db from '../services/db';

export const insertLedger = db.prepare(
  `INSERT INTO ledger (chat_id, created_at, game_id, player, delta_kzt, points_awarded, note)
   VALUES (?, ?, ?, ?, ?, ?, ?)`
);

