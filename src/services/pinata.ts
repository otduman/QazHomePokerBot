import crypto from 'crypto';

type HeadersMap = Record<string, string>;

const PINATA_BASE = (process.env.PINATA_API_BASE || 'https://api.pinata.cloud').replace(/\/+$/, '');
const PINATA_GATEWAY = (process.env.PINATA_GATEWAY || 'https://gateway.pinata.cloud/ipfs').replace(/\/+$/, '');
const PINATA_JWT = process.env.PINATA_JWT;
const PINATA_API_KEY = process.env.PINATA_API_KEY;
const PINATA_API_SECRET = process.env.PINATA_API_SECRET;

export type PinataMetadata = {
  name?: string;
  keyvalues?: Record<string, string | number | boolean>;
};

export interface PinFileParams {
  filename: string;
  data: Buffer;
  contentType?: string;
  metadata?: PinataMetadata;
  options?: Record<string, unknown>;
}

export interface PinJsonParams {
  name?: string;
  payload: Record<string, unknown>;
  options?: Record<string, unknown>;
  metadata?: PinataMetadata;
}

export interface PinataPinResult {
  cid: string;
  uri: string;
  gatewayUrl: string;
}

function authHeaders(): HeadersMap {
  if (PINATA_JWT) return { Authorization: `Bearer ${PINATA_JWT}` };
  if (PINATA_API_KEY && PINATA_API_SECRET) {
    return {
      pinata_api_key: PINATA_API_KEY,
      pinata_secret_api_key: PINATA_API_SECRET,
    };
  }
  throw new Error('Pinata credentials are not configured');
}

export function isPinataConfigured(): boolean {
  return Boolean(PINATA_JWT || (PINATA_API_KEY && PINATA_API_SECRET));
}

function boundaryChunk() {
  return `----hpbboundary${crypto.randomBytes(12).toString('hex')}`;
}

function buildMultipart(parts: { name: string; filename?: string; contentType?: string; data: Buffer }[]) {
  const boundary = boundaryChunk();
  const buffers: Buffer[] = [];
  for (const part of parts) {
    let header = `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"`;
    if (part.filename) header += `; filename="${part.filename}"`;
    header += '\r\n';
    if (part.contentType) header += `Content-Type: ${part.contentType}\r\n`;
    header += '\r\n';
    buffers.push(Buffer.from(header, 'utf8'));
    buffers.push(part.data);
    buffers.push(Buffer.from('\r\n', 'utf8'));
  }
  buffers.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    body: Buffer.concat(buffers),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function normalizeKeyvalues(values?: Record<string, string | number | boolean>) {
  if (!values) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) out[key] = String(value);
  return out;
}

function toResult(cid: string): PinataPinResult {
  const cleanCid = cid.trim();
  return {
    cid: cleanCid,
    uri: `ipfs://${cleanCid}`,
    gatewayUrl: `${PINATA_GATEWAY}/${cleanCid}`,
  };
}

async function requestJson<T>(url: string, init: RequestInit) {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Pinata request failed (${res.status} ${res.statusText}): ${text}`.trim());
  }
  return (await res.json()) as T;
}

export async function pinFileToIpfs(params: PinFileParams): Promise<PinataPinResult> {
  if (!isPinataConfigured()) throw new Error('Pinata is not configured');
  const parts: { name: string; filename?: string; contentType?: string; data: Buffer }[] = [
    {
      name: 'file',
      filename: params.filename,
      contentType: params.contentType || 'application/octet-stream',
      data: params.data,
    },
  ];
  if (params.metadata) {
    parts.push({
      name: 'pinataMetadata',
      contentType: 'application/json',
      data: Buffer.from(
        JSON.stringify({
          name: params.metadata.name || params.filename,
          keyvalues: normalizeKeyvalues(params.metadata.keyvalues),
        }),
        'utf8'
      ),
    });
  }
  if (params.options) {
    parts.push({
      name: 'pinataOptions',
      contentType: 'application/json',
      data: Buffer.from(JSON.stringify(params.options), 'utf8'),
    });
  }
  const { body, contentType } = buildMultipart(parts);
  const json = await requestJson<{ IpfsHash: string }>(`${PINATA_BASE}/pinning/pinFileToIPFS`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': contentType },
    body,
  });
  return toResult(json.IpfsHash);
}

export async function pinJsonToIpfs(params: PinJsonParams): Promise<PinataPinResult> {
  if (!isPinataConfigured()) throw new Error('Pinata is not configured');
  const body = {
    pinataMetadata: params.metadata
      ? {
          name: params.metadata.name,
          keyvalues: normalizeKeyvalues(params.metadata.keyvalues),
        }
      : params.name
      ? { name: params.name }
      : undefined,
    pinataOptions: params.options,
    pinataContent: params.payload,
  };
  const json = await requestJson<{ IpfsHash: string }>(`${PINATA_BASE}/pinning/pinJSONToIPFS`, {
    method: 'POST',
    headers: {
      ...authHeaders(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return toResult(json.IpfsHash);
}
