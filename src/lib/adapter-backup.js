/* =====================================================================
 * Personal-backup archive helpers: ustar .tar.gz read/write in the
 * browser (gzip via CompressionStream), SHA-256 and base64 helpers.
 *
 * The archive format matches the server edition exactly:
 *   manifest.json / data.json / attachments/<file>
 * so a backup created here can be restored on the server edition and
 * vice versa (data.json uses server collection/column names).
 *
 * v13.3.2 restore robustness. A real iPhone download named
 * "finjournal-my-backup-20261218-165348 2.tar.gz" (the " 2" is the
 * iOS duplicate-file suffix) was rejected with one generic
 * "damaged or not a backup" message. The filename was never the
 * problem -- the upload path does not validate it -- but the parser
 * had several ways to reject a good file, all collapsed into that
 * one message:
 *   - manifest/data were looked up by exact name only, so the
 *     "./manifest.json" paths many tar writers produce (and a
 *     wrapper folder, __MACOSX/AppleDouble extras, backslash
 *     paths) failed, even though a tolerant lookup helper existed
 *     and was used elsewhere;
 *   - a plain (uncompressed) tar -- which is what you get when
 *     iOS/a browser transparently decompresses the .gz on
 *     download, or the user unpacks and re-packs -- failed gunzip;
 *   - double-gzipped, zipped (iOS Files "Compress"), .tgz and
 *     wrapped-JSON variants all failed the same way;
 *   - GNU longname / pax path headers (Python tarfile on the
 *     server edition writes these for long attachment names) were
 *     skipped, so those members got truncated names;
 *   - empty, truncated, corrupt, wrong-format and missing-member
 *     files were indistinguishable to the user.
 * The parser now sniffs the content (filename and MIME type are
 * ignored), normalises member paths, understands those variants,
 * salvages a complete manifest+data pair when only the tail of
 * the archive is damaged (the manifest checksum still gates
 * data.json in the caller), and throws BackupArchiveError with a
 * specific code + message for every distinct failure.
 * ===================================================================== */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Archive failure with a stable machine-readable code. */
export class BackupArchiveError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BackupArchiveError';
    this.code = code;
    this.error_code = code;
  }
}
const archiveError = (code, message) => new BackupArchiveError(code, message);

export function toUint8Array(input) {
  if (!input) return new Uint8Array();
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (Array.isArray(input)) return Uint8Array.from(input);
  return new Uint8Array();
}

function warn(options, message) {
  if (!options) return;
  if (Array.isArray(options.warnings)) options.warnings.push(message);
  if (typeof options.onWarning === 'function') options.onWarning(message);
}

/* ---------------- gzip via (De)CompressionStream ---------------- */
/* Feed the transform manually instead of Blob.stream().pipeThrough:
 * Blob streams are the flaky part on older iOS Safari, and manual
 * feeding lets us keep the partial output of a damaged stream so a
 * complete manifest+data pair can still be salvaged. */

async function transformBytes(bytes, transform, { maxOutputBytes = Infinity } = {}) {
  const writer = transform.writable.getWriter();
  const reader = transform.readable.getReader();
  const chunks = [];
  let total = 0;
  let readError = null;
  let tooLarge = false;
  const reading = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxOutputBytes) {
          tooLarge = true;
          try { await reader.cancel(); } catch { /* already closed */ }
          break;
        }
        chunks.push(value);
      }
    } catch (error) {
      readError = error;
    }
  })();
  let writeError = null;
  try {
    const step = 256 * 1024;
    for (let offset = 0; offset < bytes.length; offset += step) {
      // eslint-disable-next-line no-await-in-loop
      await writer.write(bytes.subarray(offset, Math.min(bytes.length, offset + step)));
    }
    await writer.close();
  } catch (error) {
    writeError = error;
    try { await writer.abort(error); } catch { /* already errored */ }
  }
  await reading;
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  const error = tooLarge
    ? archiveError('backup_too_large',
      'This backup expands to more than the maximum supported size and cannot be restored here.')
    : (readError || writeError || null);
  return { bytes: out, error };
}

export async function gzipBytes(input) {
  const bytes = toUint8Array(input);
  if (typeof CompressionStream === 'undefined') {
    throw archiveError('gzip_unavailable',
      'This browser cannot create gzip archives (CompressionStream is unavailable). '
      + 'Please update the browser, or create the backup on a computer.');
  }
  const { bytes: out, error } = await transformBytes(bytes, new CompressionStream('gzip'));
  if (error) throw error;
  return out;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
export function crc32(bytes) {
  let crc = -1;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}
const readU32LE = (bytes, offset) => (bytes[offset]
  | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)
  | (bytes[offset + 3] << 24)) >>> 0;

export const isGzipBytes = (bytes) => bytes.length >= 2
  && bytes[0] === 0x1f && bytes[1] === 0x8b;
export const isZipBytes = (bytes) => bytes.length >= 4
  && bytes[0] === 0x50 && bytes[1] === 0x4b
  && ((bytes[2] === 0x03 && bytes[3] === 0x04)
    || (bytes[2] === 0x05 && bytes[3] === 0x06)
    || (bytes[2] === 0x07 && bytes[3] === 0x08));

/**
 * Tell a truncated gzip apart from a corrupt one. A backup tar is
 * always a multiple of 512 bytes, so an intact gzip footer records
 * a plausible ISIZE (multiple of 512, at least the partial output);
 * a truncated file's last 8 bytes are deflate data and almost
 * never look like that. A complete output whose CRC disagrees
 * with the footer is corrupt, not truncated.
 */
function classifyGzipError(bytes, partial) {
  if (bytes.length < 18) {
    return archiveError('backup_truncated',
      'This backup file is incomplete (it ends inside the gzip header). '
      + 'The download was probably interrupted — download the backup again '
      + 'and choose the new file. Nothing was restored.');
  }
  if (bytes[2] !== 8 || (bytes[3] & 0xe0) !== 0) {
    return archiveError('backup_corrupt',
      'This file has a damaged gzip header, so it is not a readable '
      + 'FinJournal OS backup archive. Choose the original .tar.gz backup file.');
  }
  const footerCrc = readU32LE(bytes, bytes.length - 8);
  const isize = readU32LE(bytes, bytes.length - 4);
  if (partial.length === isize && partial.length > 0 && crc32(partial) !== footerCrc) {
    return archiveError('backup_corrupt',
      'This backup file is damaged (its gzip checksum does not match). '
      + 'Download or copy it again, or choose another backup file. Nothing was restored.');
  }
  const footerLooksIntact = isize % 512 === 0 && isize >= partial.length
    && isize <= 512 * 1024 * 1024;
  if (footerLooksIntact) {
    return archiveError('backup_corrupt',
      'This backup file is damaged (the compressed data cannot be read). '
      + 'Download or copy it again, or choose another backup file. Nothing was restored.');
  }
  return archiveError('backup_truncated',
    'This backup file is incomplete (it ends before the compressed data '
    + 'is finished). The download was probably interrupted — download the '
    + 'backup again and choose the new file. Nothing was restored.');
}

/** Gunzip keeping partial output: {bytes, error|null}. */
async function gunzipDetailed(input, { maxOutputBytes = Infinity } = {}) {
  const bytes = toUint8Array(input);
  if (typeof DecompressionStream === 'undefined') {
    return {
      bytes: new Uint8Array(),
      error: archiveError('gzip_unavailable',
        'This browser cannot read gzip archives (DecompressionStream is '
        + 'unavailable, as on iOS before 16.4). Please update iOS/the browser, '
        + 'or restore this backup on a computer. Nothing was restored.'),
    };
  }
  if (!isGzipBytes(bytes)) {
    return {
      bytes: new Uint8Array(),
      error: archiveError('backup_unsupported_format',
        'This file is not a gzip archive. Choose the original FinJournal OS '
        + 'personal backup file (.tar.gz).'),
    };
  }
  const { bytes: out, error } = await transformBytes(
    bytes, new DecompressionStream('gzip'), { maxOutputBytes });
  if (!error) return { bytes: out, error: null };
  if (error instanceof BackupArchiveError) return { bytes: out, error };
  return { bytes: out, error: classifyGzipError(bytes, out) };
}

export async function gunzipBytes(input) {
  const { bytes, error } = await gunzipDetailed(input);
  if (error) throw error;
  return bytes;
}

/* ---------------- tar writing ---------------- */

function writeOctal(header, offset, length, value) {
  const text = Math.floor(value).toString(8).padStart(length - 1, '0');
  header.set(encoder.encode(text.slice(-(length - 1))), offset);
  header[offset + length - 1] = 0;
}
function tarHeader(name, size, mtimeSeconds, typeFlag = '0') {
  const header = new Uint8Array(512);
  let nameBytes = encoder.encode(name);
  if (nameBytes.length > 100) {
    // Real name travels in the pax header written before this one;
    // the ustar name field only needs a readable placeholder.
    const base = name.split('/').pop() || 'file';
    nameBytes = encoder.encode(base);
    if (nameBytes.length > 100) nameBytes = encoder.encode('file');
  }
  header.set(nameBytes, 0);
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, mtimeSeconds);
  header.fill(0x20, 148, 156); // checksum field spaces while summing
  header[156] = typeFlag.charCodeAt(0);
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
function paxPathRecord(name) {
  const body = ` path=${name}\n`;
  let length = body.length + String(body.length).length;
  while (String(length).length + body.length !== length) {
    length = String(length).length + body.length;
  }
  return encoder.encode(`${length}${body}`);
}

/** entries: [{name, bytes}] -> Uint8Array tar.gz */
export async function buildTarGz(entries, mtimeSeconds = Math.floor(Date.now() / 1000)) {
  const chunks = [];
  for (const entry of entries) {
    const bytes = toUint8Array(entry.bytes);
    const name = String(entry.name || '').replace(/^\.\//, '');
    if (encoder.encode(name).length > 100) {
      const pax = paxPathRecord(name);
      chunks.push(tarHeader('PaxHeaders/file', pax.length, mtimeSeconds, 'x'));
      chunks.push(pax);
      const paxPadding = (512 - (pax.length % 512)) % 512;
      if (paxPadding) chunks.push(new Uint8Array(paxPadding));
    }
    chunks.push(tarHeader(name, bytes.length, mtimeSeconds));
    chunks.push(bytes);
    const padding = (512 - (bytes.length % 512)) % 512;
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

/* ---------------- member-path normalisation ---------------- */

/**
 * Normalise an archive member path for lookup: backslashes become
 * slashes, leading "./" and "/" and duplicate slashes disappear,
 * the core names are lower-cased. " 2"-style duplicate suffixes
 * live in the outer filename, never in member paths, and are not
 * touched here. Returns '' for a path that escapes the archive
 * (a ".." segment) so the caller can skip that member.
 */
export function normalizeArchiveEntryName(name) {
  let path = String(name || '').replace(/\\/g, '/').trim();
  path = path.replace(/\/{2,}/g, '/');
  while (path.startsWith('./')) path = path.slice(2);
  while (path.startsWith('/')) path = path.slice(1);
  while (path.startsWith('./')) path = path.slice(2);
  if (path.endsWith('/')) path = path.slice(0, -1);
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.some((segment) => segment === '..')) return '';
  path = segments.join('/');
  const lower = path.toLowerCase();
  if (lower === 'manifest.json' || lower.endsWith('/manifest.json')) {
    path = `${path.slice(0, path.length - 'manifest.json'.length)}manifest.json`;
  }
  if (lower === 'data.json' || lower.endsWith('/data.json')) {
    path = `${path.slice(0, path.length - 'data.json'.length)}data.json`;
  }
  if (lower.startsWith('attachments/')) {
    path = `attachments/${path.slice('attachments/'.length)}`;
  }
  return path;
}

const isAppleDouble = (path) => path.split('/').some(
  (segment) => segment === '__MACOSX' || segment.startsWith('._'));

/** True once a manifest+data pair (same folder) is complete. */
function hasCorePair(entries) {
  const names = new Set(entries.map((entry) => entry.name));
  for (const name of names) {
    if (name === 'manifest.json' && names.has('data.json')) return true;
    if (name.endsWith('/manifest.json')) {
      const prefix = name.slice(0, -'manifest.json'.length);
      if (names.has(`${prefix}data.json`)) return true;
    }
  }
  return false;
}

/**
 * Dedupe (last member wins, as in tar), drop AppleDouble extras,
 * and strip a single wrapper folder when manifest+data live
 * inside it (iOS unzip/recompress and "tar -cf backup.tar folder"
 * both produce that shape).
 */
function finalizeEntries(rawEntries, options) {
  const byName = new Map();
  for (const entry of rawEntries) {
    const name = normalizeArchiveEntryName(entry.name);
    if (!name || isAppleDouble(name)) continue;
    if (byName.has(name)) {
      warn(options, `The archive contains "${name}" more than once; the last copy was used.`);
    }
    byName.set(name, { name, bytes: entry.bytes });
  }
  let entries = [...byName.values()];
  const names = new Set(entries.map((entry) => entry.name));
  if (!(names.has('manifest.json') && names.has('data.json'))) {
    const prefixes = entries
      .filter((entry) => entry.name.endsWith('/manifest.json'))
      .map((entry) => entry.name.slice(0, -'manifest.json'.length))
      .filter((prefix) => names.has(`${prefix}data.json`))
      .sort((a, b) => a.length - b.length);
    if (prefixes.length) {
      const prefix = prefixes[0];
      entries = entries.map((entry) => (entry.name.startsWith(prefix)
        ? { name: entry.name.slice(prefix.length), bytes: entry.bytes }
        : entry));
      // Stripping can create duplicates; last copy wins again.
      const deduped = new Map();
      for (const entry of entries) deduped.set(entry.name, entry);
      entries = [...deduped.values()];
    }
  }
  return entries;
}

/** Archive member lookup tolerant of ./, wrapper folders and case. */
export function findArchiveEntry(entries, name) {
  const wanted = normalizeArchiveEntryName(name);
  const list = (entries || []).filter(Boolean);
  const exact = list.find(
    (entry) => normalizeArchiveEntryName(entry.name) === wanted);
  if (exact) return exact;
  // Wrapper-folder shape that finalizeEntries could not strip
  // (e.g. only the manifest was asked for): match the tail.
  return list.find((entry) => {
    const normalized = normalizeArchiveEntryName(entry.name);
    return normalized.endsWith(`/${wanted}`)
      || normalized.split('/').pop() === wanted.split('/').pop()
        && (wanted === 'manifest.json' || wanted === 'data.json');
  }) || null;
}

/* ---------------- tar reading ---------------- */

function readString(bytes, offset, length) {
  const slice = bytes.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return decoder.decode(end === -1 ? slice : slice.subarray(0, end));
}
/** Octal field, or GNU base-256 when the high bit is set. */
function readTarNumber(bytes, offset, length, memberName) {
  if (bytes[offset] & 0x80) {
    let value = BigInt(bytes[offset] & 0x7f);
    for (let i = offset + 1; i < offset + length; i += 1) {
      value = (value << 8n) | BigInt(bytes[i]);
    }
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw archiveError('backup_corrupt',
        `This backup archive is damaged (member "${memberName}" has an impossible size).`);
    }
    return Number(value);
  }
  const text = decoder.decode(bytes.subarray(offset, offset + length))
    .replace(/\0.*$/, '').trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) {
    throw archiveError('backup_corrupt',
      `This backup archive is damaged (member "${memberName}" has an unreadable size).`);
  }
  return Number.parseInt(text, 8);
}
function tarChecksumOk(header) {
  const storedText = decoder.decode(header.subarray(148, 156))
    .replace(/\0.*$/, '').trim();
  if (!/^[0-7]+$/.test(storedText)) return false;
  const stored = Number.parseInt(storedText, 8);
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < 512; i += 1) {
    const byte = i >= 148 && i < 156 ? 0x20 : header[i];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  return stored === unsigned || stored === signed;
}
export function looksLikeTar(bytes) {
  if (!bytes || bytes.length < 512) return false;
  const header = bytes.subarray(0, 512);
  if (header.every((byte) => byte === 0)) return false;
  const magic = readString(header, 257, 6);
  return magic.startsWith('ustar') || tarChecksumOk(header);
}

function parsePaxRecords(bytes) {
  const records = {};
  let offset = 0;
  const text = decoder.decode(bytes);
  while (offset < text.length) {
    const space = text.indexOf(' ', offset);
    if (space === -1) break;
    const length = Number.parseInt(text.slice(offset, space), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = text.slice(space + 1, offset + length).replace(/\n$/, '');
    const eq = record.indexOf('=');
    if (eq > 0) records[record.slice(0, eq)] = record.slice(eq + 1);
    offset += length;
  }
  return records;
}

/**
 * Parse plain tar bytes into [{name, bytes}] with normalised
 * names. Handles ustar prefixes, GNU longname ('L') and pax
 * ('x' path/size) headers, directory/link/other member types
 * (skipped), base-256 sizes and duplicate members. When the
 * manifest+data pair is already complete, damage after it (a
 * truncated attachment tail, missing padding/end blocks) is a
 * warning, not a rejection -- the caller still verifies the
 * data.json checksum from the manifest.
 */
export function parseTarBytes(input, options = {}) {
  const tar = toUint8Array(input);
  const maxMembers = options.maxMembers ?? 5000;
  const maxMemberBytes = options.maxMemberBytes ?? 200 * 1024 * 1024;
  const maxTotalBytes = options.maxTotalBytes ?? 512 * 1024 * 1024;
  const entries = [];
  let totalBytes = 0;
  let offset = 0;
  let pendingLongName = null;
  let pendingPax = null;
  const salvageOrThrow = (error) => {
    if (hasCorePair(entries)) {
      warn(options,
        'The end of this backup archive is damaged or incomplete, so some '
        + 'attachment files may be missing. The backup records themselves '
        + 'were read completely and their checksum is checked below.');
      return finalizeEntries(entries, options);
    }
    throw error;
  };
  while (offset < tar.length) {
    if (offset + 512 > tar.length) {
      if (tar.subarray(offset).every((byte) => byte === 0)) break;
      return salvageOrThrow(archiveError('backup_truncated',
        'This backup file is incomplete (it ends inside an archive header). '
        + 'The download was probably interrupted — download the backup again '
        + 'and choose the new file. Nothing was restored.'));
    }
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const rawName = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    let name = pendingPax?.path || pendingLongName
      || (prefix ? `${prefix}/${rawName}` : rawName);
    if (!tarChecksumOk(header)) {
      return salvageOrThrow(archiveError('backup_corrupt',
        'This backup archive is damaged (an archive header checksum does '
        + 'not match). Download or copy it again, or choose another backup '
        + 'file. Nothing was restored.'));
    }
    let size;
    try {
      size = pendingPax?.size !== undefined && pendingPax.size !== ''
        ? Number(pendingPax.size)
        : readTarNumber(header, 124, 12, name || rawName);
    } catch (error) {
      return salvageOrThrow(error);
    }
    const typeFlag = String.fromCharCode(header[156] || 48);
    pendingLongName = null;
    pendingPax = null;
    if (!Number.isFinite(size) || size < 0) {
      return salvageOrThrow(archiveError('backup_corrupt',
        `This backup archive is damaged (member "${name}" has an invalid size).`));
    }
    if (size > maxMemberBytes) {
      throw archiveError('backup_too_large',
        `This backup contains a file larger than ${Math.round(maxMemberBytes / 1024 / 1024)} MB `
        + `("${name}") and cannot be restored through the upload option.`);
    }
    const dataStart = offset + 512;
    if (dataStart + size > tar.length) {
      return salvageOrThrow(archiveError('backup_truncated',
        `This backup file is incomplete (member "${name}" is cut off: `
        + `${Math.max(0, tar.length - dataStart)} of ${size} bytes are present). `
        + 'The download was probably interrupted — download the backup again '
        + 'and choose the new file. Nothing was restored.'));
    }
    const data = tar.slice(dataStart, dataStart + size);
    if (typeFlag === 'L') {
      pendingLongName = decoder.decode(data).replace(/\0.*$/, '');
    } else if (typeFlag === 'x') {
      pendingPax = parsePaxRecords(data);
    } else if (typeFlag === 'g' || typeFlag === 'K' || typeFlag === '5') {
      // Global pax header, long link target, directory: no content.
    } else if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '7') {
      const normalized = normalizeArchiveEntryName(name);
      if (!normalized) {
        warn(options, `Skipped an archive member with an unsafe path ("${name}").`);
      } else if (!isAppleDouble(normalized)) {
        entries.push({ name: normalized, bytes: data });
        totalBytes += size;
        if (entries.length > maxMembers) {
          throw archiveError('backup_too_large',
            'This backup archive contains too many files and cannot be restored here.');
        }
        if (totalBytes > maxTotalBytes) {
          throw archiveError('backup_too_large',
            'This backup expands to more than the maximum supported size '
            + 'and cannot be restored here.');
        }
      }
    }
    // Links, devices, fifos, sparse members etc. are skipped; the
    // offset still advances past their data blocks.
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (offset > tar.length) {
      // Member data was complete; only its padding is missing.
      if (hasCorePair(entries)) {
        warn(options,
          'The end of this backup archive is incomplete (missing padding), '
          + 'but the backup records were read completely.');
      }
      break;
    }
    name = null;
  }
  return finalizeEntries(entries, options);
}

/* ---------------- zip reading (iOS Files "Compress") ---------------- */

async function inflateRaw(bytes, maxOutputBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw archiveError('gzip_unavailable',
      'This browser cannot read compressed archives (DecompressionStream is '
      + 'unavailable, as on iOS before 16.4). Please update iOS/the browser, '
      + 'or restore the original .tar.gz backup on a computer.');
  }
  let transform;
  try {
    transform = new DecompressionStream('deflate-raw');
  } catch {
    throw archiveError('backup_unsupported_format',
      'This browser cannot read zip-compressed backups. Choose the original '
      + 'FinJournal OS personal backup file (.tar.gz) instead.');
  }
  const { bytes: out, error } = await transformBytes(bytes, transform, { maxOutputBytes });
  if (error) {
    if (error instanceof BackupArchiveError) throw error;
    throw archiveError('backup_corrupt',
      'This zip file is damaged (a compressed member cannot be read). '
      + 'Choose the original .tar.gz backup file. Nothing was restored.');
  }
  return out;
}

async function parseZipBytes(input, options = {}) {
  const bytes = toUint8Array(input);
  const maxMembers = options.maxMembers ?? 5000;
  const maxMemberBytes = options.maxMemberBytes ?? 200 * 1024 * 1024;
  const maxTotalBytes = options.maxTotalBytes ?? 512 * 1024 * 1024;
  // End of central directory: search the last 64 KiB + comment.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65536); i -= 1) {
    if (readU32LE(bytes, i) === 0x06054b50
      && i + 22 + (bytes[i + 20] | (bytes[i + 21] << 8)) === bytes.length) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) {
    throw archiveError('backup_truncated',
      'This zip file is incomplete (its directory is missing). The download '
      + 'was probably interrupted — choose the original .tar.gz backup file.');
  }
  const count = bytes[eocd + 10] | (bytes[eocd + 11] << 8);
  let cursor = readU32LE(bytes, eocd + 16);
  if (count > maxMembers) {
    throw archiveError('backup_too_large',
      'This archive contains too many files and cannot be restored here.');
  }
  const entries = [];
  let totalBytes = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length || readU32LE(bytes, cursor) !== 0x02014b50) {
      throw archiveError('backup_corrupt',
        'This zip file is damaged (its directory cannot be read). '
        + 'Choose the original .tar.gz backup file. Nothing was restored.');
    }
    const flags = bytes[cursor + 8] | (bytes[cursor + 9] << 8);
    const method = bytes[cursor + 10] | (bytes[cursor + 11] << 8);
    const expectedCrc = readU32LE(bytes, cursor + 16);
    let compressedSize = readU32LE(bytes, cursor + 20);
    let size = readU32LE(bytes, cursor + 24);
    const nameLength = bytes[cursor + 28] | (bytes[cursor + 29] << 8);
    const extraLength = bytes[cursor + 30] | (bytes[cursor + 31] << 8);
    const commentLength = bytes[cursor + 32] | (bytes[cursor + 33] << 8);
    let localOffset = readU32LE(bytes, cursor + 42);
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    let name;
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    } catch {
      name = new TextDecoder('windows-1252').decode(nameBytes);
    }
    const extra = bytes.subarray(
      cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength);
    // Zip64 extra field carries the real values that overflowed 32 bits.
    for (let p = 0; p + 4 <= extra.length;) {
      const id = extra[p] | (extra[p + 1] << 8);
      const length = extra[p + 2] | (extra[p + 3] << 8);
      if (id === 0x0001) {
        let q = p + 4;
        const read64 = () => {
          const value = Number(BigInt(readU32LE(extra, q))
            | (BigInt(readU32LE(extra, q + 4)) << 32n));
          q += 8;
          return value;
        };
        if (size === 0xffffffff) size = read64();
        if (compressedSize === 0xffffffff) compressedSize = read64();
        if (localOffset === 0xffffffff) localOffset = read64();
      }
      p += 4 + length;
    }
    cursor += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue; // directory
    if (flags & 0x1) {
      throw archiveError('backup_unsupported_format',
        'This zip file is password-protected and cannot be restored. '
        + 'Choose the original .tar.gz backup file.');
    }
    if (size > maxMemberBytes) {
      throw archiveError('backup_too_large',
        `This backup contains a file larger than ${Math.round(maxMemberBytes / 1024 / 1024)} MB `
        + `("${name}") and cannot be restored through the upload option.`);
    }
    if (localOffset + 30 > bytes.length
      || readU32LE(bytes, localOffset) !== 0x04034b50) {
      throw archiveError('backup_corrupt',
        'This zip file is damaged (a member header cannot be read). '
        + 'Choose the original .tar.gz backup file. Nothing was restored.');
    }
    const localNameLength = bytes[localOffset + 26] | (bytes[localOffset + 27] << 8);
    const localExtraLength = bytes[localOffset + 28] | (bytes[localOffset + 29] << 8);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > bytes.length) {
      throw archiveError('backup_truncated',
        `This zip file is incomplete (member "${name}" is cut off). `
        + 'Choose the original .tar.gz backup file. Nothing was restored.');
    }
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = compressed.slice();
    else if (method === 8) data = await inflateRaw(compressed, maxMemberBytes);
    else {
      throw archiveError('backup_unsupported_format',
        'This zip file uses a compression method that cannot be read here. '
        + 'Choose the original .tar.gz backup file.');
    }
    if (data.length !== size || crc32(data) !== expectedCrc) {
      throw archiveError('backup_corrupt',
        `This zip file is damaged (member "${name}" fails its checksum). `
        + 'Choose the original .tar.gz backup file. Nothing was restored.');
    }
    const normalized = normalizeArchiveEntryName(name);
    if (!normalized) {
      warn(options, `Skipped an archive member with an unsafe path ("${name}").`);
      continue;
    }
    if (isAppleDouble(normalized)) continue;
    entries.push({ name: normalized, bytes: data });
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw archiveError('backup_too_large',
        'This backup expands to more than the maximum supported size '
        + 'and cannot be restored here.');
    }
  }
  return finalizeEntries(entries, options);
}

/* ---------------- wrapped JSON ---------------- */

function entriesFromJsonText(text, options) {
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw archiveError('backup_corrupt',
      'This file looks like JSON but cannot be parsed, so it is not a '
      + 'readable FinJournal OS backup. Choose the original .tar.gz backup file.');
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const manifest = parsed.manifest && typeof parsed.manifest === 'object'
      ? parsed.manifest
      : (parsed.format && parsed.data && typeof parsed.data === 'object'
        ? { ...parsed, data: undefined }
        : null);
    const data = parsed.data && typeof parsed.data === 'object' ? parsed.data : null;
    if (manifest && data) {
      warn(options,
        'This backup was read from a JSON file, so attachment files '
        + '(trade photos) are not included in it.');
      return [
        { name: 'manifest.json', bytes: encoder.encode(JSON.stringify(manifest)) },
        { name: 'data.json', bytes: encoder.encode(JSON.stringify(data)) },
      ];
    }
    if (parsed.format || parsed.owner) {
      throw archiveError('backup_missing_data',
        'This JSON file is only a backup manifest — it does not contain the '
        + 'backup data itself. Choose the full .tar.gz personal backup file.');
    }
    if (parsed.profile || parsed.accounts || parsed.transactions) {
      throw archiveError('backup_missing_manifest',
        'This JSON file contains backup data without its manifest, so its '
        + 'owner cannot be verified. Choose the full .tar.gz personal backup file.');
    }
  }
  throw archiveError('backup_unsupported_format',
    'This JSON file is not a FinJournal OS personal backup. Choose the '
    + 'downloaded .tar.gz personal backup file.');
}

/* ---------------- top-level content sniffing ---------------- */

/**
 * Parse any personal-backup file content into [{name, bytes}].
 * The filename and MIME type are deliberately ignored: iOS
 * duplicate names ("... 2.tar.gz"), renamed files and wrong MIME
 * types restore exactly like the original, while the content
 * decides between gzip tar, plain tar, zip and wrapped JSON.
 */
export async function parseBackupArchiveBytes(input, options = {}, depth = 0) {
  const bytes = toUint8Array(input);
  const maxTotalBytes = options.maxTotalBytes ?? 512 * 1024 * 1024;
  if (!bytes.length) {
    throw archiveError('backup_empty',
      'That file is empty (0 bytes), so there is nothing to restore. '
      + 'Download the backup again and choose the new file.');
  }
  const headText = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 512)))
    .replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (headText.startsWith('<!doctype html') || headText.startsWith('<html')) {
    throw archiveError('backup_unsupported_format',
      'That file is a web page, not a backup archive — the download '
      + 'probably saved an error or sign-in page. Download the backup '
      + 'again from My backup and choose the new file.');
  }
  if (isGzipBytes(bytes)) {
    const { bytes: tar, error } = await gunzipDetailed(bytes, { maxOutputBytes: maxTotalBytes });
    if (error) {
      // Salvage: a complete manifest+data pair in the readable
      // prefix is enough (checksum-gated by the caller); only the
      // tail (usually attachments) is lost.
      if (tar.length && looksLikeTar(tar)) {
        try {
          const entries = parseTarBytes(tar, options);
          if (hasCorePair(entries)) {
            warn(options,
              'The end of this backup file is damaged or incomplete, so some '
              + 'attachment files may be missing. The backup records '
              + 'themselves were read completely and their checksum is '
              + 'checked below.');
            return entries;
          }
        } catch { /* fall through to the specific gzip error */ }
      }
      throw error;
    }
    if (isGzipBytes(tar)) {
      if (depth >= 3) {
        throw archiveError('backup_unsupported_format',
          'This file is compressed too many times to be a FinJournal OS backup.');
      }
      warn(options, 'This backup was compressed twice; both layers were read.');
      return parseBackupArchiveBytes(tar, options, depth + 1);
    }
    if (isZipBytes(tar)) return parseZipBytes(tar, options);
    if (looksLikeTar(tar)) return parseTarBytes(tar, options);
    const innerText = decoder.decode(tar.subarray(0, Math.min(tar.length, 512)))
      .replace(/^\uFEFF/, '').trimStart();
    if (innerText.startsWith('{')) return entriesFromJsonText(decoder.decode(tar), options);
    throw archiveError('backup_unsupported_format',
      'This gzip file does not contain a FinJournal OS backup archive. '
      + 'Choose the personal backup file created from My backup (.tar.gz).');
  }
  if (isZipBytes(bytes)) {
    const entries = await parseZipBytes(bytes, options);
    if (!hasCorePair(entries)) {
      // iOS "Compress" on the backup file itself: a zip holding
      // the single .tar.gz (or .tar) inside.
      const nested = entries.filter((entry) => /\.(tar\.gz|tgz|tar|gz)$/i.test(entry.name));
      if (nested.length === 1 && depth < 3) {
        warn(options, 'This backup was inside a zip file; the backup inside it was read.');
        return parseBackupArchiveBytes(nested[0].bytes, options, depth + 1);
      }
    }
    return entries;
  }
  if (looksLikeTar(bytes)) {
    warn(options,
      'This backup file was not gzip-compressed (the phone or browser may '
      + 'have decompressed it while downloading); it was read as a plain '
      + 'tar archive.');
    return parseTarBytes(bytes, options);
  }
  if (headText.startsWith('{')) {
    return entriesFromJsonText(decoder.decode(bytes), options);
  }
  throw archiveError('backup_unsupported_format',
    'This file is not a FinJournal OS personal backup archive (it is not '
    + 'gzip, tar, zip or backup JSON). Choose the personal backup file '
    + 'created from My backup (.tar.gz) — do not rename another file to .tar.gz.');
}

/**
 * Legacy name kept for existing callers. Despite the name this
 * now sniffs the content (gzip tar, plain tar, zip, wrapped
 * JSON), so every caller gets the robust behaviour.
 */
export async function parseTarGz(bytes, options = {}) {
  return parseBackupArchiveBytes(bytes, options);
}

/**
 * Friendly client-side filename/size check before a backup file
 * is even read. Content is sniffed later, so this only rejects
 * obviously wrong choices; iOS duplicate names ("... 2.tar.gz",
 * "... (1).tar.gz"), spaces, upper-case extensions, .tgz/.tar/
 * .zip and extension-less names are all accepted.
 */
export function validateBackupFilename(name, size) {
  if (size === 0) {
    return 'That file is empty (0 bytes). Download the backup again and choose the new file.';
  }
  if (typeof size === 'number' && size > 50 * 1024 * 1024) {
    return 'That backup file is larger than 50 MB and cannot be restored '
      + 'through the upload option.';
  }
  const filename = String(name || '').trim();
  if (!filename) return null; // content sniffing decides
  if (/\.(tar\.gz|tgz|tar|gz|zip|json)$/i.test(filename)) return null;
  if (!/\.[a-z0-9]{1,8}$/i.test(filename)) return null; // no extension: sniff it
  return 'That does not look like a FinJournal OS backup file. Choose the '
    + 'downloaded personal backup file (.tar.gz).';
}

export async function sha256Hex(bytes) {
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', toUint8Array(bytes));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return null;
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  const view = toUint8Array(bytes);
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode(...view.subarray(i, i + chunk));
  }
  return btoa(binary);
}
export function textToBytes(text) {
  return encoder.encode(text);
}
export function bytesToText(bytes) {
  return decoder.decode(toUint8Array(bytes)).replace(/^\uFEFF/, '');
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
