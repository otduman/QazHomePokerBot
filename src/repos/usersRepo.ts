import db from '../services/db';

export const upsertTgUser = db.prepare(
  `INSERT INTO tg_users (chat_id, tg_id, player, display_name, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?)
   ON CONFLICT(chat_id, tg_id) DO UPDATE SET player=excluded.player, display_name=excluded.display_name, updated_at=excluded.updated_at`
);

export const getTgUser = db.prepare(
  `SELECT player, display_name FROM tg_users WHERE chat_id = ? AND tg_id = ?`
);

