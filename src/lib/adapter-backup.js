/* =====================================================================
 * Personal-backup archive helpers: ustar .tar.gz read/write in the
 * browser (gzip via CompressionStream), SHA-256 and base64 helpers.
 *
 * The archive format matches the server edition exactly:
 *   manifest.json / data.json / attachments/<file>
 * so a backup created here can be restored on the server edition and
 * vice versa (data.json uses server collection/column names).
 * ===================================================================== */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function gzipBytes(bytes) {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('This browser cannot create gzip archives (CompressionStream unavailable).');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export async function gunzipBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot read gzip archives (DecompressionStream unavailable).');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function writeOctal(header, offset, length, value) {
  const text = Math.floor(value).toString(8).padStart(length - 1, '0');
  header.set(encoder.encode(text.slice(-(length - 1))), offset);
  header[offset + length - 1] = 0;
}
function tarHeader(name, size, mtimeSeconds) {
  const header = new Uint8Array(512);
  const nameBytes = encoder.encode(name);
  if (nameBytes.length > 100) throw new Error(`Archive member name too long: ${name}`);
  header.set(nameBytes, 0);
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, mtimeSeconds);
  header.fill(0x20, 148, 156); // checksum field spaces while summing
  header[156] = '0'.charCodeAt(0); // regular file
  header.set(encoder.encode('ustar\0'), 257);
  header.set(encoder.encode('00'), 263);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  const checksumText = checksum.toString(8).padStart(6, '0');
  header.set(encoder.encode(checksumText), 148);
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

/** entries: [{name, bytes:Uint8Array}] -> Uint8Array tar.gz */
export async function buildTarGz(entries, mtimeSeconds = Math.floor(Date.now() / 1000)) {
  const chunks = [];
  for (const entry of entries) {
    chunks.push(tarHeader(entry.name, entry.bytes.length, mtimeSeconds));
    chunks.push(entry.bytes);
    const padding = (512 - (entry.bytes.length % 512)) % 512;
    if (padding) chunks.push(new Uint8Array(padding));
  }
  chunks.push(new Uint8Array(1024)); // end-of-archive blocks
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const tar = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    tar.set(chunk, offset);
    offset += chunk.length;
  }
  return gzipBytes(tar);
}

function readOctal(bytes, offset, length) {
  const text = decoder.decode(bytes.subarray(offset, offset + length))
    .replace(/\0.*$/, '').trim();
  return text ? Number.parseInt(text, 8) : 0;
}
function readString(bytes, offset, length) {
  const slice = bytes.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return decoder.decode(end === -1 ? slice : slice.subarray(0, end));
}

/**
 * Parse a .tar.gz into [{name, bytes}]. Rejects path traversal,
 * links and oversized members; caps are enforced by the caller.
 */
export async function parseTarGz(bytes, { maxMembers = 5000, maxMemberBytes = 200 * 1024 * 1024 } = {}) {
  const tar = await gunzipBytes(bytes);
  const entries = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const size = readOctal(header, 124, 12);
    const typeFlag = String.fromCharCode(header[156] || 48);
    if (!Number.isFinite(size) || size < 0 || size > maxMemberBytes) {
      throw new Error('Backup archive member is too large.');
    }
    if (fullName.includes('..') || fullName.startsWith('/') || fullName.includes('\\')) {
      throw new Error('Backup archive contains an unsafe path.');
    }
    const dataStart = offset + 512;
    if (dataStart + size > tar.length) throw new Error('Backup archive is truncated.');
    if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '') {
      entries.push({ name: fullName, bytes: tar.slice(dataStart, dataStart + size) });
      if (entries.length > maxMembers) throw new Error('Backup archive has too many files.');
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

export async function sha256Hex(bytes) {
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return null;
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
export function textToBytes(text) {
  return encoder.encode(text);
}
export function bytesToText(bytes) {
  return decoder.decode(bytes);
}

/* ------------------------------------------------------------------ */
/* Backup-summary count repair (pure, unit-tested)                     */
/*                                                                     */
/* Live shape that broke: an older backup row whose stored counts     */
/* carry categories/subtypes/etc. > 0 but accounts/transactions/      */
/* trades present as 0. The old check only treated *missing* core     */
/* keys as needing enrichment, and the merge let the stored zeros     */
/* overwrite the manifest's real core counts.                         */
/* ------------------------------------------------------------------ */
export const BACKUP_CORE_COUNT_KEYS = ['accounts', 'transactions', 'trades'];
const positiveCount = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
/** True when stored counts cannot be trusted as-is. */
export function backupCountsNeedEnrichment(counts) {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return true;
  const values = Object.values(counts);
  if (!values.length) return true;
  if (BACKUP_CORE_COUNT_KEYS.some((key) => !(key in counts))) return true;
  const anyPositive = values.some((v) => positiveCount(v) > 0);
  if (!anyPositive) return true;
  // Core present-but-zero while other collections have records:
  // the core zeros are stale placeholders, not real contents.
  return BACKUP_CORE_COUNT_KEYS.some((key) => positiveCount(counts[key]) === 0);
}
/**
 * Merge count sources (stored row, manifest, data.json row counts).
 * A positive count from any source always wins; a zero/missing value
 * never overwrites a positive one. Later sources win ties only when
 * positive, so pass data.json counts last (ground truth).
 */
export function mergeBackupCounts(...sources) {
  const merged = {};
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    for (const [key, value] of Object.entries(source)) {
      const n = positiveCount(value);
      if (n > 0) merged[key] = n;
      else if (!(key in merged)) merged[key] = 0;
    }
  }
  return merged;
}
/** Row counts for every array collection in a parsed data.json. */
export function dataJsonCounts(data) {
  const counts = {};
  if (data && typeof data === 'object') {
    for (const [key, value] of Object.entries(data)) {
      if (Array.isArray(value)) counts[key] = value.length;
    }
  }
  return counts;
}
/** Archive member lookup tolerant of a leading ./ (some tar writers). */
export function findArchiveEntry(entries, name) {
  return (entries || []).find((entry) => entry
    && String(entry.name || '').replace(/^\.\//, '') === name) || null;
}
