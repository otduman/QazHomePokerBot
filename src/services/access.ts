import type { Context } from 'telegraf';

export type AccessLevel = 'public' | 'admin';

export const InlineAction = {
  SHOW_ELO: 'NAV_ELO',
  SHOW_BALANCES: 'NAV_BALANCES',
  SHOW_LEADERBOARD: 'NAV_LEADERBOARD',
  SHOW_HISTORY: 'NAV_HISTORY',
} as const;

const OWNER_TG_ID = process.env.OWNER_TG_ID ? Number(process.env.OWNER_TG_ID) : null;
const LOCK_CHAT = process.env.GROUP_CHAT_ID ? Number(process.env.GROUP_CHAT_ID) : null;

export function ensureAccess(ctx: Context, level: AccessLevel, commandLabel: string): boolean {
  if (!isChatAllowed(ctx.chat?.id)) return false;
  if (level === 'public') return true;
  if (isOwner(ctx.from?.id)) return true;
  notifyAccessDenied(ctx, commandLabel);
  return false;
}

export function isChatAllowed(chatId: number | undefined | null): boolean {
  if (!LOCK_CHAT) return true;
  return chatId != null && Number(chatId) === LOCK_CHAT;
}

export function isOwner(userId: number | undefined | null): boolean {
  if (!OWNER_TG_ID) return true;
  return userId != null && Number(userId) === OWNER_TG_ID;
}

function notifyAccessDenied(ctx: Context, commandLabel: string) {
  const label = commandLabel.startsWith('/') ? commandLabel : `/${commandLabel}`;
  if (ctx.updateType === 'callback_query' && 'answerCbQuery' in ctx) {
    ctx.answerCbQuery('Host only', { show_alert: true }).catch(() => {});
  }
  ctx.reply(
    `🙏 <b>Only the host can run ${escapeHtml(label)}</b>\nTap below to view <code>/elo</code>.`,
    { parse_mode: 'HTML', reply_markup: buildEloKeyboard() }
  ).catch(() => {});
}

export function buildEloKeyboard() {
  return {
    inline_keyboard: [[{ text: 'Open /elo', callback_data: InlineAction.SHOW_ELO }]],
  };
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
}
