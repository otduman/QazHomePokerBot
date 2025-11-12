import db from '../services/db';

export const insertGame = db.prepare(
  `INSERT INTO games (chat_id, created_at, table_name, raw_input, mismatch)
   VALUES (?, ?, ?, ?, ?)`
);

