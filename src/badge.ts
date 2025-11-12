// src/badge.ts
// Face-only badge generator (PURE). No fs/db/sharp here.
// - Card fills the whole canvas (no external margin).
// - Strips white bg from face SVG so effects are visible.
// - Recolors black ink to a player/game hue (explicit + implicit blacks).
// - Inside-card effects only: foil stripes, rays, gloss, and a cohesive "fracture" tessellation.
// - Returns SVG to rasterize with Sharp or Resvg.

import crypto from "node:crypto";

/* ----------------------------- Types & Config ----------------------------- */

export type Rarity = "Common" | "Uncommon" | "Rare" | "Epic" | "Legendary" | "Mythic";

export interface RarityInputs {
  delta: number;          // winner's net points (in "pts")
  totalBuyins: number;    // sum of buy-ins for the table (same base unit)
  players: number;        // number of distinct players
}

export interface GenerateBadgeParams extends RarityInputs {
  playerId: string;       // stable identity (tg id/username)
  gameId: string;         // session id
  dateISO: string;        // YYYY-MM-DD
  faceSVGRaw: string;     // monochrome card face (black ink on white)
  historyMetrics?: number[]; // optional: for percentile rarity
  width?: number;         // default 750
  height?: number;        // default 1050
}

export interface GenerateBadgeResult {
  faceSVG: string;
  rarity: Rarity;
  hue: number;            // 0..359 deterministic
  metric: number;
  thresholds: {
    mode: "dynamic" | "cold";
    p50?: number; p75?: number; p90?: number; p97?: number; p995?: number;
    cold?: { uncommon: number; rare: number; epic: number; legendary: number; mythic: number };
    sampleSize: number;
  };
}

/* ----------------------- Rarity thresholds & percentiles ------------------ */

/**
 * Minimum number of historical samples required to trust the distribution
 * and switch from static thresholds to percentile-based thresholds.
 *
 * - Set to 2 to "enable averages early" (as you asked).
 * - Increase if you want to be more conservative before using history.
 */
const MIN_HISTORY_SAMPLES = 2;

/**
 * Percentiles for dynamic rarity cuts when enough history is available.
 *
 * Mapping:
 *  - p50  → Uncommon boundary (median performer becomes Uncommon)
 *  - p75  → Rare boundary     (top 25% → Rare+)
 *  - p90  → Epic boundary     (top 10% → Epic+)
 *  - p97  → Legendary boundary(top 3% → Legendary+)
 *  - p99.5→ Mythic boundary   (top 0.5% → Mythic)
 *
 * Tune these to make tiers rarer or more generous. Higher numbers
 * make top tiers rarer; lower numbers make them easier to reach.
 */
const PCTS = {
  uncommon: 0.50,
  rare:     0.75,
  epic:     0.90,
  legendary:0.97,
  mythic:   0.995,
} as const;

/**
 * Cold-start thresholds when there isn't enough history.
 * These are applied to the session performance metric M:
 *    M = (delta / totalBuyins) * sqrt(players / 4)
 *
 * Interpret these as "how big M must be to reach a tier".
 * Raising a value makes that tier harder to reach (stricter).
 *
 * Defaults below are moderate; if you want stricter early behavior,
 * increase them (e.g., mythic 0.78, legendary 0.62, etc.).
 */
const COLD_THRESH = {
  mythic:    0.70,
  legendary: 0.55,
  epic:      0.35,
  rare:      0.20,
  uncommon:  0.10,
} as const;

/* --------------------------------- API ----------------------------------- */

export function generateWinnerCardBadge(params: GenerateBadgeParams): GenerateBadgeResult {
  const { playerId, gameId, dateISO, faceSVGRaw, delta, totalBuyins, players } = params;
  if (!faceSVGRaw || !faceSVGRaw.trim()) throw new Error("Empty faceSVGRaw passed to badge generator");

  const width = params.width ?? 750;
  const height = params.height ?? 1050;

  // Metric + rarity
  const metric = computeMetric({ delta, totalBuyins, players });
  const rarityInfo = getRarityFromHistory(metric, params.historyMetrics, { playerId, gameId });

  // Deterministic hue from identity
  const hueSeed = `${playerId}|${gameId}|${dateISO}`;
  const hue = deterministicHue(hueSeed);

  // Build final SVG (filter-free)
  const faceSVG = buildCardSVG({
    baseSVGRaw: faceSVGRaw,
    hue,
    rarity: rarityInfo.tier,
    width,
    height,
    seed: hueSeed,
  });

  return {
    faceSVG,
    rarity: rarityInfo.tier,
    hue,
    metric,
    thresholds: rarityInfo.thresholds,
  };
}

/* ---------------------------- Rarity & Metrics ---------------------------- */

/**
 * Session performance metric:
 *   M = (delta / totalBuyins) * sqrt(players / 4)
 *
 * - Scales by table size (sqrt(players / 4)) so the same absolute win at
 *   a bigger table is rewarded a bit more.
 * - Normalized by totalBuyins to compare across sessions.
 */
export function computeMetric({ delta, totalBuyins, players }: RarityInputs): number {
  if (totalBuyins <= 0 || players <= 0) return 0;
  return (delta / totalBuyins) * Math.sqrt(players / 4);
}

function getRarityFromHistory(
  metric: number,
  historyMetrics: number[] | undefined,
  identity: { playerId: string; gameId: string }
): { tier: Rarity; thresholds: GenerateBadgeResult["thresholds"] } {
  const hist = Array.isArray(historyMetrics) ? historyMetrics.filter(Number.isFinite) : [];

  // Cold start (or thin history): keep static thresholds (stricter or looser per COLD_THRESH).
  if (hist.length < MIN_HISTORY_SAMPLES) {
    const tier: Rarity =
      metric >= COLD_THRESH.mythic ? "Mythic" :
      metric >= COLD_THRESH.legendary ? "Legendary" :
      metric >= COLD_THRESH.epic ? "Epic" :
      metric >= COLD_THRESH.rare ? "Rare" :
      metric >= COLD_THRESH.uncommon ? "Uncommon" : "Common";

    return {
      tier,
      thresholds: {
        mode: "cold" as const,
        cold: { ...COLD_THRESH },
        sampleSize: hist.length,
      },
    };
  }

  // Dynamic thresholds from the player's chat history:
  // percentile cuts at {p50,p75,p90,p97,p99.5}.
  const sorted = hist.slice().sort((a,b)=>a-b);
  const cuts = {
    p50: percentile(sorted, PCTS.uncommon),
    p75: percentile(sorted, PCTS.rare),
    p90: percentile(sorted, PCTS.epic),
    p97: percentile(sorted, PCTS.legendary),
    p995: percentile(sorted, PCTS.mythic),
  };

  let tier: Rarity =
    metric >= cuts.p995 ? "Mythic" :
    metric >= cuts.p97 ? "Legendary" :
    metric >= cuts.p90 ? "Epic" :
    metric >= cuts.p75 ? "Rare" :
    metric >= cuts.p50 ? "Uncommon" : "Common";

  /**
   * Deterministic tie-break nudges:
   * If the metric falls exactly on a boundary, we flip a deterministic sign
   * to avoid oscillating between two tiers due to floating-point noise.
   * This ensures the same identity yields the same side of the boundary.
   */
  const eps = 1e-12;
  const sig = boundarySign(`${identity.playerId}|${identity.gameId}`);
  if (Math.abs(metric - cuts.p50) < eps && sig < 0) tier = "Common";
  if (Math.abs(metric - cuts.p75) < eps && sig < 0) tier = "Uncommon";
  if (Math.abs(metric - cuts.p90) < eps && sig < 0) tier = "Rare";
  if (Math.abs(metric - cuts.p97) < eps && sig < 0) tier = "Epic";
  if (Math.abs(metric - cuts.p995) < eps && sig < 0) tier = "Legendary";

  return {
    tier,
    thresholds: {
      mode: "dynamic" as const,
      ...cuts,
      sampleSize: sorted.length,
    },
  };
}

/* ----------------------------- SVG generation ----------------------------- */

/** Deterministic hue from string key. */
function deterministicHue(key: string): number {
  const h = crypto.createHash("sha1").update(key).digest("hex");
  return parseInt(h.slice(0, 8), 16) % 360;
}
/** Deterministic sign (-1 | +1). */
function boundarySign(key: string): number {
  const b = crypto.createHash("sha1").update(key).digest()[0] - 128;
  return b >= 0 ? 1 : -1;
}
/** 32-bit hash + small PRNG for layout. */
function hash32(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i=0;i<s.length;i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function prng(seed: string): () => number {
  let a = hash32(seed);
  return function() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Hash-based 0..1 noise that does NOT advance the PRNG (stable from keys). */
function rand01From(key: string): number {
  return hash32(key) / 4294967296; // 2^32
}

/* --------- Small coherent value-noise & domain-warp helpers (no filters) -------- */

function smoothstep(t: number): number { return t * t * (3 - 2 * t); }
function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }

/** 2D value-noise in [0,1], coherent and seed-stable. `freq` controls cell count. */
function valueNoise2D(x: number, y: number, seed: string, salt: string, freq = 3): number {
  const xf = x * freq, yf = y * freq;
  const x0 = Math.floor(xf), y0 = Math.floor(yf);
  const x1 = x0 + 1, y1 = y0 + 1;
  const tx = smoothstep(xf - x0), ty = smoothstep(yf - y0);
  const n00 = rand01From(`${seed}|${salt}|${x0},${y0}`);
  const n10 = rand01From(`${seed}|${salt}|${x1},${y0}`);
  const n01 = rand01From(`${seed}|${salt}|${x0},${y1}`);
  const n11 = rand01From(`${seed}|${salt}|${x1},${y1}`);
  const nx0 = lerp(n00, n10, tx);
  const nx1 = lerp(n01, n11, tx);
  return lerp(nx0, nx1, ty);
}

/* ------------------------- Palette (no filters used) ---------------------- */

function palette(h: number, rarity: Rarity) {
  const sat =
    rarity === "Mythic" ? 80 :
    rarity === "Legendary" ? 76 :
    rarity === "Epic" ? 72 :
    rarity === "Rare" ? 66 :
    rarity === "Uncommon" ? 60 : 54;

  const cardWhite = "#ffffff";
  const bg1 = `hsl(${(h + 12) % 360}, ${sat - 6}%, 96%)`; // very light to keep card bright
  const bg2 = `hsl(${(h + 340) % 360}, ${sat}%, 90%)`;
  const ink = `hsl(${h}, ${sat + 4}%, 40%)`;
  const facetHi = `hsl(${(h + 8) % 360}, ${sat + 2}%, 76%)`;
  const facetLo = `hsl(${(h + 328) % 360}, ${Math.max(50, sat - 6)}%, 62%)`;
  const frame1 = `hsl(${h}, ${Math.min(88, sat + 10)}%, 58%)`;
  const frame2 = `hsl(${(h + 20) % 360}, ${Math.min(90, sat + 14)}%, 54%)`;
  const border = `hsl(${h}, ${Math.max(40, sat - 20)}%, 32%)`;
  return { cardWhite, bg1, bg2, ink, facetHi, facetLo, frame1, frame2, border };
}

/** Sanitize SVG: strip BOM, XML, DOCTYPE. */
function sanitizeSVG(raw: string): string {
  let s = raw.replace(/^\uFEFF/, "");
  s = s.replace(/<\?xml[^>]*\?>/gi, "");
  s = s.replace(/<!DOCTYPE[^>]*>/gi, "");
  return s.trim();
}

/**
 * Remove obvious white background shapes so effects are visible.
 */
function stripWhiteBackground(raw: string): string {
  let s = sanitizeSVG(raw);

  // Remove plain white rects
  s = s.replace(
    /<rect\b([^>]*?)\bfill\s*=\s*"(?:#fff(?:fff)?|white)"([^>]*)\/?>/gi,
    (m) => (/\bstroke\s*=/.test(m) ? m.replace(/fill\s*=\s*"[^"]*"/i, 'fill="none"') : "")
  );

  // Remove white paths without stroke
  s = s.replace(
    /<path\b([^>]*?)\bfill\s*=\s*"(?:#fff(?:fff)?|white)"([^>]*?)\/?>/gi,
    (m) => (/\bstroke\s*=/.test(m) ? m.replace(/fill\s*=\s*"[^"]*"/i, 'fill="none"') : "")
  );

  return s;
}

/**
 * Recolor explicit & implicit blacks to a target color.
 */
function recolorMonochromeSVG(raw: string, targetColor: string): string {
  let s = sanitizeSVG(raw);

  // Attribute blacks
  s = s.replace(/\b(fill|stroke)\s*=\s*"(#000000|#000|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)|black)"/gi,
    (_m, attr) => `${attr}="${targetColor}"`);

  // Inline styles
  s = s.replace(/style="([^"]*)"/gi, (_m, style) => {
    const replaced = style
      .replace(/fill\s*:\s*(#000000|#000|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)|black)/gi, `fill:${targetColor}`)
      .replace(/stroke\s*:\s*(#000000|#000|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)|black)/gi, `stroke:${targetColor}`);
    return `style="${replaced}"`;
  });

  // currentColor support
  if (/currentColor/i.test(s)) {
    s = s.replace(/<svg\b([^>]*)>/i, (m, attrs) => {
      if (/color\s*=/.test(attrs)) {
        return m.replace(/color\s*=\s*"[^"]*"/i, `color="${targetColor}"`);
      }
      return `<svg${attrs} color="${targetColor}">`;
    });
  }

  return s;
}

/**
 * Force width/height & preserve aspect; drop x/y.
 */
function rewriteSvgDimensions(svg: string, w: number, h: number): string {
  return svg.replace(/<svg\b([^>]*)>/i, (m, attrs) => {
    let a = attrs.replace(/\s+x\s*=\s*"[^"]*"/i, "").replace(/\s+y\s*=\s*"[^"]*"/i, "");
    a = /width\s*=/.test(a) ? a.replace(/width\s*=\s*"[^"]*"/i, `width="${w}"`) : a + ` width="${w}"`;
    a = /height\s*=/.test(a) ? a.replace(/height\s*=\s*"[^"]*"/i, `height="${h}"`) : a + ` height="${h}"`;
    if (!/preserveAspectRatio=/i.test(a)) a += ` preserveAspectRatio="xMidYMid meet"`;
    return `<svg${a}>`;
  });
}

/** Build the card: everything is clipped to the rounded-rect card. */
function buildCardSVG(args: {
  baseSVGRaw: string;
  hue: number;
  rarity: Rarity;
  width: number;
  height: number;
  seed: string;
}): string {
  const { baseSVGRaw, hue, rarity, width, height, seed } = args;

  const minSide = Math.min(width, height);
  // No external margin; card is the full canvas
  const pad = 0;
  const radius = Math.round(minSide * 0.06);

  const { cardWhite, bg1, bg2, ink, facetHi, facetLo, frame1, frame2, border } = palette(hue, rarity);

  const cx = width / 2, cy = height / 2;

  // Inner content padding (breathing room for face art)
  const facePad = Math.round(minSide * 0.06);
  const faceW = width - facePad * 2;
  const faceH = height - facePad * 2;

  // Layout PRNG
  const rng = prng(seed);

  // Fracture tessellation density by rarity (cols x rows of cells → each split into two triangles)
  const density = {
    Common:     { cols: 4, rows: 6,  seam: 0.12, tint: 0.12 },
    Uncommon:   { cols: 5, rows: 7,  seam: 0.13, tint: 0.14 },
    Rare:       { cols: 6, rows: 9,  seam: 0.14, tint: 0.16 },
    Epic:       { cols: 7, rows: 10, seam: 0.16, tint: 0.18 },
    Legendary:  { cols: 8, rows: 12, seam: 0.18, tint: 0.20 },
    Mythic:     { cols: 9, rows: 13, seam: 0.20, tint: 0.22 },
  }[rarity];

  // Grid in card coordinates
  const stepX = width / density.cols;
  const stepY = height / density.rows;

  // Build a jittered grid inside the card to create coherent pieces
  const gridX: number[] = [];
  const gridY: number[] = [];
  for (let i = 0; i <= density.cols; i++) gridX.push(Math.round((i / density.cols) * width));
  for (let j = 0; j <= density.rows; j++) gridY.push(Math.round((j / density.rows) * height));

  // Jitter inner vertices (not the outer border), then apply **coherent domain-warp**
  const jx = stepX * 0.18;
  const jy = stepY * 0.18;

  // Warp amplitude scales with rarity; keeps outer frame steady
  const warpAmp = Math.min(stepX, stepY) *
    (rarity === "Mythic" ? 0.14 :
     rarity === "Legendary" ? 0.13 :
     rarity === "Epic" ? 0.12 :
     rarity === "Rare" ? 0.11 :
     rarity === "Uncommon" ? 0.10 : 0.09);

  const noiseFreq = 3.2; // coherent but not banded
  const verts: { x: number; y: number }[][] = [];
  for (let j = 0; j <= density.rows; j++) {
    const row: { x: number; y: number }[] = [];
    for (let i = 0; i <= density.cols; i++) {
      const edge = i === 0 || i === density.cols || j === 0 || j === density.rows;

      // base jitter
      let x = gridX[i] + (edge ? 0 : (rng()*2-1) * jx);
      let y = gridY[j] + (edge ? 0 : (rng()*2-1) * jy);

      // normalized coords in [0,1] for noise sampling
      const nx = i / density.cols;
      const ny = j / density.rows;

      // coherent displacements (two independent channels)
      const nxNoise = valueNoise2D(nx, ny, seed, "warpX", noiseFreq) - 0.5;
      const nyNoise = valueNoise2D(nx, ny, seed, "warpY", noiseFreq) - 0.5;

      // soften warp near edges to preserve frame orthogonality
      const edgeFalloff = edge ? 0 : Math.min(
        Math.min(nx, 1 - nx),
        Math.min(ny, 1 - ny)
      ) * 2; // 0..1 center-weighted
      const amp = warpAmp * edgeFalloff;

      x += nxNoise * amp;
      y += nyNoise * amp;

      row.push({ x, y });
    }
    verts.push(row);
  }

  // Triangles covering the card (two per cell), with randomized diagonal per cell (deterministic)
  type Tri = { points: string; i: number; j: number; which: 0|1 };
  const tris: Tri[] = [];
  for (let j = 0; j < density.rows; j++) {
    for (let i = 0; i < density.cols; i++) {
      const v00 = verts[j][i];
      const v10 = verts[j][i+1];
      const v01 = verts[j+1][i];
      const v11 = verts[j+1][i+1];

      const cellRand = rand01From(`${seed}|cell|${i},${j}`);
      const diagA = cellRand < 0.5; // true → diagonal v00→v11, false → v10→v01

      if (diagA) {
        tris.push({ points: `${v00.x},${v00.y} ${v10.x},${v10.y} ${v11.x},${v11.y}`, i, j, which: 0 });
        tris.push({ points: `${v00.x},${v00.y} ${v11.x},${v11.y} ${v01.x},${v01.y}`, i, j, which: 1 });
      } else {
        tris.push({ points: `${v00.x},${v00.y} ${v10.x},${v10.y} ${v01.x},${v01.y}`, i, j, which: 0 });
        tris.push({ points: `${v10.x},${v10.y} ${v11.x},${v11.y} ${v01.x},${v01.y}`, i, j, which: 1 });
      }
    }
  }

  // Recolor & retarget inner face SVG
  const noBg = stripWhiteBackground(baseSVGRaw);
  const recolored = recolorMonochromeSVG(noBg, ink);
  const innerSized = rewriteSvgDimensions(recolored, faceW, faceH);
  // Force implicit blacks
  const innerWrapped = `<g fill="${ink}" stroke="${ink}" color="${ink}">${sanitizeSVG(innerSized)}</g>`;

  // IDs
  const cardClipId = `cardClip-${hue}`;
  const glossId = `gloss-${hue}`;
  const foilStripeId = `foil-${hue}`;
  const bgGradId = `bg-${hue}`;

  // Foil stripes (inside card)
  const foilOpacity =
    rarity === "Mythic" ? 0.35 :
    rarity === "Legendary" ? 0.30 :
    rarity === "Epic" ? 0.25 :
    rarity === "Rare" ? 0.20 :
    rarity === "Uncommon" ? 0.15 : 0.0;

  const stripeCount =
    rarity === "Mythic" ? 22 :
    rarity === "Legendary" ? 18 :
    rarity === "Epic" ? 16 :
    rarity === "Rare" ? 14 :
    rarity === "Uncommon" ? 12 : 0;

  const stripes: string[] = [];
  if (stripeCount > 0) {
    const step = (width + height) / stripeCount;
    for (let i = 0; i < stripeCount; i++) {
      const x = -height + i * step;
      stripes.push(
        `<rect x="${x.toFixed(1)}" y="0" width="${Math.max(20, Math.round(step*0.25))}" height="${height}" fill="url(#${foilStripeId})" opacity="${foilOpacity}"/>`
      );
    }
  }

  // Rays (subtle)
  const rays: string[] = [];

  // Facet tints & seams
  const seamOpacity = density.seam;     // hairline seams strength
  const facetTint = density.tint;       // base tint strength

  // Scrambled alternation (prevents rectangular blocks): parity + a cell hash bit
  const phase = (hash32(`${seed}|phase`) & 1);

  // --- Precomputed blocks to avoid nested template literals in interpolations ---
  const gradientRef = `url(#${bgGradId})`;
  const borderStrokePaint =
    (rarity === "Rare" || rarity === "Epic" || rarity === "Legendary" || rarity === "Mythic")
      ? gradientRef
      : border;

  const raysBlock = "";

  const stripesBlock = stripeCount
    ? [
        `<g clip-path="url(#${cardClipId})" transform="rotate(-20 ${cx} ${cy})">`,
        ...stripes,
        `</g>`
      ].join("\n    ")
    : "";

  // Depth parallax shadow layer (subtle)
  const depthShadowColor = `hsla(${(hue + 210) % 360}, 30%, 18%, 1)`;
  const depthScale =
    rarity === "Mythic" ? 12 :
    rarity === "Legendary" ? 10 :
    rarity === "Epic" ? 8 :
    rarity === "Rare" ? 7 :
    rarity === "Uncommon" ? 5.5 : 4;
  const depthPolys: string[] = [];

  // Build facets with scrambled base per cell and per-triangle opacity jitter
  const facetPolys: string[] = [];
  for (let idx = 0; idx < tris.length; idx++) {
    const t = tris[idx];

    // Hash flip bit per cell to scramble the alternation
    const flipBit = (hash32(`${seed}|cb|${t.i},${t.j}`) >>> 1) & 1;
    const cellParity = ((t.i + t.j + phase + flipBit) & 1);

    // Opposite bases for the two triangles within the cell
    const baseIsHi = (cellParity === 0) ? (t.which === 0) : (t.which !== 0);
    const base = baseIsHi ? facetHi : facetLo;

    // Deterministic opacity with small jitter, slightly stronger for visibility
    const r = rand01From(`${seed}|tri|${t.i},${t.j}|${t.which}`);
    const op = Math.max(0.20, Math.min(0.60, (0.90 * facetTint) * (0.95 + 1.10 * r)));

    const depthFactor = 0.25 + 0.55 * r;
    const offsetX = depthFactor * depthScale;
    const offsetY = depthFactor * depthScale * 0.6;
    const skew = offsetX * 0.25;
    const shifted = t.points
      .split(' ')
      .map((pair) => {
        const [px, py] = pair.split(',').map(Number);
        const sx = (px + offsetX + skew).toFixed(1);
        const sy = (py + offsetY).toFixed(1);
        return `${sx},${sy}`;
      })
      .join(' ');
    depthPolys.push(
      `<polygon points="${shifted}" fill="${depthShadowColor}" opacity="${(0.08 + depthFactor * 0.14).toFixed(2)}"/>`
    );

    facetPolys.push(`<polygon points="${t.points}" fill="${base}" opacity="${op.toFixed(2)}"/>`);
  }

  // Dual-tone seams
  const seamLightGroup =
    `<g opacity="${(seamOpacity * 0.72).toFixed(2)}">` +
      tris.map(t => `<polyline points="${t.points}" fill="none" stroke="white" stroke-width="1.25" stroke-linejoin="round"/>`).join("\n      ") +
    `</g>`;
  const seamDarkGroup =
    `<g opacity="${(seamOpacity * 0.42).toFixed(2)}">` +
      tris.map(t => `<polyline points="${t.points}" fill="none" stroke="black" stroke-width="0.65" stroke-linejoin="round"/>`).join("\n      ") +
    `</g>`;

  const facetsBlock = [
    ...depthPolys,
    ...facetPolys,
    seamLightGroup,
    seamDarkGroup
  ].join("\n    ");

  return `
<svg xmlns="http://www.w3.org/2000/svg" version="1.1"
     width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <!-- Entire card clip -->
    <clipPath id="${cardClipId}">
      <rect x="${pad}" y="${pad}" width="${width - pad*2}" height="${height - pad*2}" rx="${radius}" ry="${radius}"/>
    </clipPath>

    <!-- Soft card background gradient (very light) -->
    <linearGradient id="${bgGradId}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${bg2}"/>
      <stop offset="100%" stop-color="${bg1}"/>
    </linearGradient>

    <!-- Gloss sweep -->
    <linearGradient id="${glossId}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="white" stop-opacity="${rarity==='Common'?0.16: rarity==='Uncommon'?0.18: 0.22}"/>
      <stop offset="55%" stop-color="white" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="white" stop-opacity="0"/>
    </linearGradient>

    <!-- Foil stripe band -->
    <linearGradient id="${foilStripeId}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%"   stop-color="white" stop-opacity="0"/>
      <stop offset="50%"  stop-color="white" stop-opacity="1"/>
      <stop offset="100%" stop-color="white" stop-opacity="0"/>
    </linearGradient>
  </defs>

  <!-- Card base (white) + subtle in-card bg gradient -->
  <rect x="0" y="0" width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="${cardWhite}"/>
  <rect x="0" y="0" width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="${gradientRef}" opacity="0.25" clip-path="url(#${cardClipId})"/>

  <!-- Rays inside card -->
  ${raysBlock}

  <!-- Foil stripes (Rare+) inside card, rotated -->
  ${stripesBlock}

  <!-- Face art (recolored), inset by facePad -->
  <g transform="translate(${facePad}, ${facePad})">
    ${innerWrapped}
  </g>

  <!-- Fracture facets over the whole card (organic, no rectangular cadence) -->
  <g clip-path="url(#${cardClipId})">
    ${facetsBlock}
  </g>

  <!-- Gloss sweep -->
  <path d="M 0 ${height*0.08}
           C ${width*0.20} ${-height*0.02},
             ${width - width*0.24} ${height*0.12},
             ${width} ${height*0.04}
           L ${width} 0
           L 0 0
           Z"
        fill="url(#${glossId})" clip-path="url(#${cardClipId})" />

  <!-- Border -->
  <rect x="${pad}" y="${pad}" width="${width - pad*2}" height="${height - pad*2}"
        rx="${radius}" ry="${radius}"
        fill="none"
        stroke="${borderStrokePaint}"
        stroke-width="${rarity==="Mythic"?16: rarity==="Legendary"?13: rarity==="Epic"?11: rarity==="Rare"?10: rarity==="Uncommon"?9:8}"/>
</svg>`.trim();
}


/* ------------------------------- Small utils ------------------------------ */

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const clamped = Math.min(Math.max(p, 0), 1);
  const idx = clamped * (sortedAsc.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  const w = idx - lo;
  if (hi >= sortedAsc.length) return sortedAsc[sortedAsc.length - 1];
  return sortedAsc[lo] * (1 - w) + sortedAsc[hi] * w;
}
