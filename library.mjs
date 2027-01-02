#!/usr/bin/env node
// Reads the namespace and type names of a TwinCAT/CODESYS library (.library, .compiled-library = zip)
// whose source you do not have, shows the declarations of an open .library, and builds a grep pattern that finds where PLC code uses it.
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
  next.at = () => p;
  next.skip = (n) => { p += n; };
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

// The text of an open library sits in its objects. Newer files store it line by line: varint line count, 0x0f, then per
// line a tag, a 64-bit line id, a zero byte and the index of the line in the string table. Older files store it as one
// string, followed by the index of a string that ends in `_Decl_LineIds` (or `_Impl_LineIds` for the code).
const textBlocks = (b, strings) => {
  const out = [];
  for (let p = 20; p < b.length;) {
    const next = varints(b, p), first = next(), step = next.at();
    if (strings.get(varints(b, step)())?.endsWith('_Decl_LineIds') && strings.has(first)) { out.push(strings.get(first)); p = step; continue; }
    const lines = [];
    if (first > 0 && first * 11 <= b.length && next() === 15) {
      for (let tag; lines.length < first;) {
        const t = next(), at = next.at();
        if ((tag ?? t) !== t || at + 9 >= b.length || b.readUInt32LE(at + 4) || b[at + 8]) break;
        next.skip(9);
        const line = strings.get(next());
        if (line === undefined) break;
        tag = t; lines.push(line);
      }
    }
    if (first > 0 && lines.length === first) { out.push(lines.join('\n')); p = next.at(); } else p++;
  }
  return out;
};

const DECLARES = new RegExp(`${LEAD}(?:(?:FUNCTION_BLOCK|FUNCTION|PROGRAM|INTERFACE|TYPE|METHOD|PROPERTY)\\s+[A-Za-z_]|VAR_GLOBAL\\b)`, 'i');
// The declarations of an open .library, as written: [{ name, text, members: [{ name, text, access }] }].
// `members` are methods and properties; `access` is 'Get', 'Set' or 'Get, Set' for a property.
// A compiled library holds no declaration text, so it is an error there.
export const readDeclarations = (buf) => {
  const { compiled } = readLibrary(buf);
  if (compiled) throw new Error('a compiled library holds no declaration text, only names');
  const z = readZip(buf), strings = stringTable(z.get(STRINGS)), objects = new Map();
  for (const [file, b] of z) {
    if (!file.endsWith('.meta')) continue;
    const v = Array.from({ length: 5 }, varints(b, 20)), body = z.get(`${file.slice(0, -5)}.object`);
    objects.set(strings.get(v[2]), { parent: strings.get(v[3]), name: strings.get(v[4]), text: body && textBlocks(body, strings).findLast((t) => DECLARES.test(t)), members: [] });
  }
  const out = [];
  for (const o of objects.values()) {
    // Methods can sit in folders, so climb to the nearest object that has a declaration of its own.
    let up = objects.get(o.parent);
    for (let i = 0; up && !up.text && i < 32; i++) up = objects.get(up.parent);
    if (!o.text) { if (up && objects.get(o.parent) === up && /^(Get|Set)$/i.test(o.name ?? '')) up.access = [up.access, o.name].filter(Boolean).sort().join(', '); } else if (up) up.members.push(o);
    else out.push(o);
  }
  return out.map(({ name, text, members }) => ({ name, text, members: members.map((m) => ({ name: m.name, text: m.text, ...(m.access && { access: m.access }) })) }));
};

// The names after EXTENDS in a declaration: one for a block or structure, maybe several for an interface.
// `__SYSTEM.IQueryInterface` is built into the runtime and is left out.
export const baseTypes = (text) => {
  const code = text.replace(/\(\*[\s\S]*?\*\)|\/\/[^\n]*|\{[^}]*\}/g, ' ');
  const list = code.match(/^\s*(?:FUNCTION_BLOCK|INTERFACE|TYPE)\b[^:;]*?\sEXTENDS\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*)/i)?.[1];
  return (list ?? '').split(',').map((n) => n.trim()).filter((n) => n && !/^__SYSTEM\./i.test(n));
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

// CLI: twincat-library-reader [--pattern | --show <name[,name]>] <file.library> [more files]
// realpath: npm installs a local folder as a link, so argv[1] and import.meta.url can name the same file differently.
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2), at = args.indexOf('--show'), show = at < 0 ? null : (args.splice(at, 2)[1] ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  const files = args.filter((a) => !a.startsWith('-')), bare = args.includes('--pattern');
  const usage = 'usage: twincat-library-reader [--pattern | --show <name[,name]>] <file.library> [more files]\n  --pattern  print only the grep pattern, one line per file\n  --show     print the declaration of a block, function or type, with its methods and properties, also the inherited ones\n  also: --help, --version';
  if (args.includes('--help') || args.includes('-h')) { console.log(usage); process.exit(0); }
  if (args.includes('--version') || args.includes('-v')) { console.log(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version); process.exit(0); }
  const unknown = args.find((a) => a.startsWith('-') && a !== '--pattern');
  if (unknown || !files.length || (show && (bare || !show.length || show.some((n) => !IDENT.test(n))))) { console.error(`${unknown ? `unknown option: ${unknown}\n` : ''}${usage}`); process.exit(2); }
  if (show) {
    const left = new Map(show.map((n) => [n.toLowerCase(), n])), seen = new Set(), same = (n, k) => n?.toLowerCase() === k?.toLowerCase();
    const libs = [];
    for (const file of files) {
      try {
        const buf = readFileSync(file), lib = readLibrary(buf);
        libs.push({ file, lib, list: lib.compiled ? [] : readDeclarations(buf) });
      } catch (e) { console.error(`${file}: ${e.message}`); process.exitCode = 1; }
    }
    const say = (s) => { console.log(`${seen.size ? '\n' : ''}${s}`); };
    const textOf = (d) => [d.text, ...d.members.map((m) => (m.access ? `${m.text.trimEnd()} // ${m.access}` : m.text))].map((t) => t.replace(/\r/g, '').trim()).join('\n\n');
    // Prints what `d` inherits, base by base. A base is looked up in its own library first, then in the other given files.
    const inherited = (d, from, done = new Set([d])) => {
      for (const full of baseTypes(d.text)) {
        const [name, space] = full.split('.').reverse(), near = [from, ...libs.filter((l) => l !== from)].filter((l) => !space || same(l.lib.namespace, space));
        const hits = near.flatMap((l) => l.list.filter((x) => same(x.name, name)).map((x) => ({ l, x, text: textOf(x) })));
        const hit = hits[0], title = `// ${d.name} inherits from ${full}`;
        if (!hit) {
          const shut = near.find((l) => l.lib.compiled && l.lib.types.some((n) => same(n, name)));
          say(`${title}: ${shut ? `${shut.file} is a compiled library, so these members are not listed` : 'not in the given files, so these members are not listed; add the library that holds it'}`);
          continue;
        }
        if (done.has(hit.x)) continue;
        done.add(hit.x);
        const others = hit.l === from ? 0 : new Set(hits.filter((h) => h.l !== from).map((h) => h.text)).size - 1;
        if (seen.has(hit.text)) say(`${title}, shown above`);
        else say(`${title} in ${hit.l.file}${others ? ` (${others} more given file${others > 1 ? 's declare' : ' declares'} it differently, check the version)` : ''}\n${hit.text}`);
        seen.add(hit.text);
        inherited(hit.x, hit.l, done);
      }
    };
    for (const from of libs) {
      for (const k of show.map((n) => n.toLowerCase())) {
        if (from.lib.compiled && from.lib.types.some((n) => same(n, k))) console.error(`${left.get(k) ?? k}: ${from.file} is a compiled library, it holds the name but no declaration text`);
        for (const d of from.list.filter((x) => same(x.name, k))) {
          left.delete(k);
          const text = textOf(d);
          if (seen.has(text)) continue;
          say(`// ${from.lib.namespace ?? '?'}.${d.name} in ${from.file}\n${text}`);
          seen.add(text);
          inherited(d, from);
        }
      }
    }
    for (const n of left.values()) { console.error(`${n}: no declaration found in the given files`); process.exitCode = 1; }
  }
  // One unreadable file must not hide the others: it is named, the rest is printed, the exit code is 1.
  const found = [];
  for (const file of show ? [] : files) {
    try {
      const lib = readLibrary(readFileSync(file)), pattern = usagePattern(lib);
      if (!pattern) throw new Error('no namespace and no names found');
      found.push({ file, ...lib, pattern });
    } catch (e) { console.error(`${file}: ${e.message}`); process.exitCode = 1; }
  }
  if (bare) { if (found.length) console.log([...new Set(found.map((f) => f.pattern))].join('\n')); }
  else if (!show && files.length > 1) console.log(JSON.stringify(found, null, 2));
  else if (found.length) console.log(JSON.stringify({ ...found[0], file: undefined }, null, 2));
}
