// commands/results.ts
import { Telegraf } from 'telegraf';
// shared DB + repos
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { bankMint } from '../solana';
import db from '../services/db';
import { insertGame } from '../repos/gamesRepo';
import { insertGamePlayer } from '../repos/playersRepo';
import { getRating, writeRatingChanges } from '../repos/ratingsRepo';
import { upsertBalance, getBalance } from '../repos/balancesRepo';
import { insertLedger } from '../repos/ledgerRepo';
import { insertBankMint } from '../repos/bankRepo';
import { generateWinnerCardBadge } from '../badge';
import { ensureAccess, InlineAction } from '../services/access';
import { uploadBadgeAndMint, isBadgeMintingReady } from '../services/badgeMint';
import { getPlayerStats, upsertPlayerStats, getGlobalStats, upsertGlobalStats } from '../repos/statsRepo';

// ---------- Types ----------
type Delta = { name: string; amount: number }; // + won, - lost
type Transfer = { from: string; to: string; amount: number };

// ---------- Config ----------
const UNIT = 25;
const EPS = UNIT;
const BASE_RATING = 1500;
// Dynamic-K baseline (slightly higher than the softened version)
// Tune with ELO_K in .env if you want quicker/slower updates.
const K_FACTOR = Number(process.env.ELO_K || 18);
const KZT_PER_POINT = Number(process.env.KZT_PER_POINT || 1000);

// ---------- Helpers ----------
const quantize = (x: number) => {
  const q = Math.round(x / UNIT) * UNIT;
  return Math.abs(q) < EPS ? 0 : q;
};
const kztToPoints = (kzt: number) =>
  KZT_PER_POINT > 0 ? Math.floor(Math.max(0, kzt) / KZT_PER_POINT) : 0;

const fmtBold = (s: string) => `<b>${escapeHtml(s)}</b>`;
const fmtMono = (s: string) => `<code>${escapeHtml(s)}</code>`;
const fmtPre = (s: string) => `<pre>${escapeHtml(s)}</pre>`;
const fmtLink = (label: string, url: string) => `<a href="${escapeAttribute(url)}">${escapeHtml(label)}</a>`;
function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
}
function escapeAttribute(s: string) {
  return s.replace(/"/g, '&quot;');
}
function normalizePlayerKey(name: string) {
  return cleanDisplayName(name).toLowerCase();
}
const RESULTS_NAV_KEYBOARD = {
  inline_keyboard: [[
    { text: 'Balances', callback_data: InlineAction.SHOW_BALANCES },
    { text: 'Leaderboard', callback_data: InlineAction.SHOW_LEADERBOARD },
    { text: 'History', callback_data: InlineAction.SHOW_HISTORY },
  ]],
};
const TELEGRAM_SECTION_LIMIT = 3500;
const SOLANA_EXPLORER_BASE = (process.env.SOLANA_EXPLORER_BASE || 'https://explorer.solana.com').replace(/\/+$/, '');
const SOLANA_EXPLORER_CLUSTER = process.env.SOLANA_EXPLORER_CLUSTER || 'devnet';

// ---------- Minimal transfers ----------
function minimalPayoutPlan(deltas: Delta[]) {
  const total = deltas.reduce((s, d) => s + d.amount, 0);
  const totalQ = quantize(total);

  const creditors: Delta[] = [];
  const debtors: Delta[] = [];
  for (const d of deltas) {
    if (d.amount > 0) creditors.push({ ...d });
    else if (d.amount < 0) debtors.push({ name: d.name, amount: -d.amount });
  }
  creditors.sort((a, b) => b.amount - a.amount);
  debtors.sort((a, b) => b.amount - a.amount);

  const plan: Transfer[] = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].amount, creditors[j].amount);
    if (pay > 0) plan.push({ from: debtors[i].name, to: creditors[j].name, amount: quantize(pay) });
    debtors[i].amount = quantize(debtors[i].amount - pay);
    creditors[j].amount = quantize(creditors[j].amount - pay);
    if (debtors[i].amount === 0) i++;
    if (creditors[j].amount === 0) j++;
  }

  const kitty = totalQ !== 0 ? -totalQ : 0;
  return { plan, totalMismatch: totalQ, kitty };
}

// ---------- Parse & Format ----------
function parseResults(text: string) {
  // /results
  // Name +23000
  // Name -5000
  const lines = text.split('\n').slice(1).map(l => l.trim()).filter(Boolean);
  const deltas: Delta[] = [];
  for (const line of lines) {
    const m = line.match(/^(.+?)\s+([+\-]?\s*[\d ]+)$/);
    if (!m) throw new Error(`Could not parse line: "${line}". Format: "Name +5000" or "Name -12000"`);
    const name = m[1].trim();
    const amount = Number(m[2].replace(/\s+/g, ''));
    if (!Number.isFinite(amount)) throw new Error(`Invalid number in line: "${line}"`);
    deltas.push({ name, amount });
  }
  if (deltas.length < 2) throw new Error('Need at least two players.');
  return { deltas };
}
function buildResultsSections(
  tableName: string,
  plan: Transfer[],
  mismatch: number,
  kitty: number,
  changes: { name: string; change: number; newRating: number }[]
) {
  const sections: string[] = [];
  sections.push(`🃏 ${fmtBold(`Results • ${formatDisplayDate(tableName)}`)}`);
  if (mismatch !== 0) {
    const sign = mismatch > 0 ? '+' : '';
    sections.push(
      [
        `⚠️ ${fmtBold('Mismatch detected')}`,
        `Reported delta: ${fmtMono(`${sign}${mismatch} KZT`)}`,
        `Kitty adjustment: ${fmtMono(`${kitty} KZT`)}`,
      ].join('\n')
    );
  }
  sections.push(
    plan.length
      ? `💸 ${fmtBold('Payout Plan')}\n${formatPlanTable(plan)}`
      : `💸 ${fmtBold('Payout Plan')}\nEveryone is settled 🎉`
  );
  if (changes.length) {
    sections.push(`📈 ${fmtBold('ELO updates')}\n${formatEloTable(changes)}`);
  }
  return sections;
}

function formatDisplayDate(dateISO: string): string {
  const parts = dateISO.split('-');
  if (parts.length === 3) {
    const [year, month, day] = parts.map((p) => Number(p));
    if (!Number.isNaN(year) && !Number.isNaN(month) && !Number.isNaN(day)) {
      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const label = monthNames[month - 1] ?? '';
      return `${day.toString().padStart(2, '0')} ${label} ${year}`;
    }
  }
  return dateISO;
}

function formatPlanTable(plan: Transfer[]) {
  const fromWidth = Math.max('From'.length, ...plan.map((p) => p.from.length));
  const toWidth = Math.max('To'.length, ...plan.map((p) => p.to.length));
  const header = `${padColumn('From', fromWidth)}   ${padColumn('To', toWidth)}   Amount`;
  const divider = `${'-'.repeat(fromWidth)}   ${'-'.repeat(toWidth)}   ------`;
  const rows = plan.map(
    (p) => `${padColumn(p.from, fromWidth)}   ${padColumn(p.to, toWidth)}   ${formatAmount(p.amount)}`
  );
  return fmtPre([header, divider, ...rows].map(prePad).join('\n'));
}

function formatEloTable(changes: { name: string; change: number; newRating: number }[]) {
  const nameWidth = Math.max('Player'.length, ...changes.map((c) => c.name.length));
  const lines = [
    `${padColumn('Player', nameWidth)}   Δ     New`,
    `${'-'.repeat(nameWidth)}   ---   ----`,
    ...changes.map(
      (c) =>
        `${padColumn(c.name, nameWidth)}   ${formatDelta(c.change)}   ${c.newRating.toFixed(0)}`
    ),
  ];
  return fmtPre(lines.map(prePad).join('\n'));
}

function padColumn(value: string, width: number) {
  return value.padEnd(width, ' ');
}

function prePad(line: string) {
  return ` ${line}`;
}

function formatAmount(amount: number) {
  return `${amount.toLocaleString('en-US')} KZT`;
}

function formatDelta(change: number) {
  const sign = change >= 0 ? '+' : '';
  return `${sign}${change.toFixed(1)}`;
}

async function sendHtmlSections(ctx: any, sections: string[], replyMarkup?: { inline_keyboard: any }) {
  const filtered = sections.filter(Boolean);
  if (!filtered.length) return;
  const chunks: string[] = [];
  let current = '';
  for (const section of filtered) {
    const addition = current ? `${current}\n\n${section}` : section;
    if (addition.length > TELEGRAM_SECTION_LIMIT) {
      if (current) chunks.push(current);
      chunks.push(section);
      current = '';
    } else {
      current = addition;
    }
  }
  if (current) chunks.push(current);
  const total = chunks.length;
  for (let i = 0; i < chunks.length; i++) {
    const prefix = total > 1 ? `(Part ${i + 1}/${total})\n` : '';
    const options: any = { parse_mode: 'HTML' };
    if (i === 0 && replyMarkup) options.reply_markup = replyMarkup;
    await ctx.reply(`${prefix}${chunks[i]}`, options);
  }
}

// ---------- ELO (module-local) ----------
function getRatingLocal(chatId: number, player: string): number {
  return getRating(chatId, player, BASE_RATING);
}
function expectedScore(ra: number, rb: number): number {
  return 1 / (1 + Math.pow(10, (rb - ra) / 400));
}
function updateEloForGame(chatId: number, gameId: number, deltas: Delta[]) {
  const players = deltas.map(d => ({
    name: d.name.replace(/\s+/g, ' ').trim(),
    delta: d.amount,
    ratingOld: getRatingLocal(chatId, d.name.replace(/\s+/g, ' ').trim()),
    ratingNew: 0,
  }));
  for (const p of players) p.ratingNew = p.ratingOld;

  // Dynamic-K: table size and opponent-strength scaling
  const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
  const n = players.length;
  const nOpp = Math.max(1, n - 1);
  const sumRatings = players.reduce((s, p) => s + p.ratingOld, 0);

  const tableFactor = clamp(Math.sqrt(n / 4), 0.85, 1.15);

  const dynamicKGame: number[] = players.map((p) => {
    const oppAvg = (sumRatings - p.ratingOld) / nOpp;
    const diff = p.ratingOld - oppAvg; // positive => stronger than table
    const strengthFactor = clamp(1 - diff / 1300, 0.85, 1.20);
    return K_FACTOR * strengthFactor * tableFactor;
  });

  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const A = players[i], B = players[j];
      let sA = 0.5, sB = 0.5;
      if (A.delta > B.delta) { sA = 1; sB = 0; }
      else if (A.delta < B.delta) { sA = 0; sB = 1; }
      const eA = expectedScore(A.ratingNew, B.ratingNew);
      const eB = 1 - eA;
      const kA = dynamicKGame[i] / nOpp;
      const kB = dynamicKGame[j] / nOpp;
      A.ratingNew = A.ratingNew + kA * (sA - eA);
      B.ratingNew = B.ratingNew + kB * (sB - eB);
    }
  }

  writeRatingChanges(chatId, gameId, players.map(p => ({ name: p.name, oldRating: p.ratingOld, newRating: p.ratingNew })));

  return players
    .map(p => ({ name: p.name, change: p.ratingNew - p.ratingOld, newRating: p.ratingNew }))
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
}

/* -------------------- Card face selection + asset load -------------------- */

const CARD_SUITS = ['C', 'D', 'H', 'S'] as const;
/**
 * Rank order for selection (lowest → highest):
 * 2,3,4,5,6,7,8,9,10,11,J,Q,K,A
 * Files use 'E' for 11, and support 10/T fallback.
 */
const CARD_RANKS = ['2','3','4','5','6','7','8','9','10','E','J','Q','K','A'] as const;

// Deterministic 32-bit hash for selection noise
function hash32(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 1664525 + s.charCodeAt(i) + 1013904223) >>> 0;
  }
  return h >>> 0;
}
function rand01(key: string): number {
  return hash32(key) / 4294967296; // 0..1
}

/** Percentile helper on sorted numbers */
function percentile(sortedAsc: number[], p: number): number {
  if (!sortedAsc.length) return 0;
  const clamped = Math.max(0, Math.min(1, p));
  const idx = clamped * (sortedAsc.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  const w = idx - lo;
  return sortedAsc[lo] * (1 - w) + sortedAsc[hi] * w;
}

/**
 * Build dynamic metric thresholds for rank boundaries using history percentiles.
 * `cutsP[i]` is the percentile for the boundary between rank i and i+1.
 * These are biased so top cards (K, A) are rarer.
 */
const RANK_PERCENTILES = [
  0.02, 0.07, 0.14, 0.23, 0.33, 0.45, 0.58, 0.70, 0.80, 0.88, 0.93, 0.97, 0.99
] as const; // 13 cuts for 14 ranks

function buildRankThresholds(historyMetrics: number[]): number[] {
  const sorted = historyMetrics.slice().sort((a, b) => a - b);
  return RANK_PERCENTILES.map(p => percentile(sorted, p));
}

/**
 * Compute the performance metric for a winner (points/totalPts * sqrt(players/4)).
 */
function perfMetric(points: number, totalPts: number, players: number): number {
  if (totalPts <= 0 || players <= 0) return 0;
  return (points / totalPts) * Math.sqrt(Math.max(1, players) / 4);
}

/**
 * Map performance to a rank index [0..N-1] using dynamic percentiles when available,
 * otherwise a saturating curve. Then add a small deterministic "luck" offset that
 * can push up or down a couple of ranks.
 */
function pickFaceFilenameByPerformance(
  points: number,
  totalPts: number,
  players: number,
  seed: string,
  historyMetrics?: number[]
): string {
  const N = CARD_RANKS.length;

  const m = perfMetric(points, totalPts, players);

  let baseIdx: number;
  const hist = Array.isArray(historyMetrics) ? historyMetrics.filter(Number.isFinite) : [];
  if (hist.length >= 50) {
    const cuts = buildRankThresholds(hist); // length 13
    // find number of cuts current m passes
    baseIdx = 0;
    for (let i = 0; i < cuts.length; i++) {
      if (m >= cuts[i]) baseIdx = i + 1;
      else break;
    }
  } else {
    // Cold start: saturating map to [0..1] then to ranks
    const k = 1.3;
    const s = 1 - Math.exp(-k * Math.max(0, m)); // 0..1
    baseIdx = Math.round(s * (N - 1));
  }

  // Deterministic luck (triangular-ish), width depends on performance strength:
  // lower performance → larger variance; strong performance → smaller variance.
  const r1 = rand01(seed + '|luck1');
  const r2 = rand01(seed + '|luck2');
  const tri = (r1 - r2); // [-1,1] centered
  const sForWidth = hist.length >= 50
    ? (baseIdx / (N - 1)) // use base rank as crude strength proxy under dynamic mapping
    : (1 - Math.exp(-1.3 * Math.max(0, m))); // same as cold-start s
  const width = Math.max(1, Math.round((1 - sForWidth) * 3)); // 1..3 steps
  const offset = Math.trunc(tri * width);

  const idx = Math.max(0, Math.min(N - 1, baseIdx + offset));

  // Deterministic suit (independent from rank) for visual variety
  const suit = CARD_SUITS[hash32(seed + '|suit') % CARD_SUITS.length];
  const rank = CARD_RANKS[idx];

  return `${rank}${suit}.svg`; // e.g., "8H.svg", "10S.svg", "EH.svg"
}

// Locate project-root assets/cards directory robustly
function getCardsDir(): string {
  const candidates = [
    path.join(process.cwd(), 'assets', 'cards'),
    path.resolve(__dirname, '../../assets/cards'),
    path.resolve(__dirname, '../assets/cards'),
    path.resolve(process.cwd(), '../assets/cards'),
  ];
  for (const p of candidates) {
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) return p;
    } catch {}
  }
  throw new Error(
    `Cards directory not found. Tried:\n` +
    candidates.map(c => ` - ${c}`).join('\n')
  );
}

// Case-insensitive read; supports Ten fallback (10 ⇄ T) and suit case variants
function loadCardSVGOrThrow(filename: string): string {
  const dir = getCardsDir();
  const entries = fs.readdirSync(dir);
  const lcIndex = new Map<string, string>();
  for (const name of entries) lcIndex.set(name.toLowerCase(), name);

  const tryNames: string[] = [];
  const base = filename.replace(/\\/g, '/');
  tryNames.push(base);
  tryNames.push(base.toLowerCase());
  tryNames.push(base.toUpperCase());

  const m = base.match(/^([a-z0-9]+)([cdhs])\.svg$/i);
  if (m) {
    const rank = m[1];
    const suit = m[2];
    if (rank === '10') tryNames.push(`T${suit}.svg`, `t${suit}.svg`, `T${suit.toUpperCase()}.svg`);
    if (rank.toUpperCase() === 'T') tryNames.push(`10${suit}.svg`, `10${suit.toUpperCase()}.svg`);
    tryNames.push(`${rank}${suit.toLowerCase()}.svg`, `${rank}${suit.toUpperCase()}.svg`);
  }

  for (const name of tryNames) {
    const exact = path.join(dir, name);
    if (fs.existsSync(exact)) return fs.readFileSync(exact, 'utf8');
    const lc = lcIndex.get(name.toLowerCase());
    if (lc) return fs.readFileSync(path.join(dir, lc), 'utf8');
  }

  if (m) {
    const rank = m[1];
    const suit = m[2];
    const rankAlt = rank.toUpperCase() === 'T' ? '(?:10|T)' : rank === '10' ? '(?:10|T)' : rank.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const suitAlt = suit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`^${rankAlt}${suitAlt}\\.svg$`, 'i');
    const hit = entries.find(n => rx.test(n));
    if (hit) return fs.readFileSync(path.join(dir, hit), 'utf8');
  }

  throw new Error(`Card asset not found: ${filename} under ${dir}`);
}

/* ----------------- History-driven thresholds: data collection ------------- */

const selectRecentGames = db.prepare(`
  SELECT id FROM games
  WHERE chat_id = ?
  ORDER BY id DESC
  LIMIT ?
`);
const selectGameAgg = db.prepare(`
  SELECT COUNT(*) AS players,
         SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS pos_kzt
  FROM game_players
  WHERE chat_id = ? AND game_id = ?
`);
const selectWinners = db.prepare(`
  SELECT player, delta
  FROM game_players
  WHERE chat_id = ? AND game_id = ? AND delta > 0
`);
const selectKnownTgPlayers = db.prepare(`
  SELECT DISTINCT player
  FROM tg_users
  WHERE chat_id = ? AND COALESCE(player, '') <> ''
`);
const selectKnownGamePlayers = db.prepare(`
  SELECT DISTINCT player
  FROM game_players
  WHERE chat_id = ? AND COALESCE(player, '') <> ''
`);

/**
 * Collect historical winner performance metrics for this chat.
 * Uses last `limitGames` games. Metric is points/totalPts * sqrt(players/4).
 */
function getHistoricalWinnerMetrics(chatId: number, limitGames = 500): number[] {
  const gameRows = selectRecentGames.all(chatId, limitGames) as { id: number }[];

  const metrics: number[] = [];
  for (const g of gameRows) {
    const agg = selectGameAgg.get(chatId, g.id) as { players: number; pos_kzt: number } | undefined;
    if (!agg || !agg.players) continue;
    const players = agg.players;
    const totalPts = kztToPoints(agg.pos_kzt || 0);
    if (totalPts <= 0) continue;

    const winners = selectWinners.all(chatId, g.id) as { player: string; delta: number }[];
    for (const w of winners) {
      const pts = kztToPoints(Math.max(0, w.delta));
      if (pts <= 0) continue;
      metrics.push(perfMetric(pts, totalPts, players));
    }
  }
  return metrics;
}

// ---------- Name resolution helpers ----------
type NameSuggestion = { name: string; reason: string; distance?: number };
type NameCandidate = { name: string; normalized: string; collapsed: string; tokens: string[]; initials: string };
type PendingEntry = { rawName: string; cleanedName: string; amount: number; resolvedName?: string; suggestions?: NameSuggestion[] };
type PendingSubmission = {
  id: string;
  chatId: number;
  userId: number;
  tableName: string;
  entries: PendingEntry[];
  messageId?: number;
  createdAt: number;
};

const pendingSubmissions = new Map<string, PendingSubmission>();
const RESOLUTION_PREFIX = 'RSV';
const PENDING_TTL_MS = 10 * 60 * 1000;

function cleanDisplayName(name: string): string {
  return name.replace(/\s+/g, ' ').trim();
}

function normalizeForMatch(name: string): string {
  return cleanDisplayName(name)
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildCandidate(name: string): NameCandidate {
  const normalized = normalizeForMatch(name);
  const tokens = normalized ? normalized.split(' ').filter(Boolean) : [];
  const initials = tokens.map((t) => t.charAt(0)).join('');
  return {
    name,
    normalized,
    collapsed: normalized.replace(/\s+/g, ''),
    tokens,
    initials,
  };
}

function buildKnownPlayers(chatId: number): NameCandidate[] {
  const seen = new Map<string, NameCandidate>();
  const tgRows = selectKnownTgPlayers.all(chatId) as { player: string }[];
  const gameRows = selectKnownGamePlayers.all(chatId) as { player: string }[];
  for (const row of [...tgRows, ...gameRows]) {
    const cleaned = cleanDisplayName(row.player || '');
    if (!cleaned) continue;
    const normalized = normalizeForMatch(cleaned);
    if (!normalized || seen.has(normalized)) continue;
    seen.set(normalized, buildCandidate(cleaned));
  }
  return Array.from(seen.values());
}

function resolveEntry(entry: PendingEntry, candidates: NameCandidate[]): PendingEntry {
  if (!candidates.length) return { ...entry, resolvedName: entry.cleanedName };

  const normalizedInput = normalizeForMatch(entry.cleanedName);
  if (!normalizedInput) return { ...entry, resolvedName: entry.cleanedName };

  const tokensInput = normalizedInput.split(' ').filter(Boolean);
  const collapsedInput = normalizedInput.replace(/\s+/g, '');
  const initialsInput = tokensInput.map((t) => t.charAt(0)).join('');

  const exactMatches = candidates.filter((c) => c.normalized === normalizedInput);
  if (exactMatches.length === 1) return { ...entry, resolvedName: exactMatches[0].name };
  if (exactMatches.length > 1) return { ...entry, suggestions: buildSuggestions(exactMatches, 'Exact match') };

  const prefixMatches =
    tokensInput.length > 0 ? candidates.filter((c) => tokensPrefixMatch(tokensInput, c.tokens)) : [];
  if (prefixMatches.length === 1) return { ...entry, resolvedName: prefixMatches[0].name };
  if (prefixMatches.length > 1) return { ...entry, suggestions: buildSuggestions(prefixMatches, 'Prefix match') };

  const initialMatches =
    initialsInput.length > 0 ? candidates.filter((c) => c.initials.startsWith(initialsInput)) : [];
  if (initialMatches.length === 1) return { ...entry, resolvedName: initialMatches[0].name };
  if (initialMatches.length > 1) return { ...entry, suggestions: buildSuggestions(initialMatches, 'Initials match') };

  const scored = candidates
    .map((candidate) => ({
      candidate,
      distance: levenshtein(collapsedInput, candidate.collapsed),
    }))
    .sort(
      (a, b) =>
        a.distance - b.distance ||
        a.candidate.name.localeCompare(b.candidate.name, undefined, { sensitivity: 'base' })
    );

  const best = scored[0];
  if (!best) return { ...entry, resolvedName: entry.cleanedName };

  const distanceThreshold = Math.max(
    1,
    Math.floor(Math.max(collapsedInput.length, best.candidate.collapsed.length) * 0.35)
  );
  const closeSuggestions = scored
    .filter((s) => s.distance <= distanceThreshold)
    .slice(0, 3)
    .map((s) => ({
      name: s.candidate.name,
      reason: `Close match (+${s.distance})`,
      distance: s.distance,
    }));

  const tiedForBest = scored.filter((s) => s.distance === best.distance);
  if (best.distance <= 1 && tiedForBest.length === 1) {
    return { ...entry, resolvedName: best.candidate.name };
  }
  if (closeSuggestions.length === 1) {
    return { ...entry, resolvedName: closeSuggestions[0].name };
  }
  if (closeSuggestions.length) {
    return { ...entry, suggestions: closeSuggestions };
  }
  return { ...entry, resolvedName: entry.cleanedName };
}

function buildSuggestions(list: NameCandidate[], reason: string): NameSuggestion[] {
  return list.slice(0, 3).map((candidate) => ({ name: candidate.name, reason }));
}

function tokensPrefixMatch(inputTokens: string[], targetTokens: string[]): boolean {
  if (inputTokens.length === 0 || inputTokens.length > targetTokens.length) return false;
  for (let i = 0; i < inputTokens.length; i++) {
    if (!targetTokens[i]?.startsWith(inputTokens[i])) return false;
  }
  return true;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const aLen = a.length;
  const bLen = b.length;
  if (aLen === 0) return bLen;
  if (bLen === 0) return aLen;
  const dp = Array.from({ length: aLen + 1 }, () => new Array<number>(bLen + 1).fill(0));
  for (let i = 0; i <= aLen; i++) dp[i][0] = i;
  for (let j = 0; j <= bLen; j++) dp[0][j] = j;
  for (let i = 1; i <= aLen; i++) {
    for (let j = 1; j <= bLen; j++) {
      if (a[i - 1] === b[j - 1]) dp[i][j] = dp[i - 1][j - 1];
      else dp[i][j] = Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]) + 1;
    }
  }
  return dp[aLen][bLen];
}

function generatePendingId(): string {
  return Math.random().toString(36).slice(-6);
}

function cleanupPendingSubmissions() {
  const now = Date.now();
  for (const [id, submission] of pendingSubmissions.entries()) {
    if (now - submission.createdAt > PENDING_TTL_MS) {
      pendingSubmissions.delete(id);
    }
  }
}

function createPendingSubmission(
  chatId: number,
  userId: number,
  tableName: string,
  entries: PendingEntry[]
): PendingSubmission {
  cleanupPendingSubmissions();
  let id = generatePendingId();
  while (pendingSubmissions.has(id)) id = generatePendingId();
  const submission: PendingSubmission = {
    id,
    chatId,
    userId,
    tableName,
    entries,
    createdAt: Date.now(),
  };
  pendingSubmissions.set(id, submission);
  return submission;
}

function findNextAmbiguousIndex(entries: PendingEntry[]): number {
  return entries.findIndex((entry) => !entry.resolvedName && entry.suggestions && entry.suggestions.length);
}

function buildAmbiguityPrompt(entry: PendingEntry, index: number, total: number): string {
  const suggestions = entry.suggestions ?? [];
  const suggestionLines = suggestions.map(
    (s, i) => `${String(i + 1).padStart(2, ' ')}. ${s.name}${s.reason ? ` — ${s.reason}` : ''}`
  );
  const parts = [
    `🤔 ${fmtBold(`Confirm player ${index + 1}/${total}`)}`,
    `Typed: ${fmtMono(entry.cleanedName)}`,
  ];
  if (suggestionLines.length) {
    parts.push('Pick the correct match:');
    parts.push(fmtPre(suggestionLines.map((line) => ` ${line}`).join('\n')));
  } else {
    parts.push('No close matches found. Keep the typed name if this is a new player.');
  }
  parts.push('Use the buttons below to map or keep the name.');
  return parts.join('\n\n');
}

function buildAmbiguityKeyboard(submissionId: string, entryIndex: number, entry: PendingEntry) {
  const rows: { text: string; callback_data: string }[][] = [];
  (entry.suggestions ?? []).forEach((s, idx) => {
    rows.push([
      {
        text: truncateButtonLabel(s.name),
        callback_data: buildResolutionData(submissionId, entryIndex, `s${idx}`),
      },
    ]);
  });
  rows.push([
    {
      text: truncateButtonLabel(`Keep "${entry.cleanedName}"`),
      callback_data: buildResolutionData(submissionId, entryIndex, 'keep'),
    },
  ]);
  rows.push([
    { text: 'Cancel', callback_data: buildResolutionData(submissionId, entryIndex, 'cancel') },
  ]);
  return { inline_keyboard: rows };
}

function truncateButtonLabel(text: string, max = 32): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function buildResolutionData(submissionId: string, entryIndex: number, choice: string): string {
  return `${RESOLUTION_PREFIX}|${submissionId}|${entryIndex}|${choice}`;
}

function parseResolutionData(data: string) {
  if (!data.startsWith(`${RESOLUTION_PREFIX}|`)) return null;
  const [, submissionId, entryIndexRaw, choice] = data.split('|');
  const entryIndex = Number(entryIndexRaw);
  if (!submissionId || Number.isNaN(entryIndex) || !choice) return null;
  return { submissionId, entryIndex, choice };
}

function collectResolvedEntries(entries: PendingEntry[]): Delta[] {
  return entries.map((entry) => ({
    name: entry.resolvedName ?? entry.cleanedName,
    amount: entry.amount,
  }));
}

function mergeDuplicatePlayers(entries: Delta[]): Delta[] {
  const merged = new Map<string, Delta>();
  for (const entry of entries) {
    const trimmed = cleanDisplayName(entry.name);
    const key = normalizePlayerKey(trimmed);
    if (!merged.has(key)) {
      merged.set(key, { name: trimmed, amount: entry.amount });
    } else {
      const current = merged.get(key)!;
      current.amount += entry.amount;
    }
  }
  return Array.from(merged.values());
}

function buildExplorerLink(kind: 'tx' | 'address', value: string): string {
  const encodedCluster = encodeURIComponent(SOLANA_EXPLORER_CLUSTER);
  const path = kind === 'tx' ? 'tx' : 'address';
  return `${SOLANA_EXPLORER_BASE}/${path}/${encodeURIComponent(value)}?cluster=${encodedCluster}`;
}

type PerformanceStats = {
  personalBest: boolean;
  globalBest: boolean;
  currentStreak: number;
  streakRecord: boolean;
};

function updatePerformanceStats(
  chatId: number,
  gameId: number,
  tableDate: string,
  entries: Delta[]
): Map<string, PerformanceStats> {
  const now = new Date().toISOString();
  const flags = new Map<string, PerformanceStats>();

  const globalRow = getGlobalStats.get(chatId) as {
    best_win: number | null;
    best_win_player: string | null;
    best_win_game: number | null;
    best_win_created_at: string | null;
  } | undefined;

  let bestGlobal = typeof globalRow?.best_win === 'number' ? globalRow!.best_win : null;
  let bestGlobalPlayer = globalRow?.best_win_player ?? null;
  let bestGlobalGame = globalRow?.best_win_game ?? null;
  let bestGlobalAt = globalRow?.best_win_created_at ?? null;
  let globalUpdated = false;

  for (const entry of entries) {
    const stats = getPlayerStats.get(chatId, entry.name) as {
      best_win: number;
      best_win_game: number | null;
      best_win_created_at: string | null;
      longest_win_streak: number;
      current_win_streak: number;
    } | undefined;

    let bestWin = stats?.best_win ?? 0;
    let bestWinGame = stats?.best_win_game ?? null;
    let bestWinAt = stats?.best_win_created_at ?? null;
    let longestStreak = stats?.longest_win_streak ?? 0;
    let currentStreak = stats?.current_win_streak ?? 0;

    let personalBest = false;
    let globalBest = false;
    let streakRecord = false;

    if (entry.amount > 0) {
      currentStreak += 1;
      if (currentStreak > longestStreak) {
        longestStreak = currentStreak;
        streakRecord = true;
      }
      if (entry.amount > bestWin) {
        bestWin = entry.amount;
        bestWinGame = gameId;
        bestWinAt = tableDate;
        personalBest = true;
      }
      if (bestGlobal == null || entry.amount > bestGlobal) {
        bestGlobal = entry.amount;
        bestGlobalPlayer = entry.name;
        bestGlobalGame = gameId;
        bestGlobalAt = tableDate;
        globalBest = true;
        globalUpdated = true;
      }
    } else {
      currentStreak = 0;
    }

    upsertPlayerStats.run(
      chatId,
      entry.name,
      bestWin,
      bestWinGame,
      bestWinAt,
      longestStreak,
      currentStreak,
      now
    );

    if (entry.amount > 0) {
      flags.set(entry.name, { personalBest, globalBest, currentStreak, streakRecord });
    }
  }

  if (globalUpdated && bestGlobal != null) {
    upsertGlobalStats.run(chatId, bestGlobal, bestGlobalPlayer, bestGlobalGame, bestGlobalAt);
  }

  return flags;
}

async function finalizeResults(ctx: any, chatId: number, normalized: Delta[], tableName: string) {
  const merged = mergeDuplicatePlayers(normalized);
  const { plan, totalMismatch, kitty } = minimalPayoutPlan(merged);
  const winners = merged.filter((d) => d.amount > 0);
  const perWinner = winners
    .map((w) => ({ player: w.name, wonKzt: w.amount, pts: kztToPoints(w.amount) }))
    .filter((x) => x.pts > 0);

  const { gameId } = db.transaction(() => {
    const inserted = insertGame.run(chatId, new Date().toISOString(), tableName, JSON.stringify(merged), totalMismatch);
    const id = Number(inserted.lastInsertRowid);
    for (const d of merged) insertGamePlayer.run(chatId, id, d.name, d.amount);
    return { gameId: id };
  })();

  const performanceFlags = updatePerformanceStats(chatId, gameId, tableName, merged);

  const changes = updateEloForGame(chatId, gameId, merged);
  const sections = buildResultsSections(tableName, plan, totalMismatch, kitty, changes);
  await sendHtmlSections(ctx, sections, RESULTS_NAV_KEYBOARD);

  const now = new Date().toISOString();

  db.transaction(() => {
    for (const w of perWinner) {
      const row = getBalance.get(chatId, w.player) as { points: number } | undefined;
      const newBal = (row?.points || 0) + w.pts;
      upsertBalance.run(chatId, w.player, newBal, now);
      insertLedger.run(chatId, now, gameId, w.player, w.wonKzt, w.pts, 'Auto-award after /results');
    }
  })();

  const totalPointsToMint = perWinner.reduce((s, x) => s + x.pts, 0);
  if (totalPointsToMint > 0) {
    try {
      const res = await bankMint(totalPointsToMint);
      insertBankMint.run(chatId, now, gameId, totalPointsToMint, res?.sig ?? null, res?.ata ?? null);
      const lines = [`🏦 Bank minted ${fmtMono(String(totalPointsToMint))} points.`];
      if (res?.sig) {
        const txUrl = buildExplorerLink('tx', res.sig);
        lines.push(`Tx: ${fmtLink('View on Solana', txUrl)}`);
      }
      await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
    } catch (e: any) {
      insertBankMint.run(chatId, now, gameId, totalPointsToMint, null, null);
      console.error('Bank mint error:', e);
      await ctx.reply(`❌ Bank mint failed: ${fmtMono(e?.message ?? String(e))}`, { parse_mode: 'HTML' });
    }
  }

  const playersCount = merged.length;
  const totalBuyinsKzt = merged.filter((d) => d.amount > 0).reduce((s, d) => s + d.amount, 0);
  const totalBuyinsPts = kztToPoints(totalBuyinsKzt);
  const dateISO = new Date().toISOString().slice(0, 10);
  const historyMetrics = getHistoricalWinnerMetrics(chatId, 500);

  const mintingEnabled = isBadgeMintingReady();
  for (const w of perWinner) {
    const seed = `${w.player}|${gameId}|${dateISO}`;
    const faceFilename = pickFaceFilenameByPerformance(
      w.pts,
      Math.max(1, totalBuyinsPts),
      playersCount,
      seed,
      historyMetrics
    );
    const faceSVGRaw = loadCardSVGOrThrow(faceFilename);

        const { faceSVG, rarity, metric } = generateWinnerCardBadge({
          playerId: String(w.player),
          gameId: String(gameId),
          dateISO,
          faceSVGRaw,
          delta: w.pts,
          totalBuyins: Math.max(1, totalBuyinsPts),
          players: playersCount,
          historyMetrics,
        });

    const svgBuffer = Buffer.from(faceSVG, 'utf8');
    const pngBuffer = await sharp(svgBuffer).png().toBuffer();

    const dir = path.join(process.cwd(), 'badges');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const safeName = w.player.replace(/[^\w.-]+/g, '_');
    const ts = Date.now();
    const facePng = path.join(dir, `badge_${safeName}_${ts}.png`);
    await fs.promises.writeFile(facePng, pngBuffer);

    const performance = performanceFlags.get(w.player);
    const rarityLabel = rarity.toUpperCase();
    const captionLines = [
      `<b>${escapeHtml(w.player)}</b> — ${fmtMono(String(w.pts))} pts — ${fmtBold(rarityLabel)}`,
      '',
    ];
    if (performance?.globalBest) captionLines.push('👑 Overall best performance!', '');
    else if (performance?.personalBest) captionLines.push('🌟 Personal best performance!', '');
    if ((performance?.currentStreak ?? 0) >= 2) {
      const suffix = performance?.streakRecord ? ' (new record!)' : '';
      captionLines.push(`🔥 Win streak: ${performance?.currentStreak}${suffix}`, '');
    }

    if (mintingEnabled) {
      try {
        const minted = await uploadBadgeAndMint({
          chatId,
          gameId,
          tableName,
          playerName: w.player,
          playerId: w.player,
          rarity,
          metric,
          points: w.pts,
          players: playersCount,
          dateISO,
          pngBuffer,
        });
        const imageLink = fmtLink('Image', minted.imageGateway || minted.imageUri);
        const metadataLink = fmtLink('Metadata', minted.metadataGateway || minted.metadataUri);
        captionLines.push(`🏅 ${fmtBold('NFT minted')}`, `• ${imageLink}`, `• ${metadataLink}`);
        if (minted.mintAddress) {
          const mintUrl = buildExplorerLink('address', minted.mintAddress);
          captionLines.push(`• ${fmtLink('Mint on Explorer', mintUrl)}`);
        }
        if (minted.signature) {
          const txUrl = buildExplorerLink('tx', minted.signature);
          captionLines.push(`• ${fmtLink('Transaction', txUrl)}`);
        }
        captionLines.push('');
      } catch (err: any) {
        console.error('Badge NFT mint failed:', err);
        captionLines.push(`⚠️ NFT mint failed: ${fmtMono(err?.message ?? String(err))}`, '');
      }
    }

    await ctx.replyWithPhoto({ source: pngBuffer }, { caption: captionLines.join('\n'), parse_mode: 'HTML' });
  }
}

// ---------- Public: register ----------
export function register(bot: Telegraf) {
  bot.command('results', async (ctx) => {
    if (!ensureAccess(ctx, 'admin', '/results')) return;
    const chatId = Number(ctx.chat?.id);
    const messageText =
      (ctx.message && 'text' in ctx.message ? ((ctx.message as any).text as string) : '') ?? '';

    try {
      const parsed = parseResults(messageText);
      const tableName = new Date().toISOString().slice(0, 10);

      const prepared: PendingEntry[] = parsed.deltas.map((d) => ({
        rawName: d.name,
        cleanedName: cleanDisplayName(d.name),
        amount: quantize(d.amount),
      }));

      const candidates = buildKnownPlayers(chatId);
      const resolvedEntries = prepared.map((entry) => resolveEntry(entry, candidates));
      const hasAmbiguity = resolvedEntries.some((entry) => entry.suggestions && entry.suggestions.length);

      if (hasAmbiguity) {
        const userId = Number(ctx.from?.id ?? 0);
        const submission = createPendingSubmission(chatId, userId, tableName, resolvedEntries);
        const entryIndex = findNextAmbiguousIndex(submission.entries);
        if (entryIndex === -1) {
          pendingSubmissions.delete(submission.id);
          await finalizeResults(ctx, chatId, collectResolvedEntries(submission.entries), tableName);
          return;
        }
        const sent = await ctx.reply(
          buildAmbiguityPrompt(submission.entries[entryIndex], entryIndex, submission.entries.length),
          {
            parse_mode: 'HTML',
            reply_markup: buildAmbiguityKeyboard(
              submission.id,
              entryIndex,
              submission.entries[entryIndex]
            ),
          }
        );
        submission.messageId = sent.message_id;
        return;
      }

      await finalizeResults(ctx, chatId, collectResolvedEntries(resolvedEntries), tableName);
    } catch (e: any) {
      await ctx.reply('Error: ' + escapeHtml(e?.message ?? String(e)), { parse_mode: 'HTML' });
    }
  });

  bot.action(new RegExp(`^${RESOLUTION_PREFIX}\\|`), async (ctx) => {
    if (ctx.updateType !== 'callback_query') return;
    const cb = ctx.callbackQuery;
    if (!cb || !('data' in cb) || typeof cb.data !== 'string') return;
    const raw = cb.data;
    const parsed = parseResolutionData(raw);
    if (!parsed) return;
    const submission = pendingSubmissions.get(parsed.submissionId);
    if (!submission) {
      await ctx.answerCbQuery('Session expired', { show_alert: true }).catch(() => {});
      await ctx.editMessageText('⏱ Session expired. Please resend /results.', { parse_mode: 'HTML' }).catch(() => {});
      return;
    }
    const actorId = Number(ctx.from?.id ?? 0);
    if (actorId !== submission.userId) {
      await ctx.answerCbQuery('Only the host can confirm these names.', { show_alert: true }).catch(() => {});
      return;
    }
    const entry = submission.entries[parsed.entryIndex];
    if (!entry) {
      await ctx.answerCbQuery('Invalid selection', { show_alert: true }).catch(() => {});
      return;
    }

    if (parsed.choice === 'cancel') {
      pendingSubmissions.delete(submission.id);
      await ctx.editMessageText('❌ Mapping cancelled.', { parse_mode: 'HTML' }).catch(() => {});
      await ctx.answerCbQuery('Cancelled').catch(() => {});
      return;
    }

    if (parsed.choice === 'keep') {
      entry.resolvedName = entry.cleanedName;
    } else if (parsed.choice.startsWith('s')) {
      const suggestionIndex = Number(parsed.choice.slice(1));
      const suggestion = entry.suggestions?.[suggestionIndex];
      if (!suggestion) {
        await ctx.answerCbQuery('Option unavailable.', { show_alert: true }).catch(() => {});
        return;
      }
      entry.resolvedName = suggestion.name;
    } else {
      await ctx.answerCbQuery('Unknown option', { show_alert: true }).catch(() => {});
      return;
    }
    entry.suggestions = undefined;
    await ctx.answerCbQuery('Saved').catch(() => {});

    const nextIndex = findNextAmbiguousIndex(submission.entries);
    if (nextIndex === -1) {
      pendingSubmissions.delete(submission.id);
      await ctx.editMessageText('✅ Player mapping confirmed. Processing...', { parse_mode: 'HTML' }).catch(() => {});
      try {
        await finalizeResults(
          ctx,
          submission.chatId,
          collectResolvedEntries(submission.entries),
          submission.tableName
        );
      } catch (e: any) {
        await ctx.reply('Error: ' + escapeHtml(e?.message ?? String(e)), { parse_mode: 'HTML' });
      }
      return;
    }

    await ctx
      .editMessageText(
        buildAmbiguityPrompt(submission.entries[nextIndex], nextIndex, submission.entries.length),
        {
          parse_mode: 'HTML',
          reply_markup: buildAmbiguityKeyboard(
            submission.id,
            nextIndex,
            submission.entries[nextIndex]
          ),
        }
      )
      .catch(() => {});
  });
}


