import db from '../services/db';

export const upsertBalance = db.prepare(
  `INSERT INTO balances (chat_id, player, points, updated_at)
   VALUES (?, ?, ?, ?)
   ON CONFLICT(chat_id, player) DO UPDATE SET points=excluded.points, updated_at=excluded.updated_at`
);

export const getBalance = db.prepare(
  `SELECT points FROM balances WHERE chat_id = ? AND player = ?`
);

