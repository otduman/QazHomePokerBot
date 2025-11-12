import { Telegraf } from 'telegraf';

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);

export function register(bot: Telegraf) {
  bot.command('help', (ctx) => {
    const lines = [
      'Available commands:',
      '',
      '/help – show this help',
      '/link <YourName> – link your Telegram to your table name',
      '/me – show your linked player entry',
      '/leaderboard – top players by KZT total',
      '/balances – current points (bank) balances',
      '/history – last 10 games',
      '/elo – quick ELO ratings (read-only)',
      '/ratings – ELO ratings (admin)',
      '/results – record a game (name +/-delta per line)',
      '/bank – show custodial bank wallet',
      '/badge – preview badge (dev)',
    ];
    ctx.reply(`<pre>${esc(lines.join('\n'))}</pre>`, { parse_mode: 'HTML' });
  });
}
