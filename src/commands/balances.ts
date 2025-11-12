import { Telegraf } from 'telegraf';
import db from '../services/db';
import { ensureAccess, InlineAction } from '../services/access';

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const fmtBold = (s: string) => `<b>${escapeHtml(s)}</b>`;
const fmtPre = (s: string) => `<pre>${escapeHtml(s)}</pre>`;

function formatLines(rows: { player: string; points: number }[]) {
  return rows.map((r, i) => `${String(i + 1).padStart(2, ' ')}. ${r.player}: ${r.points}`);
}

export function register(bot: Telegraf) {
  const handler = async (ctx: any) => {
    if (!ensureAccess(ctx, 'admin', '/balances')) return;
    if (ctx.updateType === 'callback_query' && 'answerCbQuery' in ctx) {
      await ctx.answerCbQuery().catch(() => {});
    }
    const chatId = Number(ctx.chat?.id);
    const rows = db
      .prepare(
        `SELECT player, points FROM balances WHERE chat_id = ? ORDER BY points DESC LIMIT 20`
      )
      .all(chatId) as { player: string; points: number }[];

    if (!rows.length) {
      await ctx.reply('No balances yet.', { parse_mode: 'HTML' });
      return;
    }

    const out = `🏦 ${fmtBold('Bank balances (points)')}\n${fmtPre(formatLines(rows).join('\n'))}`;
    await ctx.reply(out, { parse_mode: 'HTML' });
  };

  bot.command('balances', handler);
  bot.action(InlineAction.SHOW_BALANCES, handler);
}
