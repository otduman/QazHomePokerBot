import db from '../services/db';

export const insertBankMint = db.prepare(
  `INSERT INTO bank_mints (chat_id, created_at, game_id, points, sig, treasury_ata)
   VALUES (?, ?, ?, ?, ?, ?)`
);

