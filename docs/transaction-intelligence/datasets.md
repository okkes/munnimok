# Public data for a merchant and transaction knowledge base

Part of the [transaction intelligence assessment](README.md). Researched on 31 December 2026 by reading the sources themselves; a line that rests on background knowledge says so. How to read the evidence:

- **counted**: the file was downloaded or range-read and counted.
- **documented**: the source's own page says so.
- **search excerpt**: seen only as a quoted excerpt in search results; the page itself did not open.
- **not verified**: listed at the end.

No file of any source is in this repository yet. What may be redistributed here, and under which duty, is in the Licence line of each entry and summed up in [the assessment](assessment.md#10-decisions-that-are-yours).

## 1. Summary

| Source | What it is | Real or synthetic | NL coverage | Licence | Verdict |
|---|---|---|---|---|---|
| **Overture Maps places** (2026-12-16.0) | Business directory with a type per place | Real, noisy | 1,389,554 NL places, 1,255,763 distinct names; 560,646 names at confidence ≥ 0.6 (counted) | CDLA-Permissive-2.0, Apache-2.0, CC0 by source; no OSM in it | **Adopt: the long tail** |
| **name-suggestion-index** (9.0.20261121) | Canonical brands with OSM type and Wikidata id | Real, curated | 501 brand entries naming NL, plus 1,365 worldwide (counted) | BSD-3-Clause | **Adopt: the chain core** |
| **All The Places** (run 2026-12-26) | Store locations scraped from chain sites | Real | 446 brands, 46,288 locations (counted) | CC0 data, MIT code | **Adopt: extra chains, city names** |
| **OpenStreetMap** NL | Mapped shops, food, crafts | Real | 188,292 named consumer features, 135,416 distinct names (counted) | ODbL (share-alike) | **Adopt as a separate ODbL file, or use only to evaluate** |
| **Wikidata** | Company entities, aliases, sites | Real | about 8,900 items typed "business" (counted); 6,223 with a KVK number | CC0 (not opened) | **Adopt only to enrich NSI entries** |
| **CBS SBI 2025, SBI 2008 tables** | Dutch activity codes, NL and EN | Official | n/a | CC BY 4.0 | **Adopt as a bridge** (only if SBI data is used) |
| **RDW Erkende Bedrijven** | Recognised garages and dealers | Real | 30,697 (counted) | Public Domain | **Adopt: small, precise** |
| **LRK childcare register** | Licensed childcare | Real | 30,861; 18,003 are day care or after-school (counted) | CC0 | **Adopt centres only** (the rest are people at home) |
| **GLEIF LEI** | Legal entities, registry number to name | Real | 204,797 NL records (counted) | not verified | **Optional**: legal names, KVK number to name |
| **KVK open data set** | Anonymous BV/NV records | Real | 1,952,791 rows, **no names, no KVK numbers** (counted) | CC BY 4.0 | **Skip the file**; its lookup by KVK number is useful |
| **KBO open data** (Belgium) | Belgian company register | Real | none | Not read; terms may restrict use | **Not yet**: account needed, licence unread |
| **Foursquare OS Places** | Places directory | Real | not counted | Apache-2.0 | **Skip**: gated; Overture carries part of it |
| **OffeneRegister** (Germany) | Company register dump | Real, old | none | CC BY 4.0 | **Skip**: no industry code seen |
| **merchant-studio** | Merchants and statement aliases | Real brands, partly AI-assisted | **0 NL**: US, Latin America, Spain | CC BY 4.0 | **Method and global brands only** |
| **openenrichment** | Regexes with statement examples | Real, reviewed | none; global 112, DE 17 | CC0 | **Adopt the processor list and global rules** |
| **pointspick/mcc-database** | MCC list and merchant-to-MCC list | Real brands times US cities | none | MIT (README) | **Skip** |
| **mitulshah/transaction-categorization** | 4.5M labelled strings | **Mostly template-generated** | none | MIT; gated | **Skip** |
| **DoDataThings v2** | 68,000 labelled US strings | **Synthetic** | none | MIT | **Skip** (format ideas only) |
| **MoneyData**, Nottingham | About 6,500 anonymised bank rows | **Real** | none (UK paper) | CC BY 4.0 | **Evaluate only** |
| **Wells Fargo challenge** | 50,000 labelled card rows | Organiser says synthetic (search excerpt) | none | No licence in the copy seen | **Skip** |
| **IBM TabFormer** | 24M card rows | **Synthetic** | none | Apache-2.0 (repo) | **Skip**: no readable names |
| **MCC lists** (greggles) | 981 codes | Real | n/a | Unlicense | **Adopt as an optional field** |
| **Dutch hobby rule sets** | Keyword lists and descriptor regexes | Real, hand-made | 200 to 1,775 terms each | MIT, AGPL-3.0 or none | **Adopt cleaning ideas from the MIT ones** |

### What I would build on

1. **Overture places**, for the independents. It is the only open source found with names *and* a business type for the Dutch long tail at this scale. It has no share-alike duty. NL needs about 160 MB of range reads per release.
2. **name-suggestion-index**, for chains. Small, hand-curated, already typed (`shop=supermarket`), linked to Wikidata.
3. **All The Places**, to fill chain gaps and learn which cities a chain is in. That helps strip the city from a descriptor.
4. **Descriptor rules written by us**, informed by the MIT and CC0 projects in section 7. No public dataset supplies Dutch statement strings.
5. **OpenStreetMap**, as an independent test set first. Ship it as its own ODbL file if its extra names prove worth it.

### Three facts that shape the design

- **No open labelled dataset of Dutch bank transactions turned up.** Every labelled set found is US, UK, Indian or synthetic. Accuracy must be measured on our own test strings.
- **Directories hold clean names, not descriptors.** The value comes from joining a descriptor cleaner to a name index.
- **The category work is small.** NL Overture uses 276 `basic_category` values. Mapping those by hand to munni's tree covers every typed place. NSI entries for NL use 110 OSM types.

**Privacy.** Directories contain names of people who trade under their own name; Belgian records in "Surname / Firstname" form were visible in the sample. LRK includes contact persons, phone numbers and childminders' home addresses. Keep name and type only, and drop entries that look like personal names before publishing anything.

---

## 2. Categorized transaction datasets

### 2.1 mitulshah/transaction-categorization
Link: https://huggingface.co/datasets/mitulshah/transaction-categorization

1. **Access:** exists, last changed 2025-10-17. **Gated**: an account and agreement are needed. One parquet file, 71 MB (API metadata). I did not open the data.
2. **Contents (documented):** `transaction_description`, `category`, `country`, `currency`; 4,501,043 rows; about 1.4M unique descriptions claimed. Card examples: `McDonald's #1234`, `Uber Ride`, `Pharmacy Purchase`.
3. **Origin:** tagged `machine-generated`. The card says "4.5M+ records generated using comprehensive merchant templates", plus unnamed external datasets. Treat as synthetic.
4. **Geography:** USA, UK, Canada, Australia, India. No Dutch, Belgian, German or Turkish.
5. **Classes:** 10.
6. **Licence:** MIT on the card. The origin of the external part is not stated.
7. **Updates:** one release; scripting needs a token.
8. **Statement relevance:** low.
9. **Verdict: skip.**

### 2.2 DoDataThings/us-bank-transaction-categories-v2
Link: https://huggingface.co/datasets/DoDataThings/us-bank-transaction-categories-v2

1. **Access:** no account needed. CSV, 3.46 MB, 2026-04-06.
2. **Contents (counted):** `description`, `category`; 68,000 rows; 45,697 distinct strings; about 24,300 after removing numbers and order codes. The card claims 500+ merchants.
3. **Origin:** **synthetic**, stated on the card; the generator is published.
4. **Geography:** US only. I found 0 rows with Netherlands, Amsterdam, Albert Heijn, iDEAL or SEPA.
5. **Classes:** 17, exactly 4,000 each.
6. **Licence:** MIT.
7. **Updates:** one-off; stable URL.
8. **Statement relevance:** realistic US formats (`SQ *`, `TST*`, `PP*`), not Dutch ones.
9. **Verdict: skip as data.** Its idea of generating strings from templates could serve for Dutch tests.

### 2.3 MoneyData (University of Nottingham)
Links: https://data.mendeley.com/datasets/dnxtg6n4rv/1 and the paper https://diglib7.eg.org/bitstream/handle/10.2312/evs20231052/109-113.pdf

1. **Access:** version 1, 2026-01-14, one xlsx of 507 KB. The file is public, but my scripted download got a bot check (HTTP 403), so I did not open it.
2. **Contents (documented):** over 6,500 transactions over 7 years from July 2015; date, type, description, debit or credit amount, balance. Distinct descriptions: not counted.
3. **Origin:** **real**, anonymised.
4. **Geography:** the authors are at a UK university. The bank and country are not verified.
5. **Classes:** the paper says it is categorised; the class list was not read.
6. **Licence:** CC BY 4.0.
7. **Updates:** static; scripted download is blocked.
8. **Statement relevance:** real strings, but one account holder's.
9. **Verdict: evaluate only.** Too small and not Dutch.

### 2.4 Wells Fargo Campus Analytics Challenge
Links: https://www.mindsumo.com/contests/a13fa0e9-517d-41be-8f8b-26f735038fb7 (HTTP 530 for me) and a participant's copy https://github.com/kotstot6/WellsFargoChallenge

1. **Access:** the contest page did not open. The participant copy is public; last push 2022-07-13.
2. **Contents:** 40,000 labelled plus 10,000 unlabelled rows (search excerpt). I counted the unlabelled file: 10,000 rows, 14 fields, 10,000 distinct `trans_desc`, 287 MCCs, 9,630 distinct `coalesced_brand`. Example: `CHECK CRD PURCHASE 11/11 TELCEL HERMOSILLO V     HERMOSILLO    MX 1111`.
3. **Origin:** the organiser calls it synthetic, with digits replaced by 1 (search excerpt). The strings look derived from real ones.
4. **Geography:** mainly US card strings.
5. **Classes:** 10.
6. **Licence:** none in the participant repo. Contest terms not verified, so **do not redistribute**.
7. **Updates:** none.
8. **Statement relevance:** good for US cards only.
9. **Verdict: skip.**

### 2.5 IBM TabFormer
Link: https://github.com/IBM/TabFormer (now redirects to IBM-Labs/TabFormer)

1. **Access:** last push 2025-09-17. Data is one `transactions.tgz` through git-lfs. Not downloaded; size not verified.
2. **Contents (documented):** 24M records, 12 fields. A repo issue lists Merchant Name, City, State, MCC and says Merchant Name loads as an **integer**: https://github.com/IBM/TabFormer/issues/18 (search excerpt).
3. **Origin:** **synthetic**, stated in the README.
4. **Geography:** no Dutch content documented.
5. **Classes:** MCC only.
6. **Licence:** Apache-2.0 on the repository.
7. **Updates:** static.
8. **Statement relevance:** none, no usable names.
9. **Verdict: skip.**

### 2.6 Others looked at on Hugging Face
- `misatadata/us-bank-transactions` and `rasinmuhammed/us-bank-transactions`: same card; tagged synthetic; US; CC BY 4.0. Skip.
- `mindweave/bank-transactions-uk` (also `-us`, `-au`): simulated business; UK file has 2,428 rows; CC BY-NC 4.0. Skip.
- `Dikshith4500/bank-transaction-categories-50k`: 6,949 training rows despite its name; sampled rows are marked `generated`. Skip.
- `DEVILHADYOURMOM/…` and `kaifkazi13/…`: named like copies of the DoDataThings sets. Not opened.
- `radil-454/bank-statement-transactions`: Indian strings that appear to contain **real people's names**. Do not use.
- d-daemon/transaction-enrichment-ml (MIT): synthetic data from a script (search excerpt). Skip.

A Hugging Face search on "bank transaction" and "transaction categor" gave no Dutch, German or Turkish dataset.

**A warning.** Code search also finds public repositories with what look like private Dutch bank exports. I did not open or use them, and they should not be used.

---

## 3. Merchant databases and enrichment projects

### 3.1 jtvargas/merchant-studio
Link: https://github.com/jtvargas/merchant-studio

1. **Access:** public; last push 2026-09-11; JSON, about 2 MB.
2. **Contents (counted):** 2,912 merchants, 13,946 aliases, 371 MCCs, 130 category rules, 369 labelled test descriptors. Each merchant has aliases, *negative* aliases, MCC hints, website and confidence.
3. **Origin:** real brands. The project offers an AI-assisted entry flow, so some entries may be AI-written.
4. **Geography (counted):** US 2,390; Dominican Republic 317; global 129; Spain 91; Mexico 88; Brazil 84; EU 16. **No Dutch merchant found.** Its "Jumbo" is the Dominican chain, a real collision risk with the Dutch one.
5. **Classes:** 26 plus subcategories.
6. **Licence:** data CC BY 4.0, with a fixed credit line to show in the app; code MIT.
7. **Updates:** by pull request; served as public JSON.
8. **Statement relevance:** yes, but in US and Latin American style.
9. **Verdict: do not import wholesale.** Copy the schema ideas (negative aliases, noise terms, labelled test set). The 129 global merchants are usable with credit.

### 3.2 steveharrison/openenrichment
Link: https://github.com/steveharrison/openenrichment

1. **Access:** public; last push 2026-12-15; 14 MB, mostly icons.
2. **Contents (counted from lines, less headers):** Australia 534, global 112, UK 50, Croatia 18, Germany 17, Italy 14, and a few others. 25 global payment processors: `SQ*`, `SMP*`, `SUMUP*`, `Zettle_*`, `PAYPAL*`, `PP*`, `CKO*`, `UZR*`, `BT*`, `PADDLE.NET*`, `VIVA*` and more. Each merchant has a regex and real statement examples.
3. **Origin:** real, human-reviewed, personal data removed.
4. **Geography:** no Dutch, Belgian or Turkish folder. No `CCV*` or `BCK*` in the global processor list.
5. **Classes:** 117 categories, plus MCC.
6. **Licence:** CSV files CC0; code MIT; **icons excluded** (trademarks).
7. **Updates:** by pull request; stable raw URLs.
8. **Statement relevance:** the best of its kind.
9. **Verdict: adopt** the processor list and global merchants. Do not take the icons.

### 3.3 pointspick/mcc-database
Link: https://github.com/pointspick/mcc-database

1. **Access:** public; a single release on 2026-03-03.
2. **Contents (counted):** 981 MCCs; 6,569 merchant rows, 6,496 distinct names. Many rows are one US brand repeated per US city (about 55 for Aldi alone).
3. **Origin:** real brands, multiplied by city. The README claims "verified transaction processing records" without evidence.
4. **Geography:** US. Aldi, Lidl and IKEA appear as US names; no Albert Heijn, Kruidvat or HEMA.
5. **Classes:** MCC and a short category.
6. **Licence:** MIT per the README; GitHub detects no licence file.
7. **Updates:** none since release.
8. **Statement relevance:** none.
9. **Verdict: skip.**

### 3.4 osmlab/name-suggestion-index (NSI)
Links: https://github.com/osmlab/name-suggestion-index and npm `name-suggestion-index`

1. **Access:** very active (commits today). npm 9.0.20261121: 22.5 MB download, 99 MB unpacked; `nsi.json` is 13.7 MB.
2. **Contents (counted):** 19,421 brand entries with 16,409 distinct names; also 24,448 operators, 6,028 transit networks, 497 flags. Fields: display name, country set, OSM tags, Wikidata id, match names. A companion file holds 27,865 Wikidata records with website and social names.
   - Example: `Albert Heijn to go`, NL, `shop=convenience`, official name `AH to go`, Q77971185.
3. **Origin:** real; collected from OSM and edited by hand.
4. **Geography (counted, brand entries naming the country):** NL 501, BE 399, DE 1,131, TR 243, worldwide 1,365. Brands listed only under broader regions are not in these numbers.
5. **Classes:** OSM tags; 110 types among the NL entries. Largest: clothes 53, fast food 35, hotel 25, supermarket 23, fuel 22.
6. **Licence:** BSD-3-Clause; keep the copyright notice. No share-alike.
7. **Updates:** frequent npm releases; stable URL. Fully scriptable.
8. **Statement relevance:** clean names. Useful aliases are few: 1,133 match names over the 3,219 entries for NL, BE, DE, TR and worldwide.
9. **Verdict: adopt as the chain core.** We add statement aliases (such as `AH 1234`) ourselves.

---

## 4. Business directories

### 4.1 Overture Maps places
Links: https://docs.overturemaps.org/guides/places/ and https://docs.overturemaps.org/attribution/

1. **Access:** release **2026-12-16.0**; no account. 16 parquet files, about 13 GB, on public S3. I read only the needed row groups over HTTPS: 162 MB for NL, 142 MB for TR, 89 MB for BE.
2. **Contents (counted):** 99,022,406 places worldwide. Fields: names, address, phones, websites, brand, `basic_category`, `taxonomy`, confidence, operating status, sources.

| Counted (first address in that country) | NL | BE | TR |
|---|---|---|---|
| Places | 1,389,554 | 843,992 | 2,050,281 |
| Distinct normalised names | 1,255,763 | 742,680 | 1,661,286 |
| With a category | 98.6% | 98.4% | 97.3% |
| Distinct names, confidence ≥ 0.6, usable type, not closed | 560,646 | 374,889 | 1,141,150 |
| Same, consumer-facing types only | 379,924 | 264,236 | 785,316 |
| Records from BrightQuery | 957,695 | 552,703 | 0 |
| Records from Meta | 468,961 | 318,296 | 1,817,091 |

   Germany: about 6.4 million places, an **estimate** from 31 of 691 row groups.

3. **Origin:** real, but noisy. The guide says places "is known to contain duplicates, a high junk rate, and low property completeness".
   - 555,662 NL records that come only from BrightQuery have confidence exactly 0.5. A threshold of 0.6 removes them.
4. **Geography:** global, with strong NL, BE and TR coverage.
5. **Classes:** NL uses 1,744 taxonomy values and 276 basic categories. Largest NL types: contractor, beauty salon, shopping (generic), restaurant, professional service, hair salon, car repair.

   **How right are the categories?** Share of NL records whose Dutch name word agrees with the type (single-source records, my own keyword test):

| Word in the name | BrightQuery only | Meta only |
|---|---|---|
| kapsalon, kapper | 94% (3,862) | 74% (1,838) |
| tandarts | 98% (2,712) | 93% (369) |
| apotheek | 89% (921) | 90% (368) |
| fietsen, rijwiel, tweewieler | 85% (1,408) | 79% (478) |
| autobedrijf, garage | 86% (4,743) | 80% (1,070) |
| bakkerij | **4%** (136) | 94% (1,270) |
| slagerij | **17%** (47) | 96% (995) |
| rijschool | **0%** (22) | 93% (1,991) |

   Lesson: a Dutch keyword in the name should override the directory's type. The low rows are small, but clearly wrong.

6. **Licence:** CDLA-Permissive-2.0 for most sources, Apache-2.0 for Foursquare (keep its notice), CC0 for All The Places. No share-alike. The guide warns that mixing in OSM may make the result ODbL.
7. **Updates:** monthly; the taxonomy changes quarterly. Latest release found through https://stac.overturemaps.org/catalog.json. Only the last **two** releases were on S3, so pin our own extract. The old `categories` field was removed in September 2026: use `taxonomy` and `basic_category`.
8. **Statement relevance:** clean trade names, sometimes legal names ("Streza Bv").
9. **Verdict: adopt as the long-tail source**, with confidence ≥ 0.6, closed places dropped and keyword overrides on top.

### 4.2 OpenStreetMap
Links: https://download.geofabrik.de/europe/netherlands.html and Overpass (used for the counts)

1. **Access:** no account. Extracts dated 2026-12-30: NL 1,418,970,315 bytes, TR 658,690,497 bytes. Not downloaded.
2. **Contents (counted through Overpass, today):** NL has 91,829 `shop` objects, 87,474 of them named, 26,676 with a brand Wikidata id. My wider consumer selection gives **188,292 named features and 135,416 distinct names**. Of these, 148,971 have no brand tag: 129,093 distinct independent names.
3. **Origin:** real, volunteer-mapped.
4. **Geography:** TR has 81,362 named shops and 66,752 named food, pharmacy and fuel places.
5. **Classes:** 582 `shop` values in NL. Top: clothes 10,918; hairdresser 6,442; supermarket 5,119; bakery 2,936; car repair 2,820; bicycle 2,644.
6. **Licence:** ODbL: attribution, and **share-alike on a derived database**. The OSMF guideline treats datasets as independent when, per data type and region, the data is all OSM or all non-OSM: https://osmfoundation.org/wiki/Licence/Community_Guidelines/Collective_Database_Guideline_Guideline . Merging OSM and Overture shop names into one table would most likely make that table ODbL. That is allowed in a public repository, but the file must be offered under ODbL.
7. **Updates:** daily extracts.
8. **Statement relevance:** clean names; good hand-checked types.
9. **Verdict:** the best independent **test set**. Adopt as a separate ODbL file if wanted.

**Coverage test, municipality of Utrecht.** 2,995 named OSM shops, food places and pharmacies were looked up in Overture (all confidences):

| | OSM names | Exact match, same town | Exact or one name inside the other |
|---|---|---|---|
| Independents | 2,236 | 996 (45%) | 1,621 (72%) |
| Chains | 759 | 502 (66%) | 652 (86%) |

The last column is generous (an upper bound). Nationally, 50,237 of 135,415 OSM names match exactly at confidence ≥ 0.6, so OSM would add up to 85,178 names; many are spelling variants.

### 4.3 All The Places
Link: https://www.alltheplaces.xyz/ ; run index https://data.alltheplaces.xyz/runs/latest.json

1. **Access:** no account. Run 2026-12-26: 6,466 spiders, 51,783,419 lines, zip 4.04 GB. I used only its statistics files (10 MB).
2. **Contents (counted):** brands and locations per country, below. Fields follow OSM tags with brand and Wikidata id.
3. **Origin:** real, scraped from brands' own sites.
4. **Geography:**

| | Brands with a Wikidata id | Locations |
|---|---|---|
| NL | 446 | 46,288 |
| BE | 432 | 34,515 |
| DE | 585 | 236,541 |
| TR | 241 | 106,133 |

   NL examples: Albert Heijn 978, Jumbo 754, HEMA 570, Primera 545, Zeeman 443, Lidl 441, Action 424. Some entries are not merchants (7,312 Geldmaat cash machines).
5. **Classes:** OSM tags.
6. **Licence:** data CC0, code MIT (documented in the LICENSE file).
7. **Updates:** roughly every two weeks; stable JSON index and a parquet file.
8. **Statement relevance:** clean brands plus branch city and, for some, a store number (store numbers not checked).
9. **Verdict: adopt** for chains missing in NSI and for city lists.

### 4.4 Wikidata

1. **Access:** query service or dumps, no account.
2. **Contents (counted today, NL):** 8,873 items typed directly "business", 500 "enterprise", 163 "public company", 151 "shop", 124 "store chain" (types overlap); 584 chains when subclasses are included. 6,458 items with an industry; 6,223 with a KVK number. Albert Heijn's Dutch aliases: `AH`, `Albert Heijn (supermarkt)`, `Albert Heijn B.V.`
3. **Origin:** real, volunteer-edited.
4. **Geography:** TR about 1,223 items over seven direct business types.
5. **Classes:** free-form. Properties exist for MCC (P4573, only 290 items) and NACE Rev. 2 (P4496, 1,015 items). **No item carries both.**
6. **Licence:** CC0 is my background knowledge; I did not open the licence page.
7. **Updates:** live. Full subclass queries timed out; use NSI's bundled extract or a dump.
8. **Statement relevance:** legal-name aliases help with direct debits; no descriptors.
9. **Verdict: enrich only.** One Dutch app's data file says it replaced a "noisy 265k Wikidata seed" with a curated list (section 7.2).

### 4.5 KVK (Netherlands)
Links: https://www.kvk.nl/producten-bestellen/kvk-handelsregister-open-data-set/ and https://developers.kvk.nl/documentation/open-dataset-basis-bedrijfsgegevens-api

1. **Access:** no account. Zip of 13.1 MB (98.3 MB CSV), dated 2026-12-30.
2. **Contents (counted):** 1,952,791 rows: start date, active flag, insolvency, legal form, first two postcode digits, SBI codes, main activity, member state.
3. **Origin:** real, official.
4. **Coverage:** **only BV and NV**, active and inactive. Sole traders, the typical local shop, are left out.
5. **Classes:** SBI.
6. **Licence:** CC BY 4.0, with a ban on enriching it so that it traces back to a person.
7. **Updates:** every working day.
8. **Statement relevance:** **none: there are no names and no KVK numbers.** This rules it out as a merchant source.
9. **Verdict: skip the file.** The free lookup does help: `https://opendata.kvk.nl/api/v1/hvds/basisbedrijfsgegevens/kvknummer/{number}` returned SBI codes for ING's public number without a key. See section 8.

The full register is not open. KVK says a public website that republishes register data for general use falls outside the register's purpose: https://www.kvk.nl/kvk-data/waar-mag-je-gegevens-uit-het-handelsregister-wel-niet-voor-gebruiken/

### 4.6 Better Dutch registers than KVK (not in the ticket)
- **RDW Erkende Bedrijven**, https://opendata.rdw.nl/resource/5k74-3jha.json : 30,697 companies (counted) with legal name, **shop-front name** and address. Example: company `Boek- en Kantoorboekhandel Friso`, front `Bruna Grou`. Licence shown: Public Domain. Open API, no key. As the example shows, not every entry is a garage: some are plate or registration desks, so join the recognition type first.
- **LRK childcare**, https://www.landelijkregisterkinderopvang.nl/opendata/export_opendata_lrk.csv : 30,861 rows, 11.9 MB (counted); CC0 per data.overheid.nl. Use only types KDV and BSO: 18,003 rows, 14,862 names, 2,955 owners. It has the owner's KVK number. The 12,504 VGO rows are childminders: leave them out.

### 4.7 Belgium, Germany, Türkiye
- **Belgium, KBO open data** (https://kbopub.economie.fgov.be/kbo-open-data): free files on all active entities, but **an account is required** (documented). The official information page showed me a captcha, so files, schedule and licence were not read. Old third-party posts say reuse may be limited to the purpose given at registration and call the licence incompatible with OSM. The separate full file is free for non-commercial reuse after a signed agreement (search excerpts). Overture covers Belgium well enough to start.
- **Germany, OffeneRegister** (https://offeneregister.de/): CC BY 4.0, JSON about 250 MB, SQLite about 740 MB. Its page mentions seat, legal form and representatives, no industry code. Data runs to the end of 2018 per OpenSanctions (search excerpt). It contains people's names. Skip.
- **Türkiye:** I found no free bulk company register. MERSİS and the trade gazette are lookup services (search excerpts). Use Overture, NSI and All The Places.

### 4.8 Foursquare OS Places
Links: https://huggingface.co/datasets/foursquare/fsq-os-places and https://docs.foursquare.com/data-products/docs/access-fsq-os-places

Apache-2.0. **Now gated**: a Hugging Face agreement, or a portal account with a token. Newest path shown: 2026-12-17. "100M+ places" is Foursquare's marketing figure (search excerpt). Country counts not available without access. Overture includes 43,495 Foursquare NL records and 146,497 for TR. **Verdict: skip**: an account in the pipeline for little visible gain.

### 4.9 GLEIF (LEI)
API: https://api.gleif.org/api/v1/lei-records . Counted today, all statuses: NL 204,797; DE 263,174; BE 71,609; TR 11,290. Gives legal name, former names and national registry number; searching ING's KVK number returned `ING BANK N.V.` No industry code. Mostly companies with financial dealings, not shops. **Optional**, for legal names on direct debits. Licence not opened.

---

## 5. Classification systems

| System | Machine-readable source | Size | Licence |
|---|---|---|---|
| MCC (ISO 18245) | https://github.com/greggles/mcc-codes (last push 2024-08-16) | 981 codes (counted) | Unlicense |
| MCC with ISO and Stripe names | https://github.com/jleclanche/python-iso18245 | not counted | MIT |
| MCC in 27 groups | https://github.com/KitKeen/MccTaxonomy | about 900 (search excerpt) | MIT |
| SBI 2025, NL and EN | [CBS Excel, version 2026](https://www.cbs.nl/-/media/cbs/onze-diensten/methoden/classificaties/documents/2025/sbi2025-structuur-versie-2026-code-zonder-puntjes-nl-en-en.xlsx) | 1,955 sheet rows (counted) | CC BY 4.0 |
| SBI 2008 to SBI 2025 | [CBS Excel v2.0](https://www.cbs.nl/-/media/cbs/onze-diensten/methoden/classificaties/documents/2026/schakelschema-sbi2008sbi2025-v20.xlsx), reverse table also there | 1,565 sheet rows (counted) | CC BY 4.0 |
| NACE Rev. 2 to 2.1 | [Eurostat, via ShowVoc](https://ec.europa.eu/eurostat/web/nace/correspondence-tables) | not opened | Eurostat: CC BY 4.0 for editorial content; metadata reusable with credit |
| Overture taxonomy | in the data; [old-to-new mapping in a Google Sheet](https://docs.overturemaps.org/guides/places/taxonomy/) | about 2,300, about 280 basic | not stated separately |
| OSM tags | in the data | 582 `shop` values in NL | ODbL for the data |

- The ISO 18245 text itself is a paid standard; the open lists derive from US government tables.
- **MCC is rarely visible in PSD2 data.** Treat it as an optional signal, not a key. (General knowledge, not checked per bank.)
- CBS introduces SBI 2025 step by step from 2026, next to SBI 2008. The KVK file still mixed 4 and 5-digit codes in the rows I saw. The first four SBI levels follow NACE with few exceptions (search excerpt, CBS).
- CBS licence: https://www.cbs.nl/nl-nl/over-ons/website/copyright . Eurostat: https://ec.europa.eu/eurostat/help/copyright-notice

**Published mappings between systems**
- MCC to NACE: **none found.**
- OSM to NACE: only fragments, such as https://wiki.openstreetmap.org/wiki/EA:NACE_Rev2_56_10 (four food tags). There are fuller OSM wiki tables for the US NAICS system (search excerpt).
- Overture to OSM: the wiki attempt covers Overture's *old* categories. No mapping to the new ones as of May 2026: https://wiki.openstreetmap.org/wiki/Overture_Categories
- Wikidata: no bridge (290 MCC items, 1,015 NACE items, none with both).

**Advice:** do not build a universal crosswalk. Map each source's type list straight to munni's tree: 276 Overture basic categories and 110 NSI types first. Add specific taxonomy values only where the basic one is too coarse (`shopping`, `professional_service`).

---

## 6. Bank descriptor formats

### 6.1 What the providers and consumer bodies publish
- **Consumentenbond:** a statement may show Mollie, Adyen, Buckaroo, MultiSafepay, Pay.nl or Stripe instead of the shop; `CM*` or `CM*PinDirect` for hired terminals; and legal names nobody recognises. https://www.consumentenbond.nl/betaalrekening/onduidelijke-afschriften
- **Mollie:** for iDEAL, the trade name, then "via Mollie", then the description, cut off by the bank's limit; refunds as "STG Mollie Payments" (search excerpt of https://help.mollie.com/hc/en-us/articles/360005449393 ; the page gave 403).
- **Stripe:** iDEAL description up to 35 characters, statement descriptor up to 22 (search excerpt, https://docs.stripe.com/payments/ideal ).
- **Adyen:** only says its name can appear. https://www.adyen.com/payment-lookup
- **SumUp:** the merchant edits the billing descriptor and banks may shorten it (search excerpt). No official source for the exact `SumUp *` form.
- **iDEAL is now "iDEAL | Wero"** in provider documentation, so rules must accept both names.

No official Dutch specification of descriptors was found. The code below is the best evidence.

### 6.2 Open-source code that cleans Dutch strings

| Project | What it handles | Licence |
|---|---|---|
| [H1D/dopo `clean.js`](https://github.com/H1D/dopo/blob/HEAD/public/lib/clean.js) | ABN AMRO `BEA, Apple Pay <shop>,PAS123 NR:…, dd.mm.yy/hh:mm CITY, Land: FIN`; prefixes; "via Stichting Mollie Payments"; "Stichting Pay.nl - Pay.nl inzake …"; IBAN and reference tails | MIT |
| [Elian0213/fibbers-bridge `merchants.py`](https://github.com/Elian0213/fibbers-bridge/blob/HEAD/custom_components/fibbers_bridge/finance/merchants.py) | Prefixes `bck, ccv, sumup, zettle, sns, ideal, pay.nl, mollie, stripe, adyen, buckaroo, multisafepay, worldline, cm.com`; payment requests via Tikkie, bunq, Rabo; city, country, legal-form tails | MIT |
| [wesselt/bunq2ynab `payee.py`](https://github.com/wesselt/bunq2ynab/blob/HEAD/lib/payee.py) | bunq `<merchant> <CITY>, NL`; generic rule "2 to 9 characters then `*`"; terminal codes such as `HEMA EV0027` | Custom text, not read in full |
| [alinalihassan/Guilders `enrich-transaction.ts`](https://github.com/alinalihassan/Guilders/blob/HEAD/apps/api/src/lib/enrich-transaction.ts) | Keeps "PayPal (Europe)" apart from "PayPal *Shop"; "via ING betaalverzoek", "via Rabo Smart Pay" | MIT |
| [Actual Budget bank adapters](https://github.com/actualbudget/actual/tree/master/packages/sync-server/src/app-gocardless/banks) | Per bank: ABN AMRO (`…*NAME,PAS123`), Belfius, KBC, ING DE, Revolut and others. **No Rabobank, ING NL or bunq file found** | MIT |
| [ofxstatement-dutch](https://github.com/gpaulissen/ofxstatement-dutch) | CSV layouts for ING, KNAB, ASN, ICS cards, DEGIRO | No licence detected |
| [bank2ynab](https://github.com/bank2ynab/bank2ynab) | Column layouts, not merchant cleaning | MIT |
| [smart_importer](https://github.com/beancount/smart_importer) (Beancount) | Learns from the user's own history; no merchant data (general knowledge) | MIT |
| Firefly III and its data importer | User-written rules; I found no shipped merchant list | AGPL-3.0 |

GnuCash importers were not examined.

### 6.3 Cleaning rules supported by at least two sources
1. Unwrap the ABN AMRO `BEA, …,PASnnn` form first. The shop sits between the wallet marker and `,PAS`.
2. Drop wallet markers: `Apple Pay`, `Google Pay`, `Betaalpas`, `Contactloos`.
3. Drop processor prefixes: `BCK*`, `CCV*`, `SumUp *`, `Zettle_*`, `PAY.nl*`, `MSP*`, `CM*`, `PAYPAL *`, `SQ *`. Keep the processor as a separate fact.
4. For "X via Y" with Y a known processor, keep X.
5. A payment request ("via Tikkie", "Rabo Betaalverzoek", "ING betaalverzoek") is a **person**: never look it up as a merchant.
6. Drop trailing country, then city, then terminal or store number, then legal form.
7. If nothing is left but the processor, read the description field.
8. If a rule empties the name, keep the earlier value.

A place-name list is needed for step 6. OSM, Overture or All The Places localities supply it.

---

## 7. Existing open categorizers

### 7.1 At scale
None found with Dutch data at scale. The largest open merchant-to-category file is merchant-studio (2,912 merchants, no Dutch ones).

### 7.2 Dutch ones (all small, all hand-made)

| Project | Size (counted) | Licence | Use |
|---|---|---|---|
| [meetbalance-app/balance `curated_merchants.json`](https://github.com/meetbalance-app/balance/blob/HEAD/backend/app/data/curated_merchants.json) | 1,775 list entries in 25 lists; Dutch plus global | **AGPL-3.0** | Reference for gaps; copying brings AGPL duties |
| [HermanWDidden/PoenPlanner-config `NL.json`](https://github.com/HermanWDidden/PoenPlanner-config/blob/HEAD/MerchantDatabase/NL.json) | 232 patterns, 207 merchants, 16 categories; real aliases such as `DIRK VD BROEK` | **No licence** | Do not copy |
| [flavorplus/huishoudfinancien-nl](https://github.com/flavorplus/huishoudfinancien-nl/blob/HEAD/scripts/categorize.py) | about 55 rules, each a long pattern; strong on insurers, energy, water, municipal taxes | MIT | **Good starting list for direct debits** |
| [tubby1981/SaldoBoek](https://github.com/tubby1981/SaldoBoek/blob/HEAD/saldoboek/config/categorization_rules.yaml) | 183 lines | MIT | Minor |
| [roanh47/Roans-Banking-Dashboard](https://github.com/roanh47/Roans-Banking-Dashboard) | 344-line rule file | Custom, not read | Reference |
| [hansij66/csv2qif](https://github.com/hansij66/csv2qif) | 127-line example rules | GPL-3.0 | Reference |

What they show: directories miss insurers, energy suppliers, water companies, landlords, tax offices and subscriptions. These are a large part of a household's money and **need a hand-made list of a few hundred names**.

---

## 8. SEPA creditor identifiers and IBANs

- **No public list mapping creditor ids to companies was found.** Stripe says banks hold such records and they are not public.
- **But a Dutch creditor id contains the KVK number.** Format `NLkkZZZxxxxxxxxssss`, 19 characters; positions 8 to 15 are the KVK number: https://stripe.com/nl/resources/more/incassant-id
- So a direct debit can be resolved as: creditor id → KVK number → SBI code through KVK's free open endpoint (BV and NV only). GLEIF or Wikidata may give the legal name. I tested the KVK and GLEIF steps with ING's public number; both answered. I did not test a real creditor id.
- That lookup is online and tells KVK which company is being asked about. For an offline-first app, resolve known numbers **in the build pipeline** and ship the table.
- **IBANs:** no public company-to-IBAN list found. ABN AMRO names two Tikkie clearing accounts on its own page (search excerpt; the page did not load).
- **Never treat a provider's IBAN as a merchant.** Mollie, Adyen, Tikkie and others collect for many shops through one account. One Firefly user documents tickets, Google and Temu all becoming "Booking.com" that way: https://github.com/LarsvanDartel/nix-config/blob/HEAD/docs/src/notes/firefly-classify.md
- A household's own history of IBAN or creditor id to category is safe and precise, and stays on the device.

---

## 9. Size estimate

Measured as sorted text of normalised name plus category. An app index will be larger, so allow two to three times these sizes (my estimate).

| Part | Merchants or names | Raw | gzip | xz |
|---|---|---|---|---|
| NSI brands for NL, BE, DE, TR, worldwide | 3,219 entries, 1,133 extra match names | 0.18 MB | 0.05 MB | – |
| Overture NL, consumer types, ≥ 0.6 | 379,924 | 15.0 MB | 3.3 MB | 2.5 MB |
| Overture NL, all types, ≥ 0.6 | 560,646 | 22.4 MB | 5.0 MB | 3.8 MB |
| Overture BE, consumer types | 264,236 | 9.9 MB | 2.2 MB | 1.7 MB |
| Overture TR, consumer types | 785,316 | 30.7 MB | 6.7 MB | 4.9 MB |
| **NL + BE + TR consumer, merged** | **1,425,401** | **55.4 MB** | **12.3 MB** | **9.2 MB** |
| OSM NL (ODbL file) | 143,354 name and tag pairs | 4.7 MB | 1.1 MB | – |

- Germany was not measured. Scaled by place count it would add very roughly 2 to 3 million names and 15 to 25 MB gzip.
- Aliases: public data gives about one per brand. The useful statement aliases must be written or learned: expect 1,500 to 3,000 for the top 500 Dutch merchants (my estimate).

**Suggested packaging**
1. **Core, always shipped (under about 0.5 MB):** NSI, All The Places chains, processor rules, Dutch keywords, hand-made direct-debit names.
2. **Country pack, downloaded on demand:** NL about 3.3 MB gzip; BE and TR as separate packs.
3. Many of these names are never seen by one household. Names that contain a clear type word (`kapsalon`, `tandarts`) can be left out, because the keyword rule already answers them.

---

## 10. Chains versus independents

**Chains:** NSI plus All The Places. NL has 501 NSI brand entries (456 names) and 446 All The Places brands; the overlap was not computed.

**Long tail:** **Overture is the best Dutch source with a usable type code**: about 380,000 distinct consumer-facing names at confidence ≥ 0.6, 3.3 MB gzip.

| Source | Independents in NL | Type code | Weakness |
|---|---|---|---|
| Overture | about 380,000 consumer names | 276 basic, 1,744 detailed | Junk, duplicates, wrong types for some trades |
| OSM | 129,093 names without a brand tag | OSM tags, hand-checked | Fewer names; ODbL |
| KVK open data | none usable | SBI | No names; BV and NV only |
| RDW, LRK | about 30,000 and 15,000 | Implied by the register | One sector each |

Layered order for a match: user's own rule → chain alias → Dutch keyword in the name → directory name → "Other". The keyword goes before the directory because of the bakkerij and slagerij result in 4.1.

A directory match should also need a second signal, such as the same city, or a name of two or more words. With hundreds of thousands of names, short ones ("Maestro", "Jasmijn") will collide with people and unrelated firms.

---

## 11. Method notes
- Overture was read with a pure-JavaScript parquet reader unpacked in the scratch folder. Nothing was installed.
- Country is taken from the first address of a place; places without a country are not counted.
- Names were normalised: lower case, accents and punctuation removed.

## 12. Not verified
- mitulshah: the data itself (gated); its 1.4M unique claim and the external share.
- MoneyData: the xlsx (bot check), its categories, distinct descriptions, bank and country.
- Wells Fargo: contest page and data terms (HTTP 530); the "synthetic" statement is from a search excerpt.
- TabFormer: archive size, number of merchants; integer names are from an issue excerpt.
- KBO: file list, schedule, licence text (captcha and account).
- Foursquare: row and country counts, schema.
- OffeneRegister: company count, date, whether an industry code exists in the files.
- Licence pages of Wikidata, GLEIF and Overture's taxonomy.
- NACE Rev. 2 to 2.1 table: not opened, format unknown.
- Overture retention period: only observed that two releases were present.
- Mollie, Stripe, SumUp and ABN AMRO Tikkie statement details: search excerpts only.
- No official source for `BCK*` and `CCV*`; they are confirmed only by several independent code projects.
- Rabobank and ING NL field-level PSD2 formats: no public description found.
- Licence texts of bunq2ynab, Roans-Banking-Dashboard and ofxstatement-dutch.
- Whether All The Places' NL records carry store numbers.
- German place count: a sample estimate, not a count.
