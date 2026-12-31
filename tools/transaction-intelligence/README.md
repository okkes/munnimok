# Transaction intelligence: the tools

What munni may know about businesses in general, and the tools that build one file from it. Nothing here is personal, nothing is fetched by the app, and nothing here is part of the app, its tests or its build. What every file, field and rule means is defined in [the knowledge pack](../../docs/transaction-intelligence/knowledge-pack.md).

| Folder | |
|---|---|
| `knowledge/` | The knowledge itself, one JSON object per line, with the report and the credits of the last build |
| `build/` | The validator, the build, and `readPack.ts`, the one function that reads a pack |
| `bench/` | The benchmark of the category predictor |
| `out/` | The built pack (not in git) |

```sh
node tools/transaction-intelligence/build/build.mjs                    # check everything, build out/pack.json, write REPORT.md and CREDITS.md
node tools/transaction-intelligence/build/build.mjs --check            # check only, and compare the two committed files
node tools/transaction-intelligence/build/build.mjs --sort <file>...   # put a file's lines in order
node --test "tools/transaction-intelligence/build/*.test.mjs"          # the tests
npx tsc -p tools/transaction-intelligence/build/tsconfig.json          # the types of the reading function
```

It needs an installed checkout (`npm install`): the app's own code is loaded through the `vite` the web app already has. No network.

## Writing entries by hand

1. Add lines to `knowledge/merchants/<region>.jsonl` or `knowledge/terms/<lang>.jsonl`, in any place, and run `--sort` on the file.
2. Run the build. Every refusal names the file, the line, the field and what is allowed; nothing is built until all are repaired.
3. Read the Collisions part of `knowledge/REPORT.md`, then commit it with the entries.

A name that looks like a private person is refused. When it is a business people know under that name ("Jan Linders"), the entry says so with `"namesake":true`. It is not needed when a public source in `knowledge/sources/` lists the same name with a Wikidata id.

A new source is a folder in `knowledge/sources/` like the ones there: `README.md`, `source.json` (what the credits are made from), the notice of its licence, the script and `entries.jsonl`.
