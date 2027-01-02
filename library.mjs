// Reads the namespace and type names of a TwinCAT/CODESYS library (.library, .compiled-library = zip)
// whose source you do not have, and builds a grep pattern that finds where PLC code uses it.
import { inflateRawSync } from 'node:zlib';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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

// LEB128 unsigned integers, read one after another from `p`.
const varints = (b, p = 0) => {
  const next = () => { let r = 0, s = 0, x; do { x = b[p++] ?? 0; r |= (x & 127) << s; s += 7; } while (x >= 128); return r; };
  next.text = () => { const l = next(), t = b.toString('utf8', p, p + l); p += l; return t; };
  next.more = () => p < b.length;
  return next;
};
const varint = (n) => { const o = []; do { o.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n); return o; };

const STRINGS = '__shared_data_storage_string_table__.auxiliary';
const PROJECT_INFO = '11c0fc3a-9bcf-4dd8-ac38-efb93363e521.object';
const TOP_LEVEL = '829a18f2-c514-4f6e-9634-1df173429203'; // marks blocks, functions, data types and variable lists; not folders or methods
const PROTECTED = Buffer.from('2389ed3314bd934b8da95d9108c53235', 'hex');
const IDENT = /^[A-Za-z_]\w*$/;
// A declaration may start with pragmas and comments: `{attribute '...'}`, `(* ... *)`, `// ...`.
const LEAD = String.raw`^(?:\s|\{[^}]*\}|\(\*[\s\S]*?\*\)|\/\/[^\n]*\n)*`, MOD = String.raw`\s+(?:(?:PUBLIC|INTERNAL|ABSTRACT|FINAL)\s+)*([A-Za-z_]\w*)`;
const BLOCK = new RegExp(`${LEAD}FUNCTION_BLOCK${MOD}`, 'i');
// Functions, programs, interfaces and data types. What follows the name keeps prose such as "Function for ..." out.
const OTHER = new RegExp(`${LEAD}(?:(?:FUNCTION|PROGRAM|INTERFACE)${MOD}(?=[ \\t]*(?:[:\\r\\n({/]|EXTENDS\\b|$))|TYPE${MOD}(?=\\s*(?::|EXTENDS\\b)))`, 'i');

// varint count, then per record (varint index, varint length, bytes). index -> string.
const stringTable = (b) => {
  const next = varints(b), count = next(), out = new Map();
  while (next.more() && out.size < count) { const i = next(); out.set(i, next.text()); }
  return out;
};

// Project properties are XML in newer TwinCAT files and a binary record (name index, 0x0e, value index) elsewhere.
const property = (z, strings, name) => {
  const xml = z.get('projectinformations.auxiliary')?.toString('utf8');
  if (xml) return xml.match(new RegExp(`<${name}>([^<]+)<`))?.[1];
  const rec = z.get(PROJECT_INFO), index = [...strings].find(([, s]) => s === name)?.[0];
  if (!rec || index === undefined) return undefined;
  // The record opens with its type and the number of properties; those bytes can look like a name index, so skip them.
  let start = 20;
  for (let i = 0; i < 3; i++) { while (rec[start] > 127) start++; start++; }
  const key = Buffer.from([...varint(index), 0x0e]), at = rec.indexOf(key, start);
  return at < 0 ? undefined : strings.get(varints(rec, at + key.length)());
};

// Compiled files hold no declaration text. Each object has a .meta record: 20 byte header, then string
// indices; the fifth is the name, and one of the next four tells a top-level object from a folder or method.
const objectNames = (z, strings) => {
  const out = [];
  for (const [file, b] of z) {
    if (!file.endsWith('.meta')) continue;
    const next = varints(b, 20), v = Array.from({ length: 9 }, next);
    if (v[5] && v.slice(5).some((i) => strings.get(i) === TOP_LEVEL)) out.push(strings.get(v[4]) ?? '');
  }
  return out;
};

// TwinCAT writes a library called "SPT Motion Control", "tc-tools" or "[My Lib]" as SPT_Motion_Control, tc_tools and My_Lib in code.
const asNamespace = (s) => (s ?? '').replace(/^\W+|\W+$/g, '').replace(/\W/g, '_');

// -> { namespace, types, other, compiled }. `types` are the function blocks and `other` the functions, programs,
// interfaces and data types. In a compiled file `types` are all top-level names and `other` is empty, because
// which of them are function blocks is not stored in readable form.
export const readLibrary = (buf) => {
  if (buf.subarray(0, 16).equals(PROTECTED)) throw new Error('this library is saved in the protected (encrypted) format and cannot be read');
  const z = readZip(buf);
  if (!z.size) throw new Error('not a .library file (no zip archive inside)');
  if (!z.has(STRINGS)) throw new Error('unsupported library format (no shared string table; written by an old CODESYS version?)');
  const strings = stringTable(z.get(STRINGS)), compiled = z.has('__languagemodel.auxiliary');
  const names = compiled ? objectNames(z, strings) : [...strings.values()].map((s) => s.match(BLOCK)?.[1]);
  const unique = (a) => [...new Set(a.filter((n) => IDENT.test(n ?? '')))], types = unique(names);
  const other = compiled ? [] : unique([...strings.values()].map((s) => { const m = s.match(OTHER); return m?.[1] ?? m?.[2]; })).filter((n) => !types.includes(n) && !/^block$/i.test(n));
  return {
    namespace: ['DefaultNamespace', 'Title', 'Placeholder'].map((n) => asNamespace(property(z, strings, n))).find((n) => IDENT.test(n)) ?? null,
    types,
    other,
    compiled,
  };
};

// Usage site = one of
//   MyLib.Anything                        namespace qualification
//   x : Type, OF Type, POINTER TO Type, REFERENCE TO Type, EXTENDS Type, IMPLEMENTS I_A, Type, SIZEOF(Type)
//   Function(...), Enum.Value, TYPE#...   a name used directly; not for names known to be function blocks,
//                                         because there it is an instance that shares the name
// POSIX ERE, for `grep -iE` / `git grep -iE`. No `\b`: git on macOS does not know it.
const BEFORE = '(^|[^[:alnum:]_])', AFTER = '([^[:alnum:]_]|$)', SPACE = '[[:space:]]';
const TYPE_POSITION = `(:|${BEFORE}(OF|(POINTER|REFERENCE)${SPACE}+TO|EXTENDS|IMPLEMENTS)${SPACE}|${BEFORE}(EXTENDS|IMPLEMENTS)${SPACE}[^:;]*,|${BEFORE}SIZEOF${SPACE}*\\()${SPACE}*`;
export const usagePattern = ({ namespace, types, other = [], compiled = false }) => {
  const p = [], all = [...types, ...other], direct = compiled ? types : other;
  if (namespace) p.push(`${BEFORE}${namespace}${AFTER}`);
  if (all.length) p.push(`${TYPE_POSITION}${namespace ? `(${namespace}\\.)?` : ''}(${all.join('|')})${AFTER}`);
  if (direct.length) p.push(`(^|[^[:alnum:]_.])(${direct.join('|')})${SPACE}*[(.#]`);
  return p.length ? p.join('|') : null;
};
// The same test for one line of code, in JavaScript (case-insensitive).
export const isLibraryLine = (lib, line) => {
  const p = usagePattern(lib);
  return p !== null && new RegExp(p.replaceAll('[:alnum:]', 'A-Za-z0-9').replaceAll('[:space:]', '\\s'), 'i').test(line);
};

// CLI: node library.mjs [--pattern] <file.library> [more files]
// realpath: npm installs a local folder as a link, so argv[1] and import.meta.url can name the same file differently.
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2), files = args.filter((a) => !a.startsWith('-')), bare = args.includes('--pattern');
  const usage = 'usage: node library.mjs [--pattern] <file.library> [more files]\n  --pattern  print only the grep pattern, one line per file\n  also: --help, --version';
  if (args.includes('--help') || args.includes('-h')) { console.log(usage); process.exit(0); }
  if (args.includes('--version') || args.includes('-v')) { console.log(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version); process.exit(0); }
  const unknown = args.find((a) => a.startsWith('-') && a !== '--pattern');
  if (unknown || !files.length) { console.error(`${unknown ? `unknown option: ${unknown}\n` : ''}${usage}`); process.exit(2); }
  // One unreadable file must not hide the others: it is named, the rest is printed, the exit code is 1.
  const found = [];
  for (const file of files) {
    try {
      const lib = readLibrary(readFileSync(file)), pattern = usagePattern(lib);
      if (!pattern) throw new Error('no namespace and no names found');
      found.push({ file, ...lib, pattern });
    } catch (e) { console.error(`${file}: ${e.message}`); process.exitCode = 1; }
  }
  if (bare) { if (found.length) console.log([...new Set(found.map((f) => f.pattern))].join('\n')); }
  else if (files.length > 1) console.log(JSON.stringify(found, null, 2));
  else if (found.length) console.log(JSON.stringify({ ...found[0], file: undefined }, null, 2));
}
