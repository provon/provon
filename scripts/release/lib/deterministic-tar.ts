/**
 * Deterministic release .tar.gz writer implemented on Node built-ins only.
 *
 * No third-party archive dependency and no system tar CLI: the module writes a
 * PAX-format tar stream (long UTF-8 names survive, symlinks are emitted as
 * links rather than dropped) and compresses it with node:zlib. Every archive
 * record pins mtime to epoch and uid/gid/uname/gname to zero, entries sort by
 * UTF-8 bytes, and the gzip header normalizes to a fixed mtime/OS so repeated
 * runs emit byte-identical archives regardless of host clock or GNU/BSD tar
 * differences. The Windows release path uses zip instead and never invokes
 * this writer.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Buffer } from 'node:buffer';

const TAR_BLOCK = 512;
const GZIP_OS_UNIX = 0x03;

type EntryKind = 'dir' | 'file' | 'link';

interface Entry {
  arcname: string;
  abs: string;
  kind: EntryKind;
}

function octal(value: number, width: number): string {
  return Math.max(0, value).toString(8).padStart(width, '0');
}

/** Collect staged entries and order them by UTF-8 byte value of the archive path. */
function collectEntries(sourceDir: string, rootName: string): Entry[] {
  const entries: Entry[] = [{ arcname: `${rootName}/`, abs: sourceDir, kind: 'dir' }];

  const walk = (abs: string, rel: string): void => {
    const dirs: fs.Dirent[] = [];
    const files: fs.Dirent[] = [];
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(entry);
      else files.push(entry);
    }
    for (const dir of dirs) {
      const childAbs = path.join(abs, dir.name);
      const childRel = rel ? `${rel}/${dir.name}` : dir.name;
      entries.push({ arcname: `${rootName}/${childRel}/`, abs: childAbs, kind: 'dir' });
      walk(childAbs, childRel);
    }
    for (const file of files) {
      const childAbs = path.join(abs, file.name);
      const childRel = rel ? `${rel}/${file.name}` : file.name;
      const kind: EntryKind = file.isSymbolicLink() ? 'link' : 'file';
      entries.push({ arcname: `${rootName}/${childRel}`, abs: childAbs, kind });
    }
  };

  walk(sourceDir, '');
  entries.sort((a, b) =>
    Buffer.compare(Buffer.from(a.arcname, 'utf8'), Buffer.from(b.arcname, 'utf8')),
  );
  return entries;
}

interface HeaderFields {
  name: string;
  mode: number;
  size: number;
  typeflag: string;
  linkname?: string;
}

/** Build a 512-byte USTAR header block with a running checksum. */
function makeHeader(fields: HeaderFields): Buffer {
  const block = Buffer.alloc(TAR_BLOCK, 0);
  const put = (offset: number, data: string, max: number): void => {
    Buffer.from(data, 'utf8').copy(block, offset, 0, max);
  };
  put(0, fields.name, 100);
  put(100, octal(fields.mode & 0o7777, 7), 8);
  put(108, octal(0, 7), 8);
  put(116, octal(0, 7), 8);
  put(124, octal(fields.size, 11), 12);
  put(136, octal(0, 11), 12);
  block[156] = fields.typeflag.charCodeAt(0);
  put(157, fields.linkname ?? '', 100);
  block[257] = 0x75; // 'u'
  block[258] = 0x73; // 's'
  block[259] = 0x74; // 't'
  block[260] = 0x61; // 'a'
  block[261] = 0x72; // 'r'
  block[262] = 0;
  block[263] = 0x30; // '0'
  block[264] = 0x30; // '0'
  put(329, octal(0, 7), 8);
  put(337, octal(0, 7), 8);
  block.fill(0x20, 148, 156); // checksum field temporarily holds spaces
  let sum = 0;
  for (const byte of block) sum += byte;
  const checksum = Buffer.from(`${octal(sum, 6)}\0 `, 'ascii');
  checksum.copy(block, 148, 0, Math.min(checksum.length, 8));
  return block;
}

/**
 * PAX extended record block used whenever a name or symlink target exceeds
 * the 100-byte USTAR limit or contains non-ASCII bytes.
 */
function paxBlock(records: Record<string, string>): Buffer {
  let body = '';
  for (const [key, value] of Object.entries(records)) {
    const line = `${key}=${value}\n`;
    // PAX record sizes are measured in UTF-8 bytes, not UTF-16 code units:
    // non-ASCII names would otherwise produce a malformed length field.
    const lineBytes = Buffer.byteLength(line, 'utf8');
    let recordBytes = lineBytes + String(lineBytes).length + 1; // digits + space
    for (;;) {
      const candidate = `${recordBytes} ${line}`;
      const candidateBytes = Buffer.byteLength(candidate, 'utf8');
      if (candidateBytes === recordBytes) {
        body += candidate;
        break;
      }
      recordBytes = candidateBytes;
    }
  }
  const payload = Buffer.from(body, 'utf8');
  const chunks: Buffer[] = [
    makeHeader({ name: 'PaxHeader', mode: 0o644, size: payload.length, typeflag: 'x' }),
    payload,
  ];
  const remainder = payload.length % TAR_BLOCK;
  if (remainder > 0) chunks.push(Buffer.alloc(TAR_BLOCK - remainder, 0));
  return Buffer.concat(chunks);
}

function paddedPayload(data: Buffer): Buffer[] {
  const chunks = [data];
  const remainder = data.length % TAR_BLOCK;
  if (remainder > 0) chunks.push(Buffer.alloc(TAR_BLOCK - remainder, 0));
  return chunks;
}

/**
 * Archive a prepared directory into a deterministic .tar.gz file.
 * @param sourceDir absolute directory already staged for the release
 * @param archivePath output .tar.gz path
 * @param archiveRootName top-level directory name inside the archive
 * @returns compressed archive byte size
 */
export function archiveDirectory(
  sourceDir: string,
  archivePath: string,
  archiveRootName: string,
): number {
  if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
    throw new Error(`deterministic archive source missing: ${sourceDir}`);
  }
  fs.mkdirSync(path.dirname(path.resolve(archivePath)), { recursive: true });

  const chunks: Buffer[] = [];
  for (const entry of collectEntries(sourceDir, archiveRootName)) {
    const stat = fs.lstatSync(entry.abs);
    const mode = stat.mode & 0o7777;
    const nameBytes = Buffer.from(entry.arcname, 'utf8');
    const linkTarget = entry.kind === 'link' ? fs.readlinkSync(entry.abs) : '';
    const linkBytes = Buffer.from(linkTarget, 'utf8');
    const needsPax =
      nameBytes.length > 100 ||
      linkBytes.length > 100 ||
      nameBytes.some((byte) => byte >= 0x80) ||
      linkBytes.some((byte) => byte >= 0x80);

    if (entry.kind === 'dir') {
      chunks.push(makeHeader({ name: entry.arcname, mode: 0o755, size: 0, typeflag: '5' }));
      continue;
    }

    if (needsPax) {
      const records: Record<string, string> = {};
      if (nameBytes.length > 100 || nameBytes.some((byte) => byte >= 0x80)) {
        records.path = entry.arcname;
      }
      if (
        entry.kind === 'link' &&
        (linkBytes.length > 100 || linkBytes.some((byte) => byte >= 0x80))
      ) {
        records.linkpath = linkTarget;
      }
      chunks.push(paxBlock(records));
    }

    if (entry.kind === 'link') {
      chunks.push(
        makeHeader({
          name: entry.arcname,
          mode,
          size: 0,
          typeflag: '2',
          linkname: linkTarget,
        }),
      );
    } else {
      const body = fs.readFileSync(entry.abs);
      chunks.push(makeHeader({ name: entry.arcname, mode, size: body.length, typeflag: '0' }));
      chunks.push(...paddedPayload(body));
    }
  }

  chunks.push(Buffer.alloc(TAR_BLOCK, 0), Buffer.alloc(TAR_BLOCK, 0));
  const tar = Buffer.concat(chunks);
  const gz = zlib.gzipSync(tar, { level: 9 });
  // Normalize the gzip header: clear any FNAME flag, zero the host mtime and
  // pin the OS byte so compression output does not depend on the runner host.
  gz[3] = (gz[3] ?? 0) & ~0x08;
  gz[4] = 0;
  gz[5] = 0;
  gz[6] = 0;
  gz[7] = 0;
  gz[9] = GZIP_OS_UNIX;

  fs.writeFileSync(archivePath, gz);
  return gz.length;
}
