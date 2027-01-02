# twincat-library-reader

<img src="https://github.com/kutuplabs.png?size=96" width="48" alt="Kutup Labs"> **By Kutup Labs** · free and open source

Reads a TwinCAT 3 / CODESYS library file (`.library` or `.compiled-library`) without the IDE. It tells you the namespace and the names the library defines, shows the declaration of a block with its inputs, methods and properties (`.library` only), and finds where a PLC project uses the library. One file, no dependencies, Node 18+.

An AI assistant such as Claude Code or Codex reads your `.TcPOU` files, but a library is a binary archive to it. With this tool it looks up a block in one command: see [With an AI assistant](#with-an-ai-assistant).

The file is a zip archive. This reader parses the zip central directory itself, takes the namespace from the project information, and the names from the declarations (`.library`) or the object records (`.compiled-library`).

Checked on 24 public TwinCAT projects that carry the library files they use: the pattern marks all 4,407 lines that use one of them, plus 287 lines that do not (mostly comments and text). Version 0.1.2 marked 1,494 of the 4,407, because it looked only for `name : Type` and the namespace.

The declarations were compared with the source files that lie next to 32 public `.library` files: 2,304 are identical, 102 differ (in the four I opened, the library was built from another version of the source), and 1,514 have no source there to compare with.

Inherited members were compared with the source files of public projects: for 51 blocks and interfaces that extend another one, `--show` lists all 323 inherited methods and properties. Version 0.2.0 left out 311 of them.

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

Run on `SPT_Components.library` 3.9.1 from Beckhoff's public [SPT-Libraries](https://github.com/Beckhoff-USA-Community/SPT-Libraries) with `--show FB_DigitalSensor` (shortened):

```
// SPT_Components.FB_DigitalSensor in SPT_Components.library
FUNCTION_BLOCK FB_DigitalSensor EXTENDS FB_ComponentBase IMPLEMENTS I_DigitalSensorBase
VAR
	...
END_VAR

METHOD PUBLIC CyclicLogic
VAR_INPUT
END_VAR

PROPERTY Active : BOOL // Get

PROPERTY DebounceMode : E_DebounceMode // Get, Set

PROPERTY DebounceTime : TIME // Get, Set
...
```

## Install

Nothing to install for a single look:

```
npx twincat-library-reader MyLib.library
```

To use it from code: `npm install twincat-library-reader`. It is one file, so copying `library.mjs` into your project works too.

The npm package is still 0.1.4. It lists names and prints the search pattern. It does not have `--show`, `readDeclarations` and `baseTypes`, and it can miss the namespace of a library whose name has spaces or dashes. For those, use the version on this page: `npx github:kutuplabs/twincat-library-reader`, or `npm install github:kutuplabs/twincat-library-reader` (both need git).

## Usage

```
npx twincat-library-reader MyLib.library
```

To see how a block is declared, with its methods and properties (several names: `--show FB_A,FB_B`):

```
npx github:kutuplabs/twincat-library-reader --show FB_Example MyLib.library
```

Upper and lower case do not matter, and you can give several files. Only declarations are printed, not the code behind them.

What a block inherits (`EXTENDS`) is printed below it, base by base. The base often sits in another library, so give that file too:

```
npx github:kutuplabs/twincat-library-reader --show FB_DigitalSensor SPT_Components.library SPT_Base_Types.library
```

A base that is in none of the given files is named, with a note that its members are missing.

To search PLC sources, let `--pattern` print the bare pattern (the one inside the JSON has doubled backslashes):

```
npx twincat-library-reader --pattern MyLib.library | git grep -niE -f -
```

The same line works in PowerShell. Keep the pipe: with `git grep "$(...)"` a library that cannot be read leaves an empty pattern, and that marks every line of your project.

For all libraries of a project at once, give all the files. In Git Bash, Linux or macOS:

```
find . -name '*library*' -path '*_Libraries*' -type f -exec npx twincat-library-reader --pattern {} + | git grep -niE -f -
```

In PowerShell:

```
$libs = (Get-ChildItem . -Recurse -File -Filter *library* | Where-Object FullName -like '*_Libraries*').FullName
npx twincat-library-reader --pattern $libs | git grep -niE -f -
```

Without `--pattern`, several files give a JSON list with a `file` field. A file that cannot be read is named with the reason, the others are still printed, and the exit code is 1.

API:

```js
import { readFileSync } from 'node:fs';
import { readLibrary, readDeclarations, baseTypes, usagePattern, isLibraryLine } from 'twincat-library-reader';

const lib = readLibrary(readFileSync('MyLib.library')); // { namespace, types, other, compiled }; throws if unreadable
readDeclarations(readFileSync('MyLib.library'));        // [{ name, text, members: [{ name, text, access? }] }], own members only; throws on a compiled library
baseTypes('FUNCTION_BLOCK FB_A EXTENDS MyLib.FB_B');   // ['MyLib.FB_B']
usagePattern(lib);                                      // POSIX ERE for grep -E, or null
isLibraryLine(lib, 'fbA : MyLib.FB_Example;');          // true
```

## With an AI assistant

Put this in your project's `CLAUDE.md` or `AGENTS.md`, with the path to your copy of `library.mjs`:

```
Before you write code against a block from a PLC library, look up its declaration. Do not guess inputs.
List the names in a library:  node tools/library.mjs "path/to/Some.library"
Show one of them:             node tools/library.mjs --show FB_Name "path/to/Some.library" "path/to/Other.library"
Give all library files of the project: inherited members often come from another library.
```

We had Claude (Sonnet) write a small program against three blocks of the SPT libraries, once with version 0.1.5 and once with `--show`. Both versions led to existing members only; without `--show` Claude took the archive apart itself. With it the three runs took 132 instead of 202 seconds and cost $0.69 instead of $1.25. One run each, and nothing was compiled in TwinCAT.

## What counts as a usage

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
- `--show` needs an open `.library`. Beckhoff's own libraries (`Tc2_...`, `Tc3_...`) are compiled and hold no declaration text; use Beckhoff's documentation for those.
- Inherited members are looked up by name in the files you give. If you give several versions of one library, the first one is used and a note says that the others differ.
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
