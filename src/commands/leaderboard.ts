import { Telegraf } from 'telegraf';
import db from '../services/db';
import { ensureAccess, InlineAction } from '../services/access';

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const fmtBold = (s: string) => `<b>${escapeHtml(s)}</b>`;
const fmtPre = (s: string) => `<pre>${escapeHtml(s)}</pre>`;

function formatLines(rows: { player: string; total: number }[]) {
  return rows.map((r, i) => {
    const sign = r.total >= 0 ? '+' : '';
    return `${String(i + 1).padStart(2, ' ')}. ${r.player}: ${sign}${r.total}`;
  });
}

export function register(bot: Telegraf) {
  const handler = async (ctx: any) => {
    if (!ensureAccess(ctx, 'admin', '/leaderboard')) return;
    if (ctx.updateType === 'callback_query' && 'answerCbQuery' in ctx) {
      await ctx.answerCbQuery().catch(() => {});
    }
    const chatId = Number(ctx.chat?.id);
    const rows = db
      .prepare(
        `SELECT player, SUM(delta) AS total
         FROM game_players
         WHERE chat_id = ?
         GROUP BY player
         ORDER BY total DESC
         LIMIT 20`
      )
      .all(chatId) as { player: string; total: number }[];

    if (!rows.length) {
      await ctx.reply('No results yet.', { parse_mode: 'HTML' });
      return;
    }

    const out = `🏆 ${fmtBold('Leaderboard (KZT)')}\n${fmtPre(formatLines(rows).join('\n'))}`;
    await ctx.reply(out, { parse_mode: 'HTML' });
  };

  bot.command('leaderboard', handler);
  bot.action(InlineAction.SHOW_LEADERBOARD, handler);
}

