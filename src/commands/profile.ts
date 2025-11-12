import { Telegraf } from 'telegraf';
import db from '../services/db';
import { ensureAccess } from '../services/access';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' } as any)[c]);

export function register(bot: Telegraf) {
  bot.command('profile', (ctx) => {
    if (!ensureAccess(ctx, 'admin', '/profile')) return;
    const chatId = Number(ctx.chat?.id);
    const tgId = Number(ctx.from?.id);
    const row = db.prepare(`
      SELECT player, COALESCE(display_name,'') AS display_name, COALESCE(wallet_address,'') AS wallet_address
      FROM tg_users WHERE chat_id = ? AND tg_id = ?
    `).get(chatId, tgId) as { player: string; display_name: string; wallet_address: string } | undefined;

    if (!row) {
      return void ctx.reply('No profile linked. Ask the admin to link you with <b>/link YourName</b>.', { parse_mode: 'HTML' });
    }

    const lines = [
      `👤 <b>${esc(row.display_name || row.player)}</b>`,
      `Player: <code>${esc(row.player)}</code>`,
    ];
    if (row.wallet_address) lines.push(`Wallet: <code>${esc(row.wallet_address)}</code>`);

    ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  });
}
