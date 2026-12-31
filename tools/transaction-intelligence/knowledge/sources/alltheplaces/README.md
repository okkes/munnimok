# All The Places

Branches of chains, read from the chains' own sites: https://www.alltheplaces.xyz/.

- **Licence**: the data is CC0 1.0 and asks nothing. The credit in `CREDITS.md` is courtesy.
- **Fetched**: 31 December 2026, run 2026-12-26-13-32-33 (named by https://data.alltheplaces.xyz/runs/latest.json). Only a statistics file, never the archive of 4 GB: https://alltheplaces-data.openaddresses.io/runs/2026-12-26-13-32-33/stats/_insights.json
- **Unreliable types**: none known.

## Again

Put the file at `<folder>/alltheplaces/_insights.json`, and the name-suggestion-index as [its README](../nsi/README.md) says. Then:

```sh
MUNNI_TI_DOWNLOADS=<folder> node tools/transaction-intelligence/knowledge/sources/alltheplaces/entries.mjs
node tools/transaction-intelligence/build/build.mjs
```

## What is taken

Chains with a Wikidata id and at least three branches in the Netherlands, Belgium, Germany or Türkiye that the name-suggestion-index does not list there.

**The statistics hold no kind of business.** Where the name-suggestion-index knows the same Wikidata id from another country, its type is taken (`entries.jsonl`). The other names wait in `untyped.jsonl`, which the build does not read: somebody has to say what they are.
