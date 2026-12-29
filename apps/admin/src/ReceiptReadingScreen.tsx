import { useState } from 'react';
import { parseDailyLimit } from './ImageSearchScreen';

export interface ReceiptReadingDoc {
  enabled: boolean;
  provider: string | null;
  defaultModel: string | null;
  model: string | null;
  dailyPerUser: number | null;
  monthlyCap: number | null;
  /** absent when the API did not count: shown as unknown, never as none */
  readThisMonth?: number | null;
  /** what the provider bills in */
  priceCurrency?: string;
  /** per million tokens, for every model there is a price for; `set`: the operator's own figure */
  prices?: Record<string, { input: number; output: number; set: boolean }>;
  /** what one read of a stored receipt's lines costs at most with the model in use; null without a price or a read */
  perRead?: number | null;
}

export interface ReceiptReadingSettings {
  dailyPerUser: number | null;
  monthlyCap: number | null;
  model: string | null;
  /** both or neither; neither = the provider's published price, where munni knows it */
  priceIn: number | null;
  priceOut: number | null;
}

/** null: left empty; the API takes the same range */
function parsePrice(text: string): number | null | 'invalid' {
  const value = text.trim().replace(',', '.');
  if (value === '') return null;
  if (!/^\d{1,5}(\.\d{1,4})?$/.test(value)) return 'invalid';
  const price = Number(value);
  return price > 0 && price <= 10_000 ? price : 'invalid';
}

/** the models offered by name; prices change at the provider, so the screen links its price page instead of naming figures */
const MODELS: { id: string; label: string }[] = [
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6 — reads best, costs most' },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6 — in between' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 — cheapest' },
];
const PRICES_URL = 'https://www.anthropic.com/pricing';

interface PriceDraft {
  input: string;
  output: string;
}

/** what stands in the price fields of a model: the operator's own figures, else nothing over the known price */
function storedPrice(doc: ReceiptReadingDoc, model: string): PriceDraft {
  const price = doc.prices?.[model];
  return price?.set ? { input: String(price.input), output: String(price.output) } : { input: '', output: '' };
}

interface PriceEntry {
  shown: PriceDraft;
  changed: boolean;
  /** null: not a pair of prices, nor both empty */
  parsed: { priceIn: number | null; priceOut: number | null } | null;
}

function readPrice(doc: ReceiptReadingDoc, model: string, draft: PriceDraft | undefined): PriceEntry {
  const stored = storedPrice(doc, model);
  const shown = draft ?? stored;
  const changed = shown.input.trim() !== stored.input || shown.output.trim() !== stored.output;
  const priceIn = parsePrice(shown.input);
  const priceOut = parsePrice(shown.output);
  if (priceIn === 'invalid' || priceOut === 'invalid' || (priceIn === null) !== (priceOut === null)) return { shown, changed, parsed: null };
  return { shown, changed, parsed: { priceIn, priceOut } };
}

function PerRead({ doc }: Readonly<{ doc: ReceiptReadingDoc }>) {
  if (typeof doc.perRead !== 'number') return null;
  return (
    <p className="hint" data-testid="receipt-reading-per-read">
      Reading the lines of one receipt costs at most about {doc.perRead.toLocaleString('en', { maximumFractionDigits: 4 })} {doc.priceCurrency} with the saved
      settings, measured from the reads so far.
    </p>
  );
}

/** the price of the model that will read, under the choice of that model */
function PriceSection({ doc, model, entry, onChange }: Readonly<{ doc: ReceiptReadingDoc; model: string; entry: PriceEntry; onChange: (next: PriceDraft) => void }>) {
  if (model === '') return null;
  return (
    <>
      <PriceFields doc={doc} model={model} value={entry.shown} onChange={onChange} />
      {!entry.parsed && (
        <p className="error" data-testid="receipt-reading-price-invalid">
          Two prices above 0, like 4 or 0.5, or both empty.
        </p>
      )}
      <PerRead doc={doc} />
    </>
  );
}

function PriceFields({ doc, model, value, onChange }: Readonly<{ doc: ReceiptReadingDoc; model: string; value: PriceDraft; onChange: (next: PriceDraft) => void }>) {
  const price = doc.prices?.[model];
  const known = price && !price.set ? price : undefined;
  const currency = doc.priceCurrency ?? '';
  return (
    <fieldset style={{ border: 0, margin: '16px 0 0', padding: 0 }}>
      <legend style={{ padding: 0 }}>
        <strong>Price per million tokens{currency && ` (${currency})`}</strong>
      </legend>
      <p className="hint" style={{ marginTop: 4 }}>
        With it the app can tell a person about what reading all their receipts costs. Leave both empty for the provider’s published price where munni knows it;
        a model without a price gets no estimate.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <label htmlFor="receipt-reading-price-in">
          In{' '}
          <input
            id="receipt-reading-price-in"
            data-testid="receipt-reading-price-in"
            inputMode="decimal"
            placeholder={known ? String(known.input) : 'none'}
            value={value.input}
            onChange={(e) => onChange({ ...value, input: e.target.value })}
            style={{ width: 90 }}
          />
        </label>
        <label htmlFor="receipt-reading-price-out">
          Out{' '}
          <input
            id="receipt-reading-price-out"
            data-testid="receipt-reading-price-out"
            inputMode="decimal"
            placeholder={known ? String(known.output) : 'none'}
            value={value.output}
            onChange={(e) => onChange({ ...value, output: e.target.value })}
            style={{ width: 90 }}
          />
        </label>
      </div>
    </fieldset>
  );
}

const limitText = (limit: number | null): string => (limit === null ? '' : String(limit));

// #567: every read is paid for; the key lives in the setup wizard
export function ReceiptReadingScreen({
  doc,
  busy,
  onSave,
}: Readonly<{
  /** null while loading; a string says why it could not be read */
  doc: ReceiptReadingDoc | string | null;
  busy: boolean;
  onSave: (settings: ReceiptReadingSettings) => void;
}>) {
  const [draft, setDraft] = useState<{ daily?: string; cap?: string; model?: string; price?: PriceDraft }>({});
  if (doc === null) return <p className="hint">Loading…</p>;
  if (typeof doc === 'string') {
    return (
      <p className="error" data-testid="receipt-reading-unreadable">
        {doc}
      </p>
    );
  }
  const daily = draft.daily ?? limitText(doc.dailyPerUser);
  const cap = draft.cap ?? limitText(doc.monthlyCap);
  const model = draft.model ?? doc.model ?? '';
  const parsedDaily = parseDailyLimit(daily);
  const parsedCap = parseDailyLimit(cap, 1_000_000);
  const invalid = parsedDaily === 'invalid' || parsedCap === 'invalid';
  const inUse = model || doc.defaultModel || '';
  const price = readPrice(doc, inUse, draft.price);
  const changed = daily.trim() !== limitText(doc.dailyPerUser) || cap.trim() !== limitText(doc.monthlyCap) || model !== (doc.model ?? '') || price.changed;
  // a model chosen before this list knew it stays selectable
  const known = MODELS.some((m) => m.id === model);

  return (
    <div data-testid="receipt-reading-screen">
      <h1>Receipt reading</h1>
      <p className="hint">
        A vision model reads receipt photos into lines the app can categorise. The key lives in the setup wizard (the Claude API tile); here you choose the
        model and how many receipts may be read.
      </p>
      {!doc.enabled && (
        <p className="notice" data-testid="receipt-reading-off">
          This environment has no key for the receipt reader, so the app does not offer it. Add the key in the setup wizard and deploy. What you set here
          applies from then on.
        </p>
      )}
      {doc.enabled && (
        <p className="hint" data-testid="receipt-reading-month">
          {doc.readThisMonth?.toLocaleString() ?? '—'} receipts read this month
          {doc.monthlyCap === null ? '' : ` of ${doc.monthlyCap.toLocaleString()}`} · provider: {doc.provider ?? 'unknown'}.
        </p>
      )}
      <section className="card" style={{ maxWidth: 560 }}>
        <label htmlFor="receipt-reading-model">
          <strong>Model</strong>
        </label>
        <p className="hint" style={{ marginTop: 4 }}>
          Every read is paid for through the API key. What a model costs is on the{' '}
          <a data-testid="receipt-reading-prices" href={PRICES_URL} target="_blank" rel="noopener noreferrer">
            provider’s price page
          </a>
          {'.'}
        </p>
        <select id="receipt-reading-model" data-testid="receipt-reading-model" value={model} onChange={(e) => setDraft({ ...draft, model: e.target.value, price: undefined })}>
          <option value="">Default ({doc.defaultModel ?? 'the provider’s own'})</option>
          {MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
          {model !== '' && !known && <option value={model}>{model}</option>}
        </select>

        <PriceSection doc={doc} model={inUse} entry={price} onChange={(next) => setDraft({ ...draft, price: next })} />

        <label htmlFor="receipt-reading-daily" style={{ display: 'block', marginTop: 16 }}>
          <strong>Receipts per person per day</strong>
        </label>
        <input
          id="receipt-reading-daily"
          data-testid="receipt-reading-daily"
          inputMode="numeric"
          placeholder="no limit"
          value={daily}
          onChange={(e) => setDraft({ ...draft, daily: e.target.value })}
          style={{ width: 140 }}
        />

        <label htmlFor="receipt-reading-cap" style={{ display: 'block', marginTop: 16 }}>
          <strong>Receipts per month, everybody together</strong>
        </label>
        <input
          id="receipt-reading-cap"
          data-testid="receipt-reading-cap"
          inputMode="numeric"
          placeholder="no cap"
          value={cap}
          onChange={(e) => setDraft({ ...draft, cap: e.target.value })}
          style={{ width: 140 }}
        />
        <p className="hint" style={{ marginTop: 8 }}>
          Leave a field empty for no limit. At a limit the app says when reading is back; typing the lines by hand keeps working.
        </p>
        {invalid && (
          <p className="error" data-testid="receipt-reading-invalid">
            Whole numbers from 1 up, or empty for no limit.
          </p>
        )}
        <button
          className="btn"
          data-testid="receipt-reading-save"
          disabled={busy || !changed || invalid || !price.parsed}
          onClick={() => {
            if (parsedDaily === 'invalid' || parsedCap === 'invalid' || !price.parsed) return;
            onSave({ dailyPerUser: parsedDaily, monthlyCap: parsedCap, model: model === '' ? null : model, ...price.parsed });
            setDraft({});
          }}
        >
          Save
        </button>
      </section>
    </div>
  );
}
