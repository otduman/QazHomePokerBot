import { Telegraf } from 'telegraf';
import db from '../services/db';
import { ensureAccess } from '../services/access';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' } as any)[c]);

export function register(bot: Telegraf) {
  bot.command('link', (ctx) => {
    if (!ensureAccess(ctx, 'admin', '/link')) return;

    const chatId = Number(ctx.chat?.id);
    const msg = (ctx.message && 'text' in ctx.message) ? (ctx.message as any).text : '';
    const name = msg.split(/\s+/).slice(1).join(' ').trim();
    if (!name) {
      return void ctx.reply('Usage: <b>/link PlayerName</b>\nTip: reply to a user and run /link to link them.', { parse_mode: 'HTML' });
    }

    // target = replied user (preferred) else the admin themself
    const target = (ctx.message as any)?.reply_to_message?.from || ctx.from;
    const targetTgId = Number(target?.id);
    const display = `${target?.first_name ?? ''} ${target?.last_name ?? ''}`.trim() || name;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO tg_users (chat_id, tg_id, player, display_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(chat_id, tg_id) DO UPDATE
        SET player = excluded.player,
            display_name = excluded.display_name,
            updated_at = excluded.updated_at
    `).run(chatId, targetTgId, name, display, now, now);

    ctx.reply(`🔗 Linked <b>${esc(display)}</b> → <code>${esc(name)}</code>`, { parse_mode: 'HTML' });
  });
}
