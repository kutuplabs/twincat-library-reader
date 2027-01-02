# twincat-library-reader

<img src="https://github.com/kutuplabs.png?size=96" width="48" alt="Kutup Labs"> **By Kutup Labs** · free and open source

Reads a TwinCAT 3 / CODESYS library file (`.library` or `.compiled-library`) and tells you its namespace and the names it defines, so you can find where a PLC project uses a library whose source you do not have. One file, no dependencies, Node 18+.

The file is a zip archive. This reader parses the zip central directory itself, takes the namespace from the project information, and the names from the declarations (`.library`) or the object records (`.compiled-library`).

Checked on 24 public TwinCAT projects that carry the library files they use: the pattern marks all 4,407 lines that use one of them, plus 287 lines that do not (mostly comments and text). Version 0.1.2 marked 1,494 of the 4,407, because it looked only for `name : Type` and the namespace.

## Sample output

Real run on Beckhoff's `tc2_standard.compiled-library` (list shortened here):

```json
{
  "namespace": "Tc2_Standard",
  "types": ["Global_Version", "R_TRIG", "F_TRIG", "TP", "TON", "TOF", "CTU", "..."],
  "other": [],
  "compiled": true,
  "pattern": "(^|[^[:alnum:]_])Tc2_Standard([^[:alnum:]_]|$)|..."
}
```

- `.library`: `types` are the function blocks, `other` the functions, programs, interfaces and data types.
- `.compiled-library`: `types` are all top-level names (function blocks, functions, data types, variable lists). Which of them are function blocks is not stored in readable form.

## Install

Copy `library.mjs` into your project, or:

```
git clone https://github.com/kutuplabs/twincat-library-reader
```

## Usage

```
node library.mjs MyLib.library
```

To search PLC sources, let `--pattern` print the bare pattern (the one inside the JSON has doubled backslashes):

```
node library.mjs --pattern MyLib.library | git grep -niE -f -
```

The same line works in PowerShell. Keep the pipe: with `git grep "$(...)"` a library that cannot be read leaves an empty pattern, and that marks every line of your project.

For all libraries of a project at once, give all the files. In Git Bash, Linux or macOS:

```
find . -name '*library*' -path '*_Libraries*' -type f -exec node library.mjs --pattern {} + | git grep -niE -f -
```

In PowerShell:

```
$libs = (Get-ChildItem . -Recurse -File -Filter *library* | Where-Object FullName -like '*_Libraries*').FullName
node library.mjs --pattern $libs | git grep -niE -f -
```

Without `--pattern`, several files give a JSON list with a `file` field. A file that cannot be read is named with the reason, the others are still printed, and the exit code is 1.

API:

```js
import { readFileSync } from 'node:fs';
import { readLibrary, usagePattern, isLibraryLine } from './library.mjs';

const lib = readLibrary(readFileSync('MyLib.library')); // { namespace, types, other, compiled }; throws if unreadable
usagePattern(lib);                                      // POSIX ERE for grep -E, or null
isLibraryLine(lib, 'fbA : MyLib.FB_Example;');          // true
```

A usage site is one of:

- a namespace-qualified name: `MyLib.Anything`
- a type: `x : Type`, `ARRAY [..] OF Type`, `POINTER TO Type`, `REFERENCE TO Type`, `EXTENDS Type`, `IMPLEMENTS Type`, `SIZEOF(Type)`
- a direct use: `Function(...)`, `Enum.Value`, `TYPE#...`

A name after a dot (`obj.Reset(`) or before `:=` is not counted. In a `.library`, an instance that merely shares a name with a function block is not counted either; in a `.compiled-library` it is, because function blocks cannot be told apart there.

## Test

```
node --test
```

The test builds a synthetic archive in memory; no real library file is shipped.

## Limits

- The file layout is not published. It was worked out from real files and checked against 52 public library files (TwinCAT 3 and CODESYS 3.5): 31 were read, 21 were refused with a reason (18 protected, 3 in an older format). Other versions may differ.
- Protected libraries (saved encrypted) cannot be read. Neither can old CODESYS files without a shared string table.
- The search works line by line and does not parse the code: a name inside a comment or a string can be marked, and a declaration split over two lines (`ARRAY [..] OF` / `Type`) is missed.
- If your own project defines a function or type with the same name as one in the library, its lines are marked too.
- Variable lists of a `.library` are found only with the namespace in front.
- A library name that is not an identifier is spelled the way TwinCAT projects spell it: `SPT Motion Control` becomes `SPT_Motion_Control`, `tc-tools` becomes `tc_tools`. If that gives no identifier either, `namespace` is `null` and only the names are searched.
- A project can give a library another namespace in its `.plcproj`. The reader sees only the library file, so that name is not searched.
- Zip support is minimal: stored and deflate entries, no zip64, no encryption.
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
