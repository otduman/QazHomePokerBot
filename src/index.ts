import dotenv from 'dotenv';
dotenv.config();

import { Telegraf } from 'telegraf';
import db from './services/db';

import * as cmdLink from './commands/link'; // modular /link
import * as cmdLeaderboard from './commands/leaderboard';
import * as cmdBalances from './commands/balances';
import * as cmdHistory from './commands/history';
import * as cmdRatings from './commands/ratings';
import * as cmdHelp from './commands/help';
import * as cmdProfile from './commands/profile';
import * as cmdBank from './commands/bank';
import * as cmdResults from './commands/results';

// Scope/locks
const OWNER_TG_ID = process.env.OWNER_TG_ID ? Number(process.env.OWNER_TG_ID) : null;
const LOCK_CHAT = process.env.GROUP_CHAT_ID ? Number(process.env.GROUP_CHAT_ID) : null;

// ---------- DB ----------
// runMigrations now happens inside services/db.ts

// Note: Prepared statements for CRUD are defined in individual command modules
// ELO logic lives in commands/results.ts

// ---------- Bot ----------
const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error('Missing TELEGRAM_BOT_TOKEN in .env');
  process.exit(1);
}
const bot = new Telegraf(token);

cmdLink.register(bot);
cmdLeaderboard.register(bot);
cmdBalances.register(bot);
cmdHistory.register(bot);
cmdRatings.register(bot);
cmdHelp.register(bot);
cmdProfile.register(bot);
cmdBank.register(bot);
cmdResults.register(bot);

function ensureAllowedChat(chatId: number | undefined | null): boolean {
  if (!LOCK_CHAT) return true;
  return chatId != null && Number(chatId) === LOCK_CHAT;
}
function ensureOwner(userId: number | undefined | null): boolean {
  if (!OWNER_TG_ID) return true; // if not set, allow everyone
  return userId != null && Number(userId) === OWNER_TG_ID;
}
function guard(ctx: any): boolean {
  if (!ensureAllowedChat(ctx.chat?.id)) return false;
  if (!ensureOwner(ctx.from?.id)) return false;
  return true;
}

// Parsing/formatting lives in commands/results.ts

// ---------- Commands ----------
bot.start((ctx) => {
  if (!guard(ctx)) return;
  ctx.reply('Home Poker Bot ready. Use /help for the format.', { parse_mode: 'HTML' });
});

// ---------- Run ----------
bot.launch().then(() => console.log('Bot running…'));
const shutdown = (signal: 'SIGINT'|'SIGTERM') => { try { bot.stop(signal); } catch {} try { db.close(); } catch {} };
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
