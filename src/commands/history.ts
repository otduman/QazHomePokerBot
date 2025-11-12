import { Telegraf } from 'telegraf';
import db from '../services/db';
import { ensureAccess, InlineAction } from '../services/access';

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const b = (s: string) => `<b>${esc(s)}</b>`;
const pre = (s: string) => `<pre>${esc(s)}</pre>`;

function formatLine(g: { id: number; table_name: string }, players: { player: string; delta: number }[]) {
  const score = players.map((p) => `${p.player}: ${p.delta >= 0 ? '+' : ''}${p.delta}`).join(', ');
  return `${g.id.toString().padStart(3, ' ')} • ${g.table_name || 'Game'} • ${score}`;
}

export function register(bot: Telegraf) {
  const handler = async (ctx: any) => {
    if (!ensureAccess(ctx, 'admin', '/history')) return;
    if (ctx.updateType === 'callback_query' && 'answerCbQuery' in ctx) {
      await ctx.answerCbQuery().catch(() => {});
    }
    const chatId = Number(ctx.chat?.id);

    const games = db
      .prepare(
        `SELECT id, created_at, table_name
         FROM games
         WHERE chat_id = ?
         ORDER BY id DESC
         LIMIT 10`
      )
      .all(chatId) as { id: number; created_at: string; table_name: string }[];

    if (!games.length) {
      await ctx.reply('No game history yet.', { parse_mode: 'HTML' });
      return;
    }

    const lines: string[] = [];
    for (const g of games) {
      const players = db
        .prepare(
          `SELECT player, delta FROM game_players
           WHERE chat_id = ? AND game_id = ?
           ORDER BY delta DESC`
        )
        .all(chatId, g.id) as { player: string; delta: number }[];
      lines.push(formatLine(g, players));
    }

    const out = `🕓 ${b('Recent Games')}\n${pre(lines.join('\n'))}`;
    await ctx.reply(out, { parse_mode: 'HTML' });
  };

  bot.command('history', handler);
  bot.action(InlineAction.SHOW_HISTORY, handler);
}

