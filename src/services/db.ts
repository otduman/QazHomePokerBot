// src/services/db.ts
import Database from 'better-sqlite3';

import { CONFIG } from '../config';
import { runMigrations } from '../migrations/schema';

export const db = new Database(CONFIG.DB_PATH, { verbose: undefined });

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

runMigrations(db);

export default db;
