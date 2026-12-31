# name-suggestion-index

Brands with their OpenStreetMap type and Wikidata id, collected and edited by hand: https://github.com/osmlab/name-suggestion-index.

- **Licence**: BSD-3-Clause. It asks that its notice travels with the data: `LICENSE.md` here, copied into `CREDITS.md`. No share-alike.
- **Fetched**: 31 December 2026, version 9.0.20261121, as a file (never installed): https://registry.npmjs.org/name-suggestion-index/-/name-suggestion-index-9.0.20261121.tgz
- **Unreliable types**: none known.

## Again

Unpack the package into `<folder>/nsi/`, so that `<folder>/nsi/package/dist/json/nsi.json` exists. Then:

```sh
MUNNI_TI_DOWNLOADS=<folder> node tools/transaction-intelligence/knowledge/sources/nsi/entries.mjs
node tools/transaction-intelligence/build/build.mjs
```

## What is taken

Brands (not operators, transit or flags) that name the Netherlands, Belgium, Germany or Türkiye, a part of one of them, or an area that holds one (Europe, Asia, Western Asia), and those listed worldwide. Of each: the name without the country the index puts behind it, its match names, the countries, the type, the Wikidata id. A name without a Latin letter is left out.

A brand that is several things becomes one line per kind, except for what a chain also has: a supermarket's pumps, a bank's cash machines, a petrol station's shop. The order is in `build/sourceTools.mjs`. A welfare organisation that also runs nurseries or ambulances stays an organisation.
