import type Database from 'better-sqlite3';

export function runMigrations(db: Database.Database) {
  db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

/* Per-chat scoping */
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  table_name TEXT,
  raw_input TEXT NOT NULL,
  mismatch INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_games_chat ON games(chat_id);

CREATE TABLE IF NOT EXISTS game_players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  game_id INTEGER NOT NULL,
  player TEXT NOT NULL,
  delta INTEGER NOT NULL,
  FOREIGN KEY (game_id) REFERENCES games(id)
);
CREATE INDEX IF NOT EXISTS idx_gp_chat_player ON game_players(chat_id, player);

CREATE TABLE IF NOT EXISTS player_stats (
  chat_id INTEGER NOT NULL,
  player TEXT NOT NULL,
  best_win INTEGER NOT NULL DEFAULT 0,
  best_win_game INTEGER,
  best_win_created_at TEXT,
  longest_win_streak INTEGER NOT NULL DEFAULT 0,
  current_win_streak INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, player)
);
CREATE TABLE IF NOT EXISTS global_stats (
  chat_id INTEGER PRIMARY KEY,
  best_win INTEGER NOT NULL DEFAULT 0,
  best_win_player TEXT,
  best_win_game INTEGER,
  best_win_created_at TEXT
);

/* ELO scoped by chat */
CREATE TABLE IF NOT EXISTS ratings (
  chat_id INTEGER NOT NULL,
  player TEXT NOT NULL,
  rating REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, player)
);
CREATE TABLE IF NOT EXISTS rating_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  game_id INTEGER NOT NULL,
  player TEXT NOT NULL,
  old_rating REAL NOT NULL,
  new_rating REAL NOT NULL,
  change REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rc_chat_game ON rating_changes(chat_id, game_id);

/* Centralized bank scoped by chat */
CREATE TABLE IF NOT EXISTS balances (
  chat_id INTEGER NOT NULL,
  player TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, player)
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  game_id INTEGER NOT NULL,
  player TEXT NOT NULL,
  delta_kzt INTEGER NOT NULL,
  points_awarded INTEGER NOT NULL,
  note TEXT
);
CREATE TABLE IF NOT EXISTS bank_mints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  game_id INTEGER NOT NULL,
  points INTEGER NOT NULL,
  sig TEXT,
  treasury_ata TEXT
);

/* Telegram identity mapping per chat */
CREATE TABLE IF NOT EXISTS tg_users (
  chat_id INTEGER NOT NULL,
  tg_id INTEGER NOT NULL,
  player TEXT NOT NULL,
  display_name TEXT NOT NULL,
  wallet_address TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, tg_id)
);
`);
}
