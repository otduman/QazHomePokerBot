import db from '../services/db';

export const getRatingStmt = db.prepare(
  `SELECT rating FROM ratings WHERE chat_id = ? AND player = ?`
);

export const upsertRatingStmt = db.prepare(
  `INSERT INTO ratings (chat_id, player, rating, updated_at)
   VALUES (?, ?, ?, ?)
   ON CONFLICT(chat_id, player) DO UPDATE SET rating=excluded.rating, updated_at=excluded.updated_at`
);

export const insertRatingChangeStmt = db.prepare(
  `INSERT INTO rating_changes (chat_id, game_id, player, old_rating, new_rating, change)
   VALUES (?, ?, ?, ?, ?, ?)`
);

export function getRating(chatId: number, player: string, base: number): number {
  const row = getRatingStmt.get(chatId, player) as { rating: number } | undefined;
  return row ? row.rating : base;
}

export function writeRatingChanges(chatId: number, gameId: number, updates: { name: string; oldRating: number; newRating: number; }[]) {
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    for (const u of updates) {
      upsertRatingStmt.run(chatId, u.name, u.newRating, now);
      const change = u.newRating - u.oldRating;
      insertRatingChangeStmt.run(chatId, gameId, u.name, u.oldRating, u.newRating, change);
    }
  });
  tx();
}

