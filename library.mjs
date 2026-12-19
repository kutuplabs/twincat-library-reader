// Reads the namespace and function block types of a compiled TwinCAT/CODESYS library (.library = zip)
// whose source you do not have, and builds a grep pattern that finds where PLC code uses it.
import { inflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// name -> content from the zip central directory (stored/deflate only).
export const readZip = (buf) => {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) return new Map();
  const count = buf.readUInt16LE(eocd + 10), files = new Map();
  for (let i = 0, p = buf.readUInt32LE(eocd + 16); i < count; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), name = buf.toString('utf8', p + 46, p + 46 + buf.readUInt16LE(p + 28));
    const local = buf.readUInt32LE(p + 42), data = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(data, data + size);
    files.set(name, method === 8 ? inflateRawSync(raw) : raw);
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
};

// __shared_data_storage_string_table__: varint count, then per record (varint index, varint length, bytes).
const stringTable = (b) => {
  let p = 0;
  const vi = () => { let r = 0, s = 0, x; do { x = b[p++]; r |= (x & 127) << s; s += 7; } while (x >= 128); return r; };
  const count = vi(), out = [];
  while (p < b.length && out.length < count) { vi(); const l = vi(); out.push(b.toString('utf8', p, p + l)); p += l; }
  return out;
};

export const readLibrary = (buf) => {
  const z = readZip(buf);
  const info = z.get('projectinformations.auxiliary')?.toString('utf8') ?? '';
  const table = z.get('__shared_data_storage_string_table__.auxiliary');
  const types = table ? [...new Set(stringTable(table).map((s) => s.match(/^FUNCTION_BLOCK\s+([A-Za-z_]\w*)/)?.[1]).filter(Boolean))] : [];
  return { namespace: info.match(/<Placeholder>([^<]+)<\/Placeholder>/)?.[1] ?? info.match(/<DefaultNamespace>([^<]+)</)?.[1] ?? null, types };
};

// Usage site = namespace qualification, or an instance declaration with an FB type (`name : [Namespace.]Type`).
// An instance name alone does not count. POSIX ERE, for `grep -E` / `git grep -E`.
export const usagePattern = ({ namespace, types }) => {
  const p = [];
  if (namespace) p.push(`\\b${namespace}\\b`);
  if (types.length) p.push(`:[[:space:]]*(${namespace ? `${namespace}\\.` : ''})?(${types.join('|')})\\b`);
  return p.length ? p.join('|') : null;
};
// Does a line mention the library's namespace or one of its FB types (independent check, case-insensitive)?
// An instance may be named like an FB type (`FB_Example : Other_Type`); a type counts only after ':'.
export const isLibraryLine = ({ namespace, types }, line) => (namespace && new RegExp(`\\b${namespace}\\b`, 'i').test(line))
  || (types.length > 0 && new RegExp(`:\\s*(${namespace ? `${namespace}\\.` : ''})?(${types.join('|')})\\b`, 'i').test(line));

// CLI: node library.mjs <file.library>
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { console.error('usage: node library.mjs <file.library>'); process.exit(2); }
  const lib = readLibrary(readFileSync(process.argv[2]));
  console.log(JSON.stringify({ ...lib, pattern: usagePattern(lib) }, null, 2));
}
