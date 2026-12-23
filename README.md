# twincat-library-reader

<img src="https://github.com/kutuplabs.png?size=96" width="48" alt="Kutup Labs"> **By Kutup Labs** · free and open source

Reads a compiled TwinCAT 3 / CODESYS `.library` file and tells you its namespace and the function blocks it defines, so you can find where a PLC project uses a library whose source you do not have. About 50 lines, no dependencies, Node 18+.

A `.library` file is a zip archive. This reader parses the zip central directory itself, takes the namespace from `projectinformations.auxiliary` and the `FUNCTION_BLOCK` names from the shared string table.

## Sample output

Real run against a minimal test library:

```json
{
  "namespace": "MyLib",
  "types": ["FB_Example", "FB_Other"],
  "pattern": "\\bMyLib\\b|:[[:space:]]*(MyLib\\.)?(FB_Example|FB_Other)\\b"
}
```

## Install

Copy `library.mjs` into your project.

## Usage

Command line:

```
node library.mjs MyLib.library
```

```json
{
  "namespace": "MyLib",
  "types": ["FB_Example", "FB_Other"],
  "pattern": "\\bMyLib\\b|:[[:space:]]*(MyLib\\.)?(FB_Example|FB_Other)\\b"
}
```

Then search the PLC sources: `git grep -nE '<pattern>'`.

API:

```js
import { readFileSync } from 'node:fs';
import { readLibrary, usagePattern, isLibraryLine } from './library.mjs';

const lib = readLibrary(readFileSync('MyLib.library')); // { namespace, types }
usagePattern(lib);                                      // POSIX ERE for grep -E, or null
isLibraryLine(lib, 'fbA : MyLib.FB_Example;');          // true
```

A usage site is a namespace-qualified reference, or an instance declaration `name : [Namespace.]Type`. An instance that merely shares a name with a function block type is not counted.

## Test

```
node --test
```

The test builds a synthetic archive in memory; no real library file is shipped.

## Limits

- The file layout was inferred from a small number of compiled libraries, not from a published specification. Other TwinCAT/CODESYS versions may store things differently; then you get `namespace: null` or an empty `types` list rather than an error.
- Only `FUNCTION_BLOCK` names are extracted. Functions, structs, enums, interfaces and methods are not.
- Zip support is minimal: stored and deflate entries, no zip64, no encryption. Signed or encrypted libraries will not work.
- Namespace and type names are inserted into the regular expression unescaped (they are IEC identifiers in practice).
- Not affiliated with Beckhoff or the CODESYS Group.

## Price

| Edition | Price |
|---|---|
| This repository (MIT) | Free |

## More from Kutup Labs

Other tools: [github.com/kutuplabs](https://github.com/kutuplabs). Turkish finance and regulation data APIs: [apify.com/kutuplabs](https://apify.com/kutuplabs).

## License

MIT
