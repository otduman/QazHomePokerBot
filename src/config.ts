import dotenv from 'dotenv';
dotenv.config();

export const CONFIG = {
  DB_PATH: process.env.DB_PATH || 'poker.sqlite',
  UNIT: 25,
  BASE_RATING: 1500,
  K_FACTOR: 20,
  KZT_PER_POINT: Number(process.env.KZT_PER_POINT || 1000),
  SOLANA_RPC: process.env.SOLANA_RPC || 'https://api.devnet.solana.com',
  SOLANA_KEYPAIR: process.env.SOLANA_KEYPAIR || 'bot-keypair.json',
  NFT_SYMBOL: process.env.NFT_SYMBOL || 'HPN',
  WEB3_STORAGE_TOKEN: process.env.WEB3_STORAGE_TOKEN || '',
};
