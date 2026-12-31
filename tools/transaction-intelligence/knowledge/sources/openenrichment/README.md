# openenrichment

Payment processors and merchants as they show on statements: https://github.com/steveharrison/openenrichment.

- **Licence**: the CSV files are CC0 1.0 and ask nothing. The icons are other people's trademarks and are never taken.
- **Fetched**: 31 December 2026, commit 564abe1b88b023d090d678ad0b7e30ed9cc204c7: https://codeload.github.com/steveharrison/openenrichment/tar.gz/564abe1b88b023d090d678ad0b7e30ed9cc204c7
- **Unreliable types**: none marked. Its categories are few and wide, so several say nothing in munni (`knowledge/types/openenrichment.jsonl`), and records that do not fit their own category are named in the script and left out.

## Again

Unpack `src/public/data/categories.csv`, `src/public/data/global/merchants.csv` and `src/public/data/global/payment_processors.csv` into `<folder>/openenrichment/`, with their folders. Then:

```sh
MUNNI_TI_DOWNLOADS=<folder> node tools/transaction-intelligence/knowledge/sources/openenrichment/entries.mjs
node tools/transaction-intelligence/build/build.mjs
```

## What is taken

- The worldwide processors, into `knowledge/processors.jsonl`. The script replaces only the lines with `"origin":"source"` there. The prefix `LS` followed by a space is left out: real names begin that way.
- The worldwide merchants that are not processors: name, category and id. Their statement examples and patterns are not taken: they come from people's accounts.
