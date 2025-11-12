import { Telegraf } from 'telegraf';
import fs from 'fs';
import { Keypair } from '@solana/web3.js';
import { ensureAccess } from '../services/access';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' } as any)[c]);

function loadBankPubkey(): string {
  // Prefer explicit env var if you have it
  if (process.env.BANK_PUBLIC_KEY) return process.env.BANK_PUBLIC_KEY;

  // Fallback: derive from keypair JSON path in CONFIG or env
  const path = process.env.SOLANA_KEYPAIR || process.env.BANK_KEYPAIR || 'bank.json';
  const raw = fs.readFileSync(path, 'utf8');
  const arr = JSON.parse(raw);
  const kp = Keypair.fromSecretKey(Uint8Array.from(arr));
  return kp.publicKey.toBase58();
}

export function register(bot: Telegraf) {
  bot.command('bank', (ctx) => {
    if (!ensureAccess(ctx, 'admin', '/bank')) return;
    try {
      const pk = loadBankPubkey();
      ctx.reply(
        `🏦 <b>Bank Wallet</b>\n<code>${esc(pk)}</code>\n\nNetwork: <code>${esc(process.env.SOLANA_NETWORK || 'devnet')}</code>`,
        { parse_mode: 'HTML' }
      );
    } catch (e: any) {
      ctx.reply(`❌ Failed to load bank wallet: <code>${esc(e?.message || String(e))}</code>`, { parse_mode: 'HTML' });
    }
  });
}
