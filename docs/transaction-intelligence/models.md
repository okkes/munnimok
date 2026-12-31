# On-device and online models for categorizing bank transactions

Part of the [transaction intelligence assessment](README.md).

Date of research: 2026-12-31. Nothing was run or benchmarked; no model was downloaded.

How to read the evidence:
- **[file]** = read directly from the Hugging Face file listing, the npm registry, package source or the repository.
- No mark = read on the linked page (mostly through a page reader that summarizes, so re-check a number before it carries a decision).
- **[S]** = seen only in a search-result summary; the page itself was not opened.
- **[calc]** = my arithmetic. **Judgement** = my opinion.

## Summary

**Verdict.** The job can be done offline with small, self-hosted models. No source found measures short Dutch consumer transactions for unseen merchants, so the choice must come from munni's own benchmark. The published evidence supports this order: merchant knowledge, then a small trained classifier, then embeddings, with a calibrated fallback to "Other". It does not support a generative model on a phone as the main route.

### Ladder, smallest to largest

| Step | What | Size on disk | Runs where | What it adds |
|---|---|---|---|---|
| 0 | Merchant knowledge, keywords, own history (partly present today) | not measured | everywhere | Known merchants; nothing for unknown ones |
| 1 | Character n-gram linear classifier, plain TypeScript | about 1.3 MB (65k hashed features x 20 main categories, int8) to 5 MB (x 80 subcategories) [calc] | everywhere, no runtime, no WASM | Word parts such as "fietsen", "tandarts", "verzekering"; can keep learning on the device |
| 2 | Static embeddings (Model2Vec) with a cut vocabulary | about 13 MB for 50k tokens x 256 dims, int8 [calc]; uncut multilingual model 512 MB fp32 [file] | everywhere, lookup and average, no neural runtime | Some meaning across languages; custom categories by similarity |
| 3 | Small transformer encoder, vocabulary cut to nl/en/tr | about 41 MB int8 + 3.5 MB tokenizer [calc from 40.8M parameters], plus a 15-29 MB runtime file | browser and WebView by WASM; native optional | Best expected understanding of unseen descriptions per MB |
| 4 | Full multilingual encoder (e5-small, granite-97m-r2) | 98-118 MB int8 + 17-25 MB tokenizer [file] | desktop, recent phones | Full language coverage; quality reference |
| 5 | EmbeddingGemma 2, text part | 157-175 MB q4 ONNX, 165 MB LiteRT [file] | desktop WebGPU, recent phones natively | Larger pack; 26-42 ms on CPU of 2026 flagship phones |
| 6 | Small generative model (270M-1B) | 273-860 MB quantized [file] | desktop with WebGPU, top phones | Not shown to beat a trained small encoder here |
| 7 | OS-provided AI (Apple, Gemini Nano) | 0 in the app | recent, eligible devices only | Optional extra; never the base |

### Which OS- or browser-provided AI is provably on-device only?

"Inference is local" and "makes zero requests" are different claims. Only a network capture on the device proves the second one.

| Capability | Inference local? | Cloud fallback? | Other network traffic | Strict offline mode |
|---|---|---|---|---|
| Apple `SystemLanguageModel` (iOS 26+) | Yes, documented "works offline" | Not by itself. Private Cloud Compute is a separate class, needs iOS 27 and a managed entitlement | The OS fetches the model, not the app | **Allowed**, if code only ever constructs `SystemLanguageModel` and the entitlement is absent |
| Apple Create ML `MLTextClassifier` / `NLModel` with own model | Local framework (iOS 15+) | None documented | None documented for an own bundled model | **Allowed** in principle; capture to confirm |
| Apple `NLContextualEmbedding` (iOS 17+) | Local | None documented | `requestAssets` downloads assets | Only when `hasAvailableAssets` is already true; never call `requestAssets` |
| Android ML Kit GenAI / Gemini Nano (Prompt, Embeddings, Decisions) | Yes, documented | Not in ML Kit itself | **ML Kit sends usage metrics to Google and may contact Google servers**; no off switch found; model may need a download | **Not allowed** as documented |
| Firebase AI Logic hybrid | Depends on mode | **Yes**, unless `ONLY_ON_DEVICE` | Cloud SDK | **Not allowed** |
| Chrome Prompt API (Gemini Nano) | Yes: "No data is sent to Google or any third party when using the model" | None documented | First `create()` triggers a model download | Only if `availability()` already says `available`; desktop only, no Dutch or Turkish |
| Edge Prompt API (Aion Instruct) | Microsoft says input never leaves the device [S] | Only if the site builds it | First use triggers a download | Same rule; origin trial; languages not verified |
| **Own model + own runtime files** | Yes | None | None if configured as in section 4 | **The only route the app fully controls** |

### Recommended shortlist to benchmark (five)

1. **Character n-gram TF-IDF + logistic regression**, written in TypeScript. Baseline every other candidate must beat; also the best fit for learning on the device.
2. **`clips/e5-small-trm-nl`** (MIT, 41M parameters) with a trained head, beside its parent `multilingual-e5-small`. It scores above the parent on Dutch classification (58.2 against 56.3) at a third of the size. Its vocabulary was cut for Dutch, so test Turkish; if it fails, make a nl+en+tr cut of the parent.
3. **`minishlab/potion-multilingual-128M`** (MIT), vocabulary cut and int8, with a logistic-regression head. On 26 English datasets this method scored 76.3 F1 against 77.1 for a fully fine-tuned MiniLM.
4. **`ibm-granite/granite-embedding-97m-multilingual-r2`** (Apache-2.0, Dutch and Turkish named, ONNX exists). Current small multilingual model; tells how much is lost by cutting.
5. **EmbeddingGemma 2, text part** (Apache-2.0). The candidate for an optional larger pack.

Use Claude as the online reference and the current keyword predictor as the floor. Leave OS-provided AI and generative models out of the first round.

### Four facts that change the build

- **Today's content policy blocks WebAssembly.** `script-src 'self'` has no `'wasm-unsafe-eval'`, on the web and in the shells. Steps 1 and 2 avoid this completely.
- **Transformers.js fetches its runtime from jsDelivr by default**, even when remote models are off. `wasmPaths` must be set explicitly.
- **iOS 26 has reported memory failures with ONNX Runtime Web.** WebKit fixed a related bug around iOS 26.5; the ONNX issue was closed without a confirmed fix. Test on real iPhones before choosing step 3 or higher.
- **The three models named in the ticket are not usable directly**: English, North American, and trained on synthetic data.

---

## Platform as it is

Read in the repository at `a6c5cac31` [file]:

- `apps/web`: React 19.2, Vite 8.1, TypeScript 7, `vite-plugin-pwa` 1.3 with `injectManifest`. No machine-learning dependency.
- Precache (`apps/web/vite.config.ts`): patterns `js, css, html, ico, png, svg, json, woff2, jpg`; largest file 4 MiB. `.wasm`, `.onnx` and `.bin` are therefore **not** precached, and every model or runtime file above 4 MiB would be refused. A model pack needs its own cache and its own install step, not a wider precache.
- The native shells register no service worker (`apps/web/src/app/pwa.ts` returns early); they serve the bundled files.
- `apps/native`: Capacitor 8.4 (Capacitor 9 is out: 9.2.1 on npm), Android minSdk 24, compile/target 36; iOS deployment target 15.0, CocoaPods. Plugins: community SQLite, app, browser, camera, filesystem, haptics, keyboard, preferences, push-notifications, share, status-bar, Capgo biometric.
- Content policy: web `deploy/nginx/security-headers.conf` and native `apps/web/src/app/contentPolicy.ts` both give `script-src` without `'wasm-unsafe-eval'`. `worker-src` allows `blob:`. The nginx file has `connect-src *` as its starting value; a test shows it is rewritten per deployment.
- The nginx headers contain no COOP/COEP, so the page is not cross-origin isolated and WASM runs on one thread.
- `apps/web/src/domain/predictCategory.ts` already predicts on the device: merchant memory first, then keyword substring rules filtered by money direction, Dutch sets only. That is the floor for the benchmark.

## 1. Classical models

### What sources report

| Source | Data | Result |
|---|---|---|
| [SME transactions, arXiv 2508.05425](https://arxiv.org/html/2508.05425v1) (2025) | UK, 11 classes, a held-out company | TF-IDF + logistic regression 47.6%, TF-IDF + random forest 50.0%, zero-shot GPT-4o 60.4%, tuned and calibrated FinBERT 73.4% |
| [Hierarchical classification, arXiv 2312.07730](https://arxiv.org/html/2312.07730v1) (2023) | Brazil, about 152k card and 152k account rows, 15 main / 82 sub | Merchant name + activity text: TF-IDF + random forest 81.0 / 67.5 F1 (main/sub), transformer 92.5 / 82.4. **Merchant name only: transformer 56.8-59.1 F1 on main categories** |
| [Model2Vec results](https://github.com/MinishLab/model2vec/blob/main/results/README.md) | 26 general datasets, weighted F1 | TF-IDF 72.9, fastText 68.9, Model2Vec + logistic regression 76.3, SetFit 74.7, full MiniLM fine-tune 77.1 |
| [Goldman, VU Amsterdam thesis](https://vu-business-analytics.github.io/internship-office/reports/report-goldman.pdf) (2024) | Short financial texts from ledger accounts in a Dutch firm, four datasets | Logistic regression / SVM / BERTje / BERT: 85.9 / 86.0 / 87.2 / 87.8%; 82.8 / 82.7 / 82.2 / 83.6%; 80.2 / 80.8 / 78.4 / 80.0%; 69.7 / 69.0 / 72.2 / 70.0% |
| [Weak supervision, arXiv 2305.18430](https://arxiv.org/abs/2305.18430v2) (2023) | US, Plaid data | fastText vectors trained on transaction text beat general English vectors [S] |

Reading: with text of this kind, linear models sit close to BERT when there is enough labelled data (the Dutch-firm thesis), and fall well behind across unseen companies (the UK study). The merchant name alone often does not hold the answer. That ceiling applies to every model below.

### Size and running without a runtime

- A linear model is one weight table. Hash character 2-5-grams into 65,536 buckets: 20 main categories = 1.3 MB int8; 80 subcategories = 5.2 MB; pruning zeros reduces both [calc]. Scoring is a few hundred lookups and additions per text.
- fastText models compress strongly: its language model went from about 350 MB to [under 1 MB](https://fasttext.cc/blog/2017/10/02/blog-post.html) (old page, 2017; accuracy loss not stated in text).

### Training on the device

It is possible and simple. Naive Bayes updates counts. Logistic regression takes one gradient step per confirmed filing. **Judgement:** keep the shipped global weights read-only and learn a small personal layer beside them, rebuilt from confirmed filings. A correction can then be undone, and devices agree after sync. Unconfirmed suggestions never enter it.

| Library [file, npm] | Version, last change | Licence | Unpacked | Note |
|---|---|---|---|---|
| `natural` | 8.2.6, 2026-10 | MIT | 13.8 MB | Bayes and logistic regression; heavy for this use |
| `bayes` | 1.0.0, 2022 | licence field empty | 18 KB | Naive Bayes only |
| `classificator` | 1.0.1, 2026-03 | MIT | 113 KB | Naive Bayes |
| `wink-naive-bayes-text-classifier` | 2.2.1, 2022 | MIT | 258 KB | Naive Bayes |
| `ml-logistic-regression` | 2.0.0, 2022 | MIT | 14 KB | Batch training |
| `fasttext.wasm.js` | 1.0.0, 2024 | MIT | 3.4 MB | WASM, so needs the policy change |
| `@tensorflow/tfjs-layers` | 4.22.0, 2025-01 | Apache-2.0 and MIT | 31 MB | Far too large for a linear model |

**Judgement:** write it (roughly 150 lines) instead of adding a dependency. Most of these are old, and hashing plus normalization must match the offline training script exactly.

## 2. Embedding models

Sizes are from the hub listings [file]. All listed ONNX files use the Transformers.js folder layout unless noted.

| Model | Licence | nl / tr | Params | Dims | fp32 | int8 | q4 / q4f16 | Tokenizer |
|---|---|---|---|---|---|---|---|---|
| `intfloat/multilingual-e5-small`, `Xenova/` export | MIT | yes / yes | 118M | 384 | 470 MB | 118 MB | 399 / 205 | 17 MB |
| `paraphrase-multilingual-MiniLM-L12-v2`, `Xenova/` export | Apache-2.0 | yes / yes | 118M | 384 | 470 | 118 | 399 / 205 | 17 |
| `clips/e5-small-trm` and `-trm-nl` | MIT | Dutch | 40.8M | 384 | 163 / 82 (fp16) | no ONNX in the repo; about 41 [calc] | - | 3.5 |
| `granite-embedding-97m-multilingual-r2`, `onnx-community/` export | Apache-2.0 | yes / yes | 97M | 384 | 390 | 98 | 295 / 155 | 25 |
| `granite-embedding-107m-multilingual` | Apache-2.0 | yes / not tagged | 107M | 384 (not verified) | 428 | - | - | 9 |
| `embeddinggemma-300m-ONNX` | Gemma terms | not checked per language | about 300M | 768 | 1235 | 309 | 197 / 175 | 20 |
| `embeddinggemma-2-ONNX`, text file only | Apache-2.0 | "100+ languages" | 270M text part | 768, cut to 512/256/128 | 1084 | 314 | 174 / 157 | 32 |
| `snowflake-arctic-embed-m-v2.0` | Apache-2.0 | yes / yes | 305M | not checked | 1226 | 311 | 844 / 451 | 17 |
| `snowflake-arctic-embed-xs` / `-s` | Apache-2.0 on `-s` | **English** | 23M / 33M | - | 90 / 133 | 23 / 34 | 55 / 61 | 0.7 |
| `bge-small-en-v1.5` | not on the export | **English only** | about 33M | 384 (not verified) | 133 | 34 | 62 / 36 | 0.7 |
| `potion-multilingual-128M` (static) | MIT | yes / yes | 128M | 256 | 512 | third-party int8 copies exist | - | 19 |
| `potion-base-8M` / `-2M` (static) | MIT | English | 7.6M / 1.9M | - | 30 / 7.6 | - | - | 0.7 |
| `static-similarity-mrl-multilingual-v1` (static) | Apache-2.0 | yes / yes | about 108M [calc] | - | 434 | 108 | - | 2.6 |

Two size traps:
- For e5-small, **q4 is larger than int8** (399 against 118 MB). Most of the model is the word table, which the q4 export leaves unquantized. Use int8.
- That same word table (250k tokens) is why cutting the vocabulary works so well.

### Quality for Dutch

From the [MTEB-NL paper](https://arxiv.org/html/2509.12340v1) (ACL Findings 2026 [S]) and the [e5-small-trm-nl card](https://huggingface.co/clips/e5-small-trm-nl), classification column:

| Model | Dutch classification |
|---|---|
| e5-small-trm-nl (41M) | **58.2** |
| multilingual-e5-small (118M) | 56.3 |
| e5-small-trm (41M) | 56.3 [S] |
| paraphrase-multilingual-MiniLM-L12-v2 | 55.0 |
| arctic-embed-m-v2.0 (305M) | 54.4 |
| granite-107m-multilingual | 53.9 |
| static-similarity-mrl-multilingual | 49.4 |

- The paper cut the vocabulary from about 250K to 50K tokens, making the small model about 66% smaller. The plain cut lost nothing on this column.
- These are general Dutch tasks, not bank text. Sources disagree on how many datasets the column averages (3 or 12), so small gaps mean little.
- [granite-97m-r2](https://huggingface.co/ibm-granite/granite-embedding-97m-multilingual-r2) reports 59.6 against 50.9 for e5-small on multilingual **retrieval**. No classification figure was found.
- [EmbeddingGemma 2](https://huggingface.co/google/embeddinggemma-2) scores 61.36 on multilingual MTEB against 61.15 for version 1; 57.89 when cut to 128 dims. It has a set prompt for classification.
- [potion-multilingual](https://github.com/MinishLab/model2vec/blob/main/results/README.md) scores 52.3 on multilingual classification against 54.6 for LaBSE.

### Speed

| Source | Setup | Result |
|---|---|---|
| [EmbeddingGemma 2 text, LiteRT](https://huggingface.co/litert-community/embeddinggemma-2-text-270m-litert-lm) | 128 tokens | Galaxy S26 Ultra CPU 27 ms (334 MB memory); iPhone 18 Pro CPU 42 ms / GPU 12 ms (about 85 MB); Pixel 11 Pro TPU 8 ms; browser on MacBook M5 GPU 22 ms |
| [WebGPU embedding benchmark](https://huggingface.co/spaces/Xenova/webgpu-embedding-benchmark/discussions/4) [S], 2024 | all-MiniLM-L6, **512 tokens**, desktop Chrome | WASM 355-532 ms, WebGPU 15-50 ms |
| [Model2Vec](https://github.com/MinishLab/model2vec/blob/main/results/README.md) | texts per second, one machine | Model2Vec + logistic regression 32,869; SetFit 1,010; MiniLM 274 |

No source gives browser times on a mid-range phone, or for 16-32 tokens. The flagship figures must not be read as typical.

## 3. The three models named in the ticket

All exist.

| | `maaz-zaidi/transaction-classifier-minilm` | `maaz-zaidi/transaction-classifier-setfit` | `DoDataThings/distilbert-us-transaction-classifier-v2` |
|---|---|---|---|
| Base | all-MiniLM-L6-v2 (English) | same | distilbert-base-uncased (English) |
| Training data | 8,000 rows from the gated `mitulshah/transaction-categorization`; card calls it synthetic | same source; real/synthetic not stated | 68,000 **synthetic** US rows, 4,000 per class |
| Labels | 10, no subcategories | the same 10 | 17, no subcategories |
| Size | 22.7M params, 91 MB, no ONNX [file] | 22.7M, 91 MB, no ONNX [file] | ONNX file 268 MB [file] |
| Licence | Apache-2.0 | Apache-2.0 | Apache-2.0 |
| Own validation | 93.0% | 98.0% | 99.9% (synthetic) |
| Real data | 86.5% weighted, **78.7% model alone**, 505 unique transactions of one Canadian bank | 80.5% weighted, **66.7% model alone**, same set | No real accuracy; 96.1% of about 2,000 real rows got confidence of 0.90 or more, which is **not** accuracy |

Links: [minilm](https://huggingface.co/maaz-zaidi/transaction-classifier-minilm), [setfit](https://huggingface.co/maaz-zaidi/transaction-classifier-setfit), [distilbert](https://huggingface.co/DoDataThings/distilbert-us-transaction-classifier-v2).

**Verdict: none is usable for a Dutch-first app, directly or by fine-tuning.** The base models are English, the label sets have no subcategories, and the formats are North American. Fine-tuning a multilingual base is the same work with a better start. Two lessons are worth keeping:
- Synthetic validation overstates by a wide margin: 98.0% became 66.7% on real rows.
- Rules around the model added 8-14 points.

`oleggat0r/LFM3-1.7B-transaction-categorization` repeats the pattern: [99.0% on held-out synthetic rows](https://huggingface.co/oleggat0r/LFM3-1.7B-transaction-categorization), and its card warns that real accuracy will likely be lower.

## 4. Runtimes per platform

### PWA

**Transformers.js** is at 4.4.0 (28 Dec 2026, Apache-2.0), using `onnxruntime-web` 1.31.1 [file; [releases](https://github.com/huggingface/transformers.js/releases)].

Every file can be self-hosted. Settings needed, from the [env docs](https://huggingface.co/docs/transformers.js/main/en/api/env) and the package source:

```js
env.allowRemoteModels = false;   // default true
env.allowLocalModels  = true;    // default FALSE in a browser
env.localModelPath    = '/models/';
env.backends.onnx.wasm.wasmPaths = { mjs: '/ort/<file>.mjs', wasm: '/ort/<file>.wasm' };
env.fetch = guardedFetch;        // one place to refuse any other origin
```

- **Trap:** [`src/backends/onnx.js`](https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0/src/backends/onnx.js) sets `wasmPaths` to `https://cdn.jsdelivr.net/npm/onnxruntime-web@...` when it is not already set [file]. `allowRemoteModels = false` does not cover this.
- `useWasmCache` (default on) loads the runtime factory from a `blob:` URL. `script-src` here does not allow `blob:`, so set `useWasmCache = false` and test.
- Whether `env.fetch` also covers the runtime files was not verified. The content policy should remain the real barrier.

**Simpler alternative (judgement):** `onnxruntime-web` directly with `@huggingface/tokenizers` 0.3.0 (Apache-2.0, 0.47 MB unpacked). One model needs no pipeline library, and there is no CDN default to switch off.

Runtime files, `onnxruntime-web` 1.31.1, uncompressed [file]:

| File | MB |
|---|---|
| `ort-wasm-simd-threaded.wasm` (CPU) | 14.9 |
| `...jspi.wasm` | 17.9 |
| `...asyncify.wasm` (Transformers.js default) | 28.8 |
| `...jsep.wasm` | 29.5 |
| `ort.wasm.min.mjs` | 0.05 |

A [custom build](https://onnxruntime.ai/docs/tutorials/web/deploy.html) with only the needed operators can shrink this; Microsoft's page on it is marked unfinished.

**Workers and threads.** The [proxy worker](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html) does not work with WebGPU and is not meant for pages with a content policy. Load the library inside munni's own worker instead. Threads need cross-origin isolation, which would affect every external receipt picture and logo; **judgement:** stay single-threaded.

**Content policy.** `'wasm-unsafe-eval'` is required for any WASM route. It works from [Safari 16, Chrome 97, Firefox 102](https://github-wiki-see.page/m/iProov/web/wiki/Content-Security-Policy) [S]. munni supports iOS 15, where it is unknown, so WASM models should be off there. It allows WebAssembly compilation but not JavaScript `eval`.

**WebGPU.**
- Shipping in [Safari 26](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) [S]; Transformers.js enables it there since 4.3.0.
- WKWebView: only a beta-era Apple forum reply says it is on by default in iOS 26 [S]. Not verified on a release.
- Android WebView: listed as shipping in [WebView 146](https://groups.google.com/a/chromium.org/g/blink-dev/c/N3RlLGCOTJ4) for compatibility mode [S].
- WebNN: not verified on any platform.
- For 16-32 tokens on a small encoder, WASM is probably enough; WebGPU adds start-up cost (judgement).

**iOS memory.**
- iOS kills a page on overall memory pressure, not at a fixed limit. Reports range from about 300 MB reliably usable to 1.9 GB [S].
- [onnxruntime #26827](https://github.com/microsoft/onnxruntime/issues/26827): severe CPU and memory problems on Safari 26.2 with the JSEP build. Later comments name 1.29 and 1.30 on iPadOS. Closed without a confirmed fix; some users recovered with 1.20 or the plain WASM build.
- [WebKit 309251](https://bugs.webkit.org/show_bug.cgi?id=309251), a duplicate of "High memory usage in WASM compilation thread": first broken in iOS 26, reported fixed in the iOS 26.5 beta.
- Consequence: on iOS use the plain 14.9 MB build, one session, loaded once, and test on iOS 26 and 27.

**Storage.**

| Where | Quota | Eviction |
|---|---|---|
| [Safari 17+, Home Screen app](https://webkit.org/blog/14403/updates-to-storage-policy/) | 60% of disk per origin | Whole origin at once, least recently used first; `persist()` granted by heuristics |
| Other iOS apps (WKWebView, my reading) | 15% of disk per origin | Same |
| [Chrome](https://web.dev/articles/storage-for-the-web) | 60% of disk per origin | Best-effort data under disk pressure; `persist()` protects |
| Capacitor shell | Files inside the app package | Not subject to browser eviction |

Eviction takes the **whole origin**, so a big model pack shares its fate with the ledger. Call `persist()`, and treat a missing pack as normal: fall back to step 1 and never fetch in offline mode.

### Android

- **ONNX Runtime Mobile:** `onnxruntime-android` 1.32.0; the AAR is 59 MB covering several processor types [file]. The cost per phone after Play splits it was not measured.
- **LiteRT:** successor of TensorFlow Lite, which is in maintenance. `CompiledModel` is the recommended API, with GPU and NPU support ([Google](https://developers.google.com/edge/litert/migration.md)) [S]. One option gets the runtime through Play services; bundle it instead for offline use.
- **MediaPipe LLM Inference:** [maintenance only](https://developers.google.com/edge/mediapipe/solutions/genai/llm_inference/index) on Android and iOS; replaced by LiteRT-LM [S].
- **ML Kit GenAI (Gemini Nano through AICore):**
  - [Inference is local](https://developers.google.com/ml-kit/genai). AICore has [no direct internet access](https://developer.android.com/ai/gemini-nano); model downloads go through Private Compute Services.
  - But the [ML Kit terms](https://developers.google.com/ml-kit/terms) say the APIs "may contact Google servers from time to time" and "also send metrics about the performance and utilization of the APIs in your app to Google". The [disclosure page](https://developers.google.com/ml-kit/android-data-disclosure) includes GenAI and lists app package name, device information and per-installation identifiers. No off switch was found.
  - Needs Android 8 (API 26) or higher; munni is at 24. Unlocked devices are refused. Mostly foreground only, with quotas. Recent flagships only.
  - The core [Prompt API](https://developers.google.com/ml-kit/genai/prompt/android) is generally available; structured output is experimental.
  - **Worth watching:** the [Decisions API](https://developers.google.com/ml-kit/genai/decision/android) (alpha) picks one of 2-26 options and returns probabilities Google calls calibrated. It suits "main category, then subcategory", but needs Gemini Nano 4 and has the same metrics problem.
- **Hybrid:** [Firebase AI Logic](https://developer.android.com/ai/hybrid) can route to the cloud. Do not include that SDK.

### iOS

- **Foundation Models** ([docs](https://developer.apple.com/documentation/FoundationModels/SystemLanguageModel.md)): iOS 26+, iPhone 15 Pro or newer. Guided generation gives typed output.
  - The [Private Cloud Compute article](https://developer.apple.com/documentation/FoundationModels/adding-server-side-intelligence-with-private-cloud-compute.md) lists the on-device model as working offline with a 4-8K context. The cloud model is chosen explicitly through another class.
  - [Dutch and Turkish](https://support.apple.com/en-us/121115) are supported on iOS 27. For iOS 26 this was not confirmed; check `supportsLocale`.
  - An unsupported language throws an error, a real risk for mixed merchant strings. Apple changes the model with OS updates (three versions so far), so results drift.
  - ChatGPT hand-off is not part of the framework pages read; not verified separately.
- **Create ML:** [`MLTextClassifier`](https://developer.apple.com/documentation/CreateML/MLTextClassifier.md) is available on iOS 15+, so a text classifier **can be trained on the phone**. A TypeScript linear model does the same on all three platforms, so there is no reason to use it.
- **Natural Language:** [`NLContextualEmbedding`](https://developer.apple.com/documentation/naturallanguage/nlcontextualembedding.md) needs iOS 17 and may download assets. Apple names 27 languages, 20 of them Latin-script [S]; Dutch and Turkish not confirmed. For [`NLEmbedding`](https://developer.apple.com/documentation/naturallanguage/nlembedding.md) sentence vectors, the page does not list languages.
- **Core ML:** still supported. **Core AI** arrived with iOS 27 as the direction for generative models [S]. On-device updating in Core ML covers neural networks and nearest neighbour [S].
- **ONNX Runtime** through `onnxruntime-objc`; **MLX Swift** is an option for language models [S].

### Bridging from Capacitor

| Plugin [file, npm] | Version, date | Licence | Engines | For munni |
|---|---|---|---|---|
| [`@cantoo/capacitor-onnx`](https://github.com/cantoo-scribe/capacitor-onnx) | 3.4.0, 2026-11 | MIT | Native ONNX Runtime, plus web | Fits: Capacitor 7+, minSdk 24, iOS 14, CocoaPods. **Never downloads**; the app gives a file path. Small user base (621 downloads in 30 days) |
| [`@capacitor/local-llm`](https://capacitorjs.com/docs/v8/apis/local-llm) (official) | 1.0.3 for Capacitor 8, 2.0.0 for 9 | MIT | Apple model, Gemini Nano | minSdk 28; system models only; no structured output documented |
| [`@capgo/capacitor-llm`](https://github.com/Cap-go/capacitor-llm) | 8.2.4 for Capacitor 8, 9.0.2 for 9 | MPL-2.0 | Apple, Gemini Nano, LiteRT-LM, MediaPipe | Can download from any URL; must be fenced |
| `llama-cpp-capacitor` | 0.1.5, 2026-07 | MIT | llama.cpp | Early version, 77 MB package |

**What does going native gain?**
- 20-120 MB encoder: no published side-by-side was found. Native avoids the page memory limit, the content-policy change and the iOS 26 problem, and gets several threads. For 16-32 tokens the web route is probably fast enough. **Judgement:** start with one WASM path everywhere, and add `@cantoo/capacitor-onnx` for iOS only if real iPhones fail.
- Generative model: native is effectively required on phones, for memory reasons.

### Browser built-in AI

- [Chrome Prompt API](https://developer.chrome.com/docs/ai/prompt-api): on the web since Chrome 148, desktop only. Needs 22 GB free disk and more than 4 GB video memory, or 16 GB RAM with 4 cores. Languages: English, Japanese, Spanish, German, French. Not available in workers. JSON Schema output is supported.
- The download starts when the page calls `create()`, so the app triggers it. Chrome can remove the model when free space falls below 10 GB.
- [Edge](https://blogs.windows.com/msedgedev/2026/11/19/hybrid-intelligence-on-the-web-introducing-aion-instruct-and-prompt-api-in-microsoft-edge/): Aion Instruct (2.3B) replaced Phi-4-mini in November 2026. The Prompt API is in origin trial.
- Translator and Language Detector: Chrome desktop 138; Android 161 and 157; not in Android WebView (stated for the detector). Task-specific, not useful for categories.
- **Verdict:** not suitable. No Dutch or Turkish in Chrome, nothing on phones.

## 5. Small generative models

| Model | Licence | Smallest useful ONNX file [file] |
|---|---|---|
| Gemma 3 270M | Gemma terms | 273 MB q4f16, 323 MB q4 |
| SmolLM2 360M | Apache-2.0, English | 273 MB q4f16 |
| LFM2.5 350M | own licence, English tag | 255 MB q4f16 |
| Qwen3 0.6B | not shown on the export | 570 MB q4f16 |
| Qwen3.5 0.8B | Apache-2.0 | about 584 MB q4f16 (decoder + word table) |
| Gemma 3 1B | Gemma terms | 763 MB q4f16 |
| Llama 3.2 1B | Llama 3.2 licence | 1,090 MB q4f16 |

Phi-4-mini, SmolLM3 and Gemma 3n were not checked.

Runtimes [file]: WebLLM 0.2.89 (Apache-2.0), wllama 4.1.0 (MIT, llama.cpp in WASM), Transformers.js with its separate experimental structured-output package, LiteRT-LM, MLX.

What sources say on quality:
- [Industrial text classification, arXiv 2505.16078](https://arxiv.org/html/2505.16078v3): fine-tuned ModernBERT beat **prompted** small language models on two of three datasets (81.0 against 47.1% on academic papers). **Tuned** Llama 3.2 **3B** then beat ModernBERT on all three. ModernBERT is weak outside English, and the texts are long.
- [Fine-tuned small models against zero-shot generative AI, arXiv 2406.08660](https://arxiv.org/pdf/2406.08660): trained encoders win, most of all on specialized tasks [S].
- [JPMorgan, arXiv 2509.25803](https://arxiv.org/html/2509.25803v1): a purpose-built 1.7M-parameter model reached 72.07% against 72.89% for tuned Llama 3 8B on merchant matching, at 95 against 735 ms.
- The tuned [LFM3 1.7B](https://huggingface.co/oleggat0r/LFM3-1.7B-transaction-categorization) takes about 430 ms per transaction on a 16-core CPU; untuned it scored 5.95%.

No source was found showing a model of 1B or less beating a tuned small encoder on short text, and no speed or memory figures for mid-range phones.

**Verdict: not worth it on a phone.** It is 6-20 times larger than a cut encoder, slower, and gives no trustworthy probabilities. On desktop with WebGPU it could be an experiment for strange descriptions, after the shortlist has been measured.

## 6. Zero-shot, few-shot and calibration

**Similarity against category names.** Needs no training data and is the only method that handles a household's **new custom category** at once. No figure for short merchant strings was found. The Brazilian result (57-59 F1 from the name alone, with training) suggests a low ceiling for bare names. Improve it with several example phrases per category in Dutch, English and Turkish, not only the category name.

**NLI zero-shot.** [`Horizon-Labs/multilingual-zeroshot-small`](https://huggingface.co/Horizon-Labs/multilingual-zeroshot-small) (141M, Apache-2.0, ONNX, 2026-09) reports 0.797 on topics in 16 languages, but only 0.418 and 0.350 on fine-grained intents, which resemble subcategories more. It also needs **one pass per label**: 80 subcategories means 80 passes. Not suited to phones.

**Few-shot.**
- [SetFit](https://arxiv.org/abs/2209.11055) tunes an encoder with few examples and works multilingually. It is a training-time tool. In the Model2Vec comparison it scored 74.7, below static vectors with logistic regression at 76.3.
- Nearest neighbour over confirmed filings is the natural personal layer: no training, explainable ("like your earlier ..."), and it supports custom categories.

**Calibration.**
- Evidence that it matters here: in the [UK study](https://arxiv.org/html/2508.05425v1), temperature scaling with a bias term cut calibration error from about 0.11 to 0.005-0.020 (the paper gives both). Precision above 0.8 confidence rose from 73.2 to 89.3%, and accuracy there was 90.4% against 73.4% overall.
- Order to try (judgement): temperature scaling first, being one number per model; isotonic regression only with a few thousand calibration rows; raw cosine similarity never shown or compared as a probability.
- Calibrate **per source** (rules, linear, embedding) and on **unseen merchants**. Calibrating on known merchants gives false confidence.

**Parent-level fallback.**
- [Hierarchical conformal classification](https://arxiv.org/html/2508.13288v1) formalizes this: when unsure, answer with a parent and keep a coverage guarantee. On its text dataset it kept coverage (0.9999 at a 0.9997 target) with the lowest cost of the methods compared. Another approach: [arXiv 2501.19038](https://arxiv.org/abs/2501.19038v1).
- The guarantee needs calibration data that resembles live data. New merchants break that assumption, so treat it as a tuned threshold, not a promise.

Suggested rule (judgement):
1. Main category probability = sum of its subcategories' calibrated probabilities.
2. Main below threshold A: uncategorized.
3. Main above A, best subcategory below B **within that main**: "Other" of that main.
4. Otherwise: the subcategory.
5. Choose A and B from the cost of a wrong category against the cost of an empty one, on held-out merchants.

## 7. Online models, short

- **Structured output:** Claude's [JSON schema output](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) supports `enum`, matched exactly. Use stable category ids plus "Other" ids and a null branch. There is no published enum limit, but schemas can be ["too complex"](https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules), so test the full tree.
- **Custom categories:** each different schema must be compiled and invalidates the prompt cache. Keep one global schema; map custom categories on the device, or send them as message data with a string field that the server validates.
- **Privacy of schemas:** they are cached up to 24 hours, separately from messages. Put no household names in them.
- **Caching:** the [minimum is 512 tokens](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) on current models. Put the tree and rules first, transactions last.
- **Batching:** the Batch API costs half and works with structured output. Suits imports; use 20-50 transactions per normal request for interactive use, each with its own id, and check that every id returns once.
- **Confidence:** do not use a percentage the model writes. Ask for an evidence type instead (merchant known, word in description, guess) and calibrate that.
- **Hidden instructions in merchant text:** pass transactions as JSON data, strip control characters, cap length, give the categorizing call **no tools**, validate the answer against the allowed ids, and let it only suggest. Run web research as a separate call that sees only a cleaned business name. [Ramp](https://builders.ramp.com/post/fixing-merchant-classifications-with-ai) retrieves candidate merchants and adds guard rails around the model's changes [S].

Rough cost per 1,000 transactions [calc], from the [price list](https://platform.claude.com/docs/en/about-claude/pricing) read today. Assumes 25 per request, a cached 3,000-token prefix, 30 tokens in and 30 out per transaction, no thinking tokens:

| Model | Normal | Batch |
|---|---|---|
| Claude Haiku 5.5 | about $0.02 | about $0.01 |
| Claude Sonnet 5.6 | about $0.37 | about $0.19 |
| Claude Opus 5.6 | about $0.75 | about $0.37 |

Web search adds $10 per 1,000 searches plus tokens, so searching is the real cost: do it once per new merchant and store the result.

## 8. Benchmarks and prior art

| Source | Approach | Reported |
|---|---|---|
| [JPMorgan](https://arxiv.org/html/2509.25803v1) (2025) | Rules cover part of the volume; small own model matches the rest to a merchant database | **Unseen merchants: 82-91%** for merchant matching, not categories |
| [UK SME lender](https://arxiv.org/html/2508.05425v1) (2025) | Tuned FinBERT + synthetic data + calibration | 73.4% on a held-out company; GPT-4o 60.4% |
| [BTG Pactual, Brazil](https://arxiv.org/html/2312.07730v1) (2023) | Name + activity text, two levels | 93-95 F1 main, 85-87 F1 sub |
| [Intuit QuickBooks](https://arxiv.org/pdf/2506.09234) (2025) | Text and graph model over similar history | About 85% **top-5** beyond similar history [S] |
| [Square](https://developer.squareup.com/blog/roberta-model-for-merchant-categorization-at-square/) | RoBERTa-large on 20,000+ reviewed sellers | About 30 points better than self-selection; no absolute figure |
| [Digits](https://digits.com/blog/frontier-models-now-beat-human-accountants/) (vendor) | Own model against general models | General models 66%, later 87%; own system over 93% [S] |

Open-source finance apps:

| Project | What it ships |
|---|---|
| Actual Budget | No built-in AI categorization found in the 2026 release notes [S]; third-party [actual-ai](https://github.com/sakowicz/actual-ai) calls a language model |
| [Sure](https://deepwiki.com/we-promise/sure/7.1-rules-and-auto-categorization) (Maybe's successor) | Rules, plus a language model choosing from the family's tree [S] |
| Firefly III | Rules; third-party tools with OpenAI (`firefly-iii-ai-categorize`) or naive Bayes (FFIIITC) [S] |
| [Beancount smart_importer](https://pypi.org/project/smart-importer/) | scikit-learn model trained on the person's own ledger. Users report about 89% overall and [about 60% for a vendor seen for the first time](https://beancount.io/forum/t/smart-defaults-training-your-importers-to-categorize-like-you-would/230), from forum posts [S] |

- **Common architecture:** merchant lookup or rules, then a small trained model, then a language model for what is left. No open project found runs a semantic model on the device, so munni would be ahead of them there.
- **Realistic expectation (judgement):** 60-80% main-category accuracy for truly unseen merchants. Higher claims usually have the same merchant in training and test.
- **Dutch data:** no public benchmark or labelled set of Dutch consumer transactions was found. Related Dutch work covers ledger codes: the VU thesis above and a [Twente thesis on Moneybird invoices](https://essay.utwente.nl/essays/103654), where fastText vectors with a neural network did best [S]. Nothing was found from ING, bunq, Rabobank or ABN AMRO, nor from Plaid, Ntropy, Monzo, Revolut, Tink or Triqai.
- **Public datasets on the hub** [file] are US, UK, Australian or similar, and often synthetic. They are useful to test code, not to choose a model.

### What this means for the benchmark

1. The test set must be built: own transactions where allowed, plus generated Dutch business descriptions **for training only**. Never report accuracy on synthetic rows.
2. Split by merchant, not by row.
3. Report main, sub, "Other" use and uncategorized separately, with accuracy at a fixed coverage.
4. Include a name-only slice; it shows the ceiling.
5. Measure on one old Android phone, one iPhone on iOS 26 and one on iOS 27: load time, time per text, peak memory, and a network capture.

## Not verified

- Accuracy of **any** candidate on Dutch, Turkish or munni data. None was run.
- Turkish quality of `clips/e5-small-trm-nl` after its Dutch vocabulary cut, and its real int8 size (no ONNX file in the repository).
- Quality and size of a cut int8 `potion-multilingual`; the 13 MB is arithmetic.
- Speed at 16-32 tokens, on mid-range phones, and on any phone browser; battery and heat.
- WebGPU in WKWebView on released iOS 26/27; WebGPU in the Android WebView of real devices; WebNN support anywhere.
- Whether `onnxruntime-web` 1.31.1 still fails on iOS 26, and whether iOS 27 is clean.
- How WebAssembly behaves on iOS 15 under this content policy.
- Whether `env.fetch` in Transformers.js covers the runtime files, and `useWasmCache = false` under this content policy.
- Whether ML Kit GenAI metrics can be switched off, and what is sent in practice.
- Languages of Gemini Nano, Edge Aion, `NLEmbedding` and `NLContextualEmbedding`; Dutch and Turkish in Apple's model on iOS 26.
- Whether Apple's or Chrome's frameworks send any usage data of their own. The documents read concern prompts and results.
- Installed size per phone of native ONNX Runtime; any native against WebView comparison.
- Phi-4-mini, SmolLM3 and Gemma 3n; tokens per second of any small generative model on phones.
- Details in the Twente and Leiden theses and in the QuickBooks paper (not readable here); the current code of Sure.
- The licence of `bayes`, `snowflake-arctic-embed-xs` and the `Xenova/bge-small` export (field empty); check before use.
