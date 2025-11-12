import crypto from 'crypto';
import { pinFileToIpfs, pinJsonToIpfs, isPinataConfigured } from './pinata';
import { mintBadgeNft } from '../solana';

const NFT_SYMBOL = process.env.NFT_SYMBOL || 'HPN';
const NFT_CREATOR_NAME = process.env.NFT_CREATOR_NAME || 'Home Poker';
const BADGE_MINT_DISABLED = process.env.DISABLE_BADGE_MINT === '1';

export interface BadgeUploadParams {
  chatId: number;
  gameId: number;
  tableName: string;
  playerName: string;
  playerId: string;
  rarity: string;
  metric: number;
  points: number;
  players: number;
  dateISO: string;
  pngBuffer: Buffer;
}

export interface BadgeMintResult {
  imageUri: string;
  metadataUri: string;
  imageGateway: string;
  metadataGateway: string;
  mintAddress?: string;
  signature?: string;
}

export function isBadgeMintingReady(): boolean {
  return !BADGE_MINT_DISABLED && isPinataConfigured();
}

export async function uploadBadgeAndMint(params: BadgeUploadParams): Promise<BadgeMintResult> {
  if (!isBadgeMintingReady()) throw new Error('Badge minting is not enabled');

  const alias = anonymizePlayer(params.playerName);
  const safePlayer = params.playerName.replace(/[^\w.-]+/g, '_');
  const baseName = `${params.chatId}_${params.gameId}_${safePlayer}_${Date.now()}`.replace(/[^\w.-]+/g, '_');
  const storedFilename = `${baseName}.png`;

  const pngUpload = await pinFileToIpfs({
    filename: storedFilename,
    data: params.pngBuffer,
    contentType: 'image/png',
    metadata: {
      name: `${alias} — PNG`,
      keyvalues: {
        chat_id: params.chatId,
        game_id: params.gameId,
        table: params.tableName,
        rarity: params.rarity,
        alias,
        format: 'png',
      },
    },
    options: { cidVersion: 1 },
  });

  const metadata = buildBadgeMetadata({
    ...params,
    imageUri: pngUpload.uri,
    alias,
  });

  const metadataUpload = await pinJsonToIpfs({
    name: `${alias} — ${params.dateISO}`,
    payload: metadata,
    metadata: {
      name: `${alias} — metadata`,
      keyvalues: {
        chat_id: params.chatId,
        game_id: params.gameId,
        rarity: params.rarity,
        alias,
      },
    },
    options: { cidVersion: 1 },
  });

  const mint = await mintBadgeNft({
    name: metadata.name,
    uri: metadataUpload.uri,
    symbol: NFT_SYMBOL,
  });

  return {
    imageUri: pngUpload.uri,
    metadataUri: metadataUpload.uri,
    imageGateway: pngUpload.gatewayUrl,
    metadataGateway: metadataUpload.gatewayUrl,
    mintAddress: mint?.mintAddress,
    signature: mint?.signature,
  };
}

function buildBadgeMetadata(params: BadgeUploadParams & { imageUri: string; alias: string }) {
  const { alias, dateISO, rarity, metric, points, players, tableName } = params;
  const name = `Home Poker Badge — ${dateISO}`;
  const description = `Home Poker winner badge minted on ${dateISO}. Rarity: ${rarity}.`;
  const attributes = [
    { trait_type: 'Alias', value: alias },
    { trait_type: 'Table', value: tableName },
    { trait_type: 'Rarity', value: rarity },
    { trait_type: 'Points Won', value: points },
    { trait_type: 'Players', value: players },
    { trait_type: 'Metric', value: Number(metric.toFixed(4)) },
    { trait_type: 'Date', value: dateISO },
  ];
  return {
    name,
    symbol: NFT_SYMBOL,
    description,
    image: params.imageUri,
    seller_fee_basis_points: 0,
    attributes,
    properties: {
      category: 'image',
      creators: [{ name: NFT_CREATOR_NAME }],
      files: [{ uri: params.imageUri, type: 'image/png' }],
    },
  };
}

function anonymizePlayer(name: string): string {
  const hash = crypto.createHash('sha256').update(name).digest('hex').slice(0, 8).toUpperCase();
  return `Player-${hash}`;
}
