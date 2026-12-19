// node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
  assert.deepEqual(lib, { namespace: 'MyLib', types: ['FB_Example', 'FB_Other'] });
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
