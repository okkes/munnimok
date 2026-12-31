# The benchmark of the category predictor

Runs the app's own prediction code over sets of payments and counts how often it is right. Not part of the app, its tests, its coverage or its build. No network.

```sh
node tools/transaction-intelligence/bench/run.mjs                      # every set, cold and warm
node tools/transaction-intelligence/bench/run.mjs --set nl-seed --mode cold --out before.json
node tools/transaction-intelligence/bench/run.mjs --set nl-seed --compare before.json
node --test tools/transaction-intelligence/bench/bench.test.mjs        # the runner's own tests
```

It needs an installed checkout (`npm install`): it loads the app's TypeScript through the `vite` the web app already has.

| Option | |
|---|---|
| `--set <name>` | only this set (may be repeated) |
| `--mode cold\|warm\|both` | default `both` |
| `--country <code>` | the person's country, instead of the one the set's first line names |
| `--out <file>` | the JSON result, default `results/last.json` (not in git) |
| `--compare <file>` | also prints what changed since that result, payment by payment |
| `--with app\|pack\|pack+app\|app+pack` | who is asked after the person's own history: today's predictor (default), the knowledge pack, the pack and then the predictor, or the predictor and then the pack |
| `--pack <file>` | the pack to ask, default `../out/pack.json` (run `build/build.mjs` first) |

With a pack the result also counts who gave each answer: the history, a keyword, or the pack by a merchant, a processor or a term, and whether that entry came from a person, a source or a model.

The definition of a set, of the four outcomes and of cold and warm is in `docs/transaction-intelligence/knowledge-pack.md`, "Benchmark sets". `wrong/f.` in the table is the share of the filled payments that was filled wrong.

## Adding a set

Put a `<name>.jsonl` in `sets/`. The first line is the header: `{"set": "what it is made of and how", "country": "NL"}`. Every other line is a payment. A payment that is only there to be known in a warm run carries `"role": "history"` and a `"date"`; it is not asked about. Warm also leaves out the earlier payments of the merchant being asked about.

A set with an unknown category, a missing field, a duplicate id, or something that looks like an account number or an e-mail address is refused; the runner names the line.

## Real payments

They never enter the repository. Put the sets in a folder outside it and name that folder in `MUNNI_BENCH_PRIVATE`. They run beside the others as `private-1`, `private-2`, and only their totals are printed and written: no merchant, no text, no tags, no mistakes. Account numbers have to be taken out of the texts first, or the file is refused.

## Results

`results/baseline-nl-seed.json` is the predictor as it was before anything was changed. It measures **made-up payments**, and so does every other result of a set in `sets/`.

`engine.mjs` is the only file that knows how the app is asked for a category.
