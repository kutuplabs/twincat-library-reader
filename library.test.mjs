// node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { readLibrary, usagePattern, isLibraryLine } from './library.mjs';

// Smallest possible zip: deflated entries + central directory + EOCD.
const zip = (entries) => {
  const local = [], central = []; let ofs = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = deflateRawSync(Buffer.from(content)), a = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(a.length, 26);
    const m = Buffer.alloc(46); m.writeUInt32LE(0x02014b50, 0); m.writeUInt16LE(8, 10); m.writeUInt32LE(data.length, 20); m.writeUInt16LE(a.length, 28); m.writeUInt32LE(ofs, 42);
    local.push(h, a, data); central.push(m, a); ofs += 30 + a.length + data.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length / 2, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(ofs, 16);
  return Buffer.concat([...local, cd, e]);
};
// string table: varint count, (index, length, bytes)*
const table = (strings) => Buffer.concat([Buffer.from([strings.length]), ...strings.map((s, i) => Buffer.concat([Buffer.from([i, Buffer.byteLength(s)]), Buffer.from(s)]))]);

test('readLibrary: Placeholder namespace and FUNCTION_BLOCK types; the next record index byte does not leak into a name', () => {
  const lib = readLibrary(zip({ 'projectinformations.auxiliary': '<Placeholder>MyLib</Placeholder>', '__shared_data_storage_string_table__.auxiliary': table(['FUNCTION_BLOCK FB_Example', 'VAR_INPUT', 'FUNCTION_BLOCK FB_Other']) }));
  assert.deepEqual(lib, { namespace: 'MyLib', types: ['FB_Example', 'FB_Other'], other: [], compiled: false });
});

test('usage line: namespace, or an FB type after ":" counts; an instance with the same name does not', () => {
  const lib = { namespace: 'MyLib', types: ['FB_Example', 'FB_Other'] };
  assert.equal(isLibraryLine(lib, '\tfbA : MyLib.FB_Example;'), true);
  assert.equal(isLibraryLine(lib, '\tfbB : FB_Other;'), true);
  assert.equal(isLibraryLine(lib, '\tFB_Example : Unrelated_Type;'), false);
  assert.equal(isLibraryLine(lib, 'FB_Example(Input:= x);'), false);
  assert.match(usagePattern(lib), /MyLib/);
  assert.equal(usagePattern({ namespace: null, types: [] }), null);
});

test('usage line: every position a type can stand in, and direct calls', () => {
  const lib = { namespace: 'MyLib', types: ['FB_Example'], other: ['F_Scale', 'E_Mode', 'I_Axis'], compiled: false };
  for (const line of ['a : ARRAY [1..4] OF FB_Example;', 'p : POINTER TO FB_Example;', 'r : reference to MyLib.FB_Example;', 'FUNCTION_BLOCK FB_Mine EXTENDS FB_Example',
    'FUNCTION_BLOCK FB_Mine IMPLEMENTS I_Other, I_Axis', 'x := F_Scale(y);', 'x:=F_Scale (y);', 'e := E_Mode.Auto;', 'e := E_Mode#Auto;', 'F_Scale(y);', 'n := SIZEOF(FB_Example);']) assert.equal(isLibraryLine(lib, line), true, line);
  for (const line of ['FB_Example(Input := x);', 'obj.F_Scale(y);', 'My_F_Scale(y);', 'F_Scale := 3;', 'CASE x OF', 'TO_STRING(x);']) assert.equal(isLibraryLine(lib, line), false, line);
});

test('compiled library: a function call counts, because all its names are in types', () => {
  const lib = { namespace: 'Tc2_Standard', types: ['LEN', 'TON'], other: [], compiled: true };
  assert.equal(isLibraryLine(lib, 'n := LEN(s);'), true);
  assert.equal(isLibraryLine(lib, 'Write(LEN := 4);'), false);
});

test('.library: functions, programs, interfaces and data types are in other; prose is not', () => {
  const decls = ['FUNCTION_BLOCK FB_A', 'FUNCTION F_A : BOOL', "{attribute 'x'}\nFUNCTION INTERNAL F_B\nVAR_INPUT", 'TYPE E_A :\n(a, b);', 'TYPE ST_B EXTENDS ST_A :', 'INTERFACE I_A EXTENDS I_B', 'PROGRAM P_A', 'Function for scaling', 'Function Block', 'Type of axis'];
  const lib = readLibrary(zip({ [STRINGS]: table(decls) }));
  assert.deepEqual([lib.types, lib.other], [['FB_A'], ['F_A', 'F_B', 'E_A', 'ST_B', 'I_A', 'P_A']]);
});

const STRINGS = '__shared_data_storage_string_table__.auxiliary';
const TOP = '829a18f2-c514-4f6e-9634-1df173429203';
const INFO = '11c0fc3a-9bcf-4dd8-ac38-efb93363e521.object';
const bytes = (...v) => Buffer.from([...Array(20).fill(0), ...v]);

test('a declaration may start with pragmas, comments and modifiers', () => {
  const decls = ["{attribute 'no_explicit_call' := 'x'}\nFUNCTION_BLOCK FB_A EXTENDS FB_Z", '(* note *)\nFUNCTION_BLOCK ABSTRACT FB_B', '// FUNCTION_BLOCK FB_No', 'FUNCTION_BLOCK INTERNAL FB_C'];
  assert.deepEqual(readLibrary(zip({ [STRINGS]: table(decls) })).types, ['FB_A', 'FB_B', 'FB_C']);
});

test('namespace: binary project record, and DefaultNamespace wins over Title and Placeholder', () => {
  const strings = table(['Title', 'My Library', 'DefaultNamespace', 'MyNs']);
  assert.equal(readLibrary(zip({ [STRINGS]: strings, [INFO]: bytes(15, 2, 2, 0, 0x0e, 1, 2, 0x0e, 3) })).namespace, 'MyNs');
  const xml = '<Title>T</Title><DefaultNamespace>Real</DefaultNamespace><Placeholder>Other</Placeholder>';
  assert.equal(readLibrary(zip({ [STRINGS]: strings, 'projectinformations.auxiliary': xml })).namespace, 'Real');
  const visu = '<Placeholder>System_VisuElems</Placeholder><Title>VisuElems</Title>';
  assert.equal(readLibrary(zip({ [STRINGS]: strings, 'projectinformations.auxiliary': visu })).namespace, 'VisuElems');
});

test('namespace: a library name with spaces, dashes, dots or brackets is spelled the way code spells it', () => {
  for (const [title, ns] of [['SPT Motion Control', 'SPT_Motion_Control'], ['tc-tools', 'tc_tools'], ['ZigaLibs.Core', 'ZigaLibs_Core'], ['[Motion Library]', 'Motion_Library'], ['2 Axes', null], ['---', null]]) {
    const lib = readLibrary(zip({ [STRINGS]: table(['FUNCTION_BLOCK FB_A']), 'projectinformations.auxiliary': `<Title>${title}</Title>` }));
    assert.equal(lib.namespace, ns, title);
    if (ns) assert.equal(isLibraryLine(lib, `x : ${ns}.E_Mode;`), true, title);
  }
});

test('namespace: the count in front of the project properties is not taken for a property name', () => {
  // DefaultNamespace is string 3, and the record also holds 3 properties.
  const strings = table(['', 'DocFormat', 'plain', 'DefaultNamespace', 'CmpErrors']);
  assert.equal(readLibrary(zip({ [STRINGS]: strings, [INFO]: bytes(15, 2, 3, 0x0e, 1, 0x0e, 2, 3, 0x0e, 4) })).namespace, 'CmpErrors');
});

test('compiled library: top-level names from .meta records, without folders and methods', () => {
  const lib = readLibrary(zip({
    [STRINGS]: table(['', TOP, 'FB_Motor', 'Folder', 'Reset', '738bea1e-99bb-4f04-90bb-a7a567e74e3a']), '__languagemodel.auxiliary': 'x',
    'a.meta': bytes(9, 9, 9, 9, 2, 1, 0x80, 6, 9, 1), 'b.meta': bytes(9, 9, 9, 9, 3, 0, 0, 0, 5), 'c.meta': bytes(9, 9, 9, 9, 4, 0, 0, 0, 9),
  }));
  assert.deepEqual(lib, { namespace: null, types: ['FB_Motor'], other: [], compiled: true });
});

test('a file it cannot read is an error, not an empty result', () => {
  assert.throws(() => readLibrary(Buffer.concat([Buffer.from('2389ed3314bd934b8da95d9108c53235', 'hex'), Buffer.alloc(64)])), /protected/);
  assert.throws(() => readLibrary(Buffer.from('version https://git-lfs.github.com/spec/v1')), /not a \.library/);
  assert.throws(() => readLibrary(zip({ 'a.meta': 'x' })), /unsupported/);
});

test('CLI: --pattern prints the bare pattern; an unreadable file exits 1 with one line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lib reader ')), ok = join(dir, 'ok.library'), bad = join(dir, 'bad.library');
  writeFileSync(ok, zip({ [STRINGS]: table(['FUNCTION_BLOCK FB_A']) })); writeFileSync(bad, 'nope');
  const run = (...a) => spawnSync(process.execPath, ['library.mjs', ...a], { encoding: 'utf8', cwd: import.meta.dirname ?? '.' });
  assert.equal(run('--pattern', ok).stdout.trim(), usagePattern({ namespace: null, types: ['FB_A'] }));
  const r = run(bad);
  assert.equal(r.status, 1); assert.equal(r.stderr.trim().split('\n').length, 1);
});

test('CLI runs through a linked folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'linked ')), lib = join(dir, 'a.library');
  writeFileSync(lib, zip({ [STRINGS]: table(['FUNCTION_BLOCK FB_A']) }));
  symlinkSync(fileURLToPath(new URL('.', import.meta.url)), join(dir, 'pkg'), 'junction');
  assert.match(spawnSync(process.execPath, [join(dir, 'pkg', 'library.mjs'), lib], { encoding: 'utf8' }).stdout, /FB_A/);
});

test('CLI: several files are all read, an unreadable one is named and does not hide the others', () => {
  const dir = mkdtempSync(join(tmpdir(), 'several ')), file = (n, body) => { const f = join(dir, n); writeFileSync(f, body); return f; };
  const a = file('a.library', zip({ [STRINGS]: table(['FUNCTION_BLOCK FB_A']) })), b = file('b.library', zip({ [STRINGS]: table(['FUNCTION_BLOCK FB_B']) })), bad = file('bad.library', 'nope');
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./library.mjs', import.meta.url)), ...args], { encoding: 'utf8' });
  const two = run('--pattern', a, b, a);
  assert.equal(two.status, 0);
  assert.deepEqual(two.stdout.trim().split('\n'), ['FB_A', 'FB_B'].map((t) => usagePattern({ namespace: null, types: [t] })));
  const mixed = run(bad, a, b);
  assert.equal(mixed.status, 1); assert.match(mixed.stderr, /bad\.library: not a/);
  assert.deepEqual(JSON.parse(mixed.stdout).map((x) => x.types[0]), ['FB_A', 'FB_B']);
  assert.equal(JSON.parse(run(a).stdout).file, undefined);
  assert.equal(run('--pattern', bad).stdout, '');
});

test('CLI: help and version answer, a mistyped option is refused', () => {
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./library.mjs', import.meta.url)), ...args], { encoding: 'utf8' });
  for (const a of ['--help', '-h']) { assert.equal(run(a).status, 0); assert.match(run(a).stdout, /^usage:/); }
  assert.match(run('--version').stdout, /^\d+\.\d+\.\d+\n$/);
  for (const a of [[], ['--patern', 'a.library']]) { assert.equal(run(...a).status, 2); assert.match(run(...a).stderr, /usage:/); }
});
