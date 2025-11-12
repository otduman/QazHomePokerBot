import fs from 'fs';

const RPC = process.env.SOLANA_RPC || 'https://api.devnet.solana.com';
const KEYPAIR_PATH = process.env.SOLANA_KEYPAIR!;
const MINT = process.env.SPL_POINTS_MINT!;
if (!KEYPAIR_PATH || !MINT) throw new Error('Missing SOLANA_KEYPAIR or SPL_POINTS_MINT');

async function loadWeb3() { return await import('@solana/web3.js'); }
async function loadSpl()  { return await import('@solana/spl-token'); }
async function loadMetaplex() { return await import('@metaplex-foundation/js'); }

function loadKeypair() {
  const raw = fs.readFileSync(KEYPAIR_PATH, 'utf8');
  const arr = JSON.parse(raw);
  return (async () => {
    const web3: any = await loadWeb3();
    const secret = Uint8Array.from(arr);
    return web3.Keypair.fromSecretKey(secret);
  })();
}

export async function bankMint(amount: number) {
  if (amount <= 0) return null;
  const web3: any = await loadWeb3();
  const spl: any = await loadSpl();

  const connection = new web3.Connection(RPC, 'confirmed');
  const bank = await loadKeypair();
  const mintPubkey = new web3.PublicKey(MINT);

  const ata = await spl.getOrCreateAssociatedTokenAccount(connection, bank, mintPubkey, bank.publicKey);
  const sig = await spl.mintTo(connection, bank, mintPubkey, ata.address, bank, amount);
  return { sig, ata: ata.address.toBase58() };
}

// add:
export async function sendMemoTx(memo: string): Promise<string> {
  const web3: any = await loadWeb3();
  const connection = new web3.Connection(RPC, 'confirmed');
  const payer = await loadKeypair();
  const memoProgramId = new web3.PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

  const ix = new web3.TransactionInstruction({
    keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: false }],
    programId: memoProgramId,
    data: Buffer.from(memo, 'utf8'),
  });

  const tx = new web3.Transaction().add(ix);
  const sig = await web3.sendAndConfirmTransaction(connection, tx, [payer]);
  return sig;
}

export async function mintBadgeNft(params: { name: string; uri: string; symbol?: string; sellerFeeBasisPoints?: number }) {
  const web3: any = await loadWeb3();
  const { Metaplex, keypairIdentity } = await loadMetaplex() as any;
  const connection = new web3.Connection(RPC, 'confirmed');
  const authority = await loadKeypair();
  const mx = Metaplex.make(connection).use(keypairIdentity(authority));

  const output = await mx.nfts().create({
    uri: params.uri,
    name: params.name,
    symbol: params.symbol ?? process.env.NFT_SYMBOL ?? 'HPN',
    sellerFeeBasisPoints: params.sellerFeeBasisPoints ?? 0,
    isMutable: true,
  });

  const mintAddress =
    output?.mintAddress?.toBase58?.() ?? output?.mintAddress?.toString?.() ?? String(output?.mintAddress ?? '');
  const signature = output?.response?.signature ?? output?.response?.txId ?? output?.txId ?? '';

  return { mintAddress, signature };
}
