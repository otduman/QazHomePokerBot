import { Telegraf } from 'telegraf';
import db from '../services/db';
import { ensureAccess, InlineAction } from '../services/access';

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const b = (s: string) => `<b>${esc(s)}</b>`;
const pre = (s: string) => `<pre>${esc(s)}</pre>`;

async function sendRatings(ctx: any) {
  const chatId = Number(ctx.chat?.id);
  const rows = db
    .prepare(
      `SELECT player, rating
       FROM ratings
       WHERE chat_id = ?
       ORDER BY rating DESC
       LIMIT 20`
    )
    .all(chatId) as { player: string; rating: number }[];

  if (!rows.length) {
    await ctx.reply('No ratings yet.', { parse_mode: 'HTML' });
    return;
  }

  const lines = rows.map(
    (r, i) => `${String(i + 1).padStart(2, ' ')}. ${r.player}: ${r.rating.toFixed(0)}`
  );

  const out = `📈 ${b('ELO Ratings')}\n${pre(lines.join('\n'))}`;
  await ctx.reply(out, { parse_mode: 'HTML' });
}

export function register(bot: Telegraf) {
  bot.command('elo', async (ctx) => {
    if (!ensureAccess(ctx, 'public', '/elo')) return;
    await sendRatings(ctx);
  });

  bot.action(InlineAction.SHOW_ELO, async (ctx) => {
    if (!ensureAccess(ctx, 'public', '/elo')) return;
    if (ctx.updateType === 'callback_query' && 'answerCbQuery' in ctx) {
      await ctx.answerCbQuery().catch(() => {});
    }
    await sendRatings(ctx);
  });

  bot.command('ratings', async (ctx) => {
    if (!ensureAccess(ctx, 'admin', '/ratings')) return;
    await sendRatings(ctx);
  });
}

