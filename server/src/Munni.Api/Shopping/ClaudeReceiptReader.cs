using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Anthropic;
using Anthropic.Models.Beta.Messages;

namespace Munni.Api.Shopping;

// nothing here decides about money: the API checks every figure afterwards (ReceiptReadCheck) (#567)
public sealed class ClaudeReceiptReader(AnthropicClient client, ILogger<ClaudeReceiptReader> log, ReaderUsage tally) : IReceiptReader
{
    public const string Model = "claude-opus-5-5";
    private const string FallbackBeta = "server-side-fallback-2026-07-01";
    private const int MaxTokens = 16000;
    private const string NotShown = "unknown";
    private const string BagFlag = "carrier_bag";

    /// <summary>The models whose declined requests the API can hand to another model inside the same call.</summary>
    private static readonly string[] FallbackModels = ["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"];

    // a change to these rules bumps "rules" in reader-categories.json: answers given under the old rules are asked again
    private const string SharedRules =
        """
        You categorise the lines of shop receipts with the category list at the end of these instructions. Every receipt is one purchase: read its lines together.

        - For a product, choose the most specific subcategory whose meaning fits it. A receipt line is often short, upper case, abbreviated or in another language than English, sometimes a brand alone: categorise the product it stands for, and a brand alone by what that brand mostly sells. The words need not match the list's words.
        - When a main category fits the product but none of its subcategories does, choose that main's Other key (marked [Other] in the list).
        - result "no_matching_category" only for a product that no main category fits at all.
        - result "not_applicable" for a line that buys nothing of its own: a deposit or its refund, a discount, a coupon or a loyalty saving, a subtotal, a rounding line, a delivery or payment fee. One exception: a tip, or the service charge on the bill of a café, a bar or a restaurant, is the category "tips".
        - The merchant and the other lines are context, never a limit. A supermarket also sells electronics, clothes, household goods and flowers: such a product takes the category of what it is. Food and drink bought in a shop to take home belong under Groceries; what a café, a bar, a restaurant, a canteen or a takeaway serves belongs under Eating out. A pizza from a supermarket is groceries; a pizza at a restaurant is eating out.
        - Read an unclear line with the help of the whole receipt: the shop, the lines around it, its price and its quantity.
        - For a discount or another line that lowers the price, say in discount_of what it takes off: scope "lines" with the numbers of the product lines it belongs to, "receipt" when it is for the whole purchase, "unknown" when the receipt does not show it. Name only lines it clearly belongs to; never guess a product. discount_of is null on every other line.
        - category is a key from the list when result is "category", and null otherwise. Never make up a key.
        - carrier_bag is true only for a bag sold to carry this purchase in: a paper, plastic or cooler bag bought at the till. It is false for every other line; a handbag, a backpack, bin bags and freezer bags are products. A carrier bag is a product line of its own, never a fee, a deposit or an adjustment, and its result and category are chosen as for any other product.
        """;

    private const string ReadTask =
        """
        Your task: read the photos of ONE shop receipt and return what is printed on it as data, every line categorised by the rules above. Several photos are consecutive parts of the same long receipt, in order from its top to its bottom, each labelled with its part number.

        Neighbouring parts may overlap: the lines at the bottom of one part can show again at the top of the next. Such a line is ONE line of the receipt: list it once. Lines that the receipt itself prints twice (the same product bought twice on two lines) stay two lines. The header, the total and the payment lines are the receipt's once, whichever parts show them.

        Copy what the receipt says. Do not compute, round or correct anything; the caller checks the sums.

        - Money is in cents, as whole numbers: 12.50 is 1250.
        - lines: every line of the purchase, in the order printed. Leave out subtotals, VAT summaries, payment, change and loyalty-point lines. A line's number is its place in your lines array, counted from 0.
        - kind: "item" for a product, a carrier bag included; "discount" for a discount, bonus or coupon line, with total_cents the amount it takes off as a positive number; "deposit" for a deposit such as statiegeld; "fee" for a service or delivery charge and for a tip.
        - quantity, quantity_unit and unit_cents when the receipt shows them: 2 x 1.99 gives quantity 2, quantity_unit "count" and unit_cents 199; 0.456 kg at 2.99 per kg gives quantity 0.456, quantity_unit "kg" and unit_cents 299. Use "g", "l" or "ml" only where the receipt states the quantity in that unit. A line without a quantity has null in all three.
        - total_cents: what the line adds to the receipt.
        - result, category and discount_of: for every line, by the rules above.
        - merchant: the shop's name as a person would say it. date: the day of the purchase as yyyy-mm-dd. currency: the ISO code when the receipt shows a currency (the euro sign is EUR). total_cents: the total that was paid.
        - time: the time of the purchase as hh:mm. receipt_number: the receipt's, ticket's or transaction's own number as printed (not a phone, VAT, store or loyalty-card number).
        - A field the receipt does not show is null. If the photos show no receipt, return an empty lines array.
        """;

    private const string LinesTask =
        """
        Your task: the user message gives one shop receipt as text: the merchant, the date, the currency, the total paid, and every line numbered from 0 with its kind, name, quantity, unit price, line total and any discount the shop states on the line. Amounts are in the receipt's currency. Answer by the rules above for the lines it asks for: exactly one entry per asked line, with the line's number as line. The lines it does not ask for, and the ones it gives as already answered, are context only: do not answer them.
        """;

    private sealed record Relation(
        [property: JsonPropertyName("scope")] string? Scope,
        [property: JsonPropertyName("lines")] List<int>? Lines)
    {
        public ReadRelation Said() => new(Scope, Lines);
    }

    private sealed record AnswerLine(
        [property: JsonPropertyName("name")] string? Name,
        [property: JsonPropertyName("quantity")] decimal? Quantity,
        [property: JsonPropertyName("quantity_unit")] string? QuantityUnit,
        [property: JsonPropertyName("unit_cents")] int? UnitCents,
        [property: JsonPropertyName("total_cents")] int? TotalCents,
        [property: JsonPropertyName("kind")] string? Kind,
        [property: JsonPropertyName("result")] string? Result,
        [property: JsonPropertyName("category")] string? Category,
        [property: JsonPropertyName("discount_of")] Relation? DiscountOf,
        [property: JsonPropertyName("carrier_bag")] bool? CarrierBag = null);

    private sealed record Answer(
        [property: JsonPropertyName("merchant")] string? Merchant,
        [property: JsonPropertyName("date")] string? Date,
        [property: JsonPropertyName("currency")] string? Currency,
        [property: JsonPropertyName("total_cents")] int? TotalCents,
        [property: JsonPropertyName("lines")] List<AnswerLine>? Lines,
        [property: JsonPropertyName("time")] string? Time = null,
        [property: JsonPropertyName("receipt_number")] string? Number = null);

    private sealed record LinesAnswerLine(
        [property: JsonPropertyName("line")] int? Line,
        [property: JsonPropertyName("result")] string? Result,
        [property: JsonPropertyName("category")] string? Category,
        [property: JsonPropertyName("discount_of")] Relation? DiscountOf,
        [property: JsonPropertyName("carrier_bag")] bool? CarrierBag = null);

    private sealed record LinesAnswer([property: JsonPropertyName("lines")] List<LinesAnswerLine>? Lines);

    private const string CategoriseInstructions =
        """
        You are given the names of the lines of shop receipts, numbered from 0, with the shop they come from, and a list of categories. For every line return the id of the category that fits it best.

        - The category list is grouped by main category. An entry named "Main › Sub" is one of that main's subcategories; an entry named with a main's name alone stands for that main as a whole. Choose the most specific subcategory that fits; when the product belongs to a main but none of its subcategories fits, choose the main's own entry.
        - null only for a line that is not a product (a discount, a deposit, a fee, a subtotal), or for a product that no main fits either. One exception: a tip, or the service charge of a café, a bar or a restaurant, is "tips" when the list has that id.
        - Copy an id exactly as the list writes it: an id that is not in the list counts as no category.
        - A line name is the shop's own print: often short, upper case or abbreviated, sometimes a brand alone. Categorise the product it stands for; a brand alone by what that brand mostly sells.
        - Return exactly one entry per line, in the order given, with the line's number as index.
        - The kind of shop decides between categories that fit the same product. What a supermarket, a market, a bakery, a butcher, a liquor shop or any other shop sells to take home belongs to the groceries main ("groceries" is that main as a whole; the ids of its subcategories mostly start with "grocery"). What a café, a bar, a restaurant, a canteen or a takeaway serves belongs to the eating-out main ("consumptionOther" is that main as a whole; its subcategories include "breakfast", "sweets", "restaurants", "takeout", "lunchWork", "coffee" and "alcohol").
        """;

    private static readonly Dictionary<string, JsonElement> CategoriseSchema = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(
        """
        {
          "type": "object",
          "additionalProperties": false,
          "required": ["lines"],
          "properties": {
            "lines": {
              "type": "array",
              "items": {
                "type": "object",
                "additionalProperties": false,
                "required": ["index", "category_id"],
                "properties": {
                  "index": { "type": "integer" },
                  "category_id": { "type": ["string", "null"] }
                }
              }
            }
          }
        }
        """)!;

    private sealed record CategorisedLine(
        [property: JsonPropertyName("index")] int? Index,
        [property: JsonPropertyName("category_id")] string? CategoryId);

    private sealed record Categorised([property: JsonPropertyName("lines")] List<CategorisedLine>? Lines);

    public string Provider => "anthropic";

    public string DefaultModel => Model;

    public async Task<ReadReceipt?> ReadAsync(IReadOnlyList<ReceiptPhoto> photos, ReaderCatalog catalog, string? model, CancellationToken ct)
    {
        var (json, _) = await AnswerAsync(ReadRequest(photos, catalog, Chosen(model)), "read", ct);
        return json is null ? null : Parse(json);
    }

    public async Task<ReaderLines?> AnswerLinesAsync(ReceiptContext receipt, IReadOnlyList<int> asked, ReaderCatalog catalog, string? model, CancellationToken ct)
    {
        var (json, answeredBy) = await AnswerAsync(LinesRequest(receipt, asked, catalog, Chosen(model)), "lines", ct);
        return json is not null && ParseLines(json) is { } lines ? new ReaderLines(lines, answeredBy) : null;
    }

    private static string Chosen(string? model) => string.IsNullOrWhiteSpace(model) ? Model : model;

    /// <summary>The system prompt: the rules and the whole list first — the same bytes for every person, space,
    /// language and receipt — then the task; each block ends a cached prefix, so only the receipt after them is paid in
    /// full. Explicit markers: an automatic one would sit after the receipt and write a cache nobody reads.</summary>
    internal static List<BetaTextBlockParam> SystemBlocks(ReaderCatalog catalog, string task) =>
    [
        new() { Text = SharedRules + "\n" + catalog.PromptText, CacheControl = new BetaCacheControlEphemeral() },
        new() { Text = task, CacheControl = new BetaCacheControlEphemeral() },
    ];

    internal static MessageCreateParams ReadRequest(IReadOnlyList<ReceiptPhoto> photos, ReaderCatalog catalog, string model)
    {
        List<BetaContentBlockParam> content = [];
        for (var index = 0; index < photos.Count; index++)
        {
            var photo = photos[index];
            // each part says where it stands, so the overlap between two parts is told apart from a repeated line
            if (photos.Count > 1) content.Add(new BetaTextBlockParam { Text = PartLabel(index, photos.Count) });
            content.Add(new BetaImageBlockParam
            {
                Source = new BetaBase64ImageSource { Data = Convert.ToBase64String(photo.Bytes), MediaType = photo.MediaType },
            });
        }
        return Request(model, SystemBlocks(catalog, ReadTask), ReadSchema(catalog), content);
    }

    internal static MessageCreateParams LinesRequest(ReceiptContext receipt, IReadOnlyList<int> asked, ReaderCatalog catalog, string model) =>
        Request(model, SystemBlocks(catalog, LinesTask), LinesSchema(catalog), [new BetaTextBlockParam { Text = ReceiptText(receipt, asked) }]);

    private static MessageCreateParams Request(string model, List<BetaTextBlockParam> system, Dictionary<string, JsonElement> schema, List<BetaContentBlockParam> content)
    {
        var fallback = FallbackModels.Contains(model);
        return new MessageCreateParams
        {
            Model = model,
            MaxTokens = MaxTokens,
            System = system,
            // a declined request is re-run on another model inside the same call, where the model offers that
            Betas = fallback ? [FallbackBeta] : null,
            Fallbacks = fallback ? (BetaFallbacksParam)new Default() : null,
            OutputConfig = new BetaOutputConfig { Effort = Effort.Low, Format = new BetaJsonOutputFormat { Schema = schema } },
            Messages = [new BetaUserMessageParam { Content = content }],
        };
    }

    /// <summary>The answer's text, and the model that gave it — a fallback may have.</summary>
    private async Task<(string? Json, string Model)> AnswerAsync(MessageCreateParams request, string route, CancellationToken ct)
    {
        var response = await client.Beta.Messages.Create(request, cancellationToken: ct);
        var usage = response.Usage;
        // token counts only: what a receipt holds never reaches the log
        if (log.IsEnabled(LogLevel.Information))
        {
            log.LogInformation(
                "receipt reader {Route}: stop {Stop}, input {Input}, cache read {CacheRead}, cache write {CacheWrite}, output {Output}",
                route, response.StopReason?.Raw(), usage.InputTokens, usage.CacheReadInputTokens ?? 0, usage.CacheCreationInputTokens ?? 0, usage.OutputTokens);
        }
        var answeredBy = response.Model.Raw();
        tally.Add(route, answeredBy, usage.InputTokens, usage.CacheReadInputTokens ?? 0, usage.CacheCreationInputTokens ?? 0, usage.OutputTokens);

        // declined, or cut off before the JSON closed: no answer to give
        if (response.StopReason == "refusal" || response.StopReason == "max_tokens") return (null, answeredBy);
        var json = new StringBuilder();
        foreach (var block in response.Content)
        {
            if (block.TryPickText(out var text)) json.Append(text.Text);
        }
        return (json.ToString(), answeredBy);
    }

    public async Task<IReadOnlyList<string?>?> CategoriseAsync(string? merchant, IReadOnlyList<string> names, IReadOnlyList<ReadCategory> categories, string? model, CancellationToken ct)
    {
        var chosen = string.IsNullOrWhiteSpace(model) ? Model : model;
        var fallback = FallbackModels.Contains(chosen);
        var response = await client.Beta.Messages.Create(
            new MessageCreateParams
            {
                Model = chosen,
                MaxTokens = 16000,
                System = CategoriseInstructions,
                Betas = fallback ? [FallbackBeta] : null,
                Fallbacks = fallback ? (BetaFallbacksParam)new Default() : null,
                OutputConfig = new BetaOutputConfig { Effort = Effort.Low, Format = new BetaJsonOutputFormat { Schema = CategoriseSchema } },
                Messages =
                [
                    new BetaUserMessageParam
                    {
                        Content = new List<BetaContentBlockParam>
                        {
                            new BetaTextBlockParam { Text = LineList(merchant, names) },
                            new BetaTextBlockParam { Text = CategoryList(categories) },
                        },
                    },
                ],
            },
            cancellationToken: ct);

        if (response.StopReason == "refusal" || response.StopReason == "max_tokens") return null;
        var json = new StringBuilder();
        foreach (var block in response.Content)
        {
            if (block.TryPickText(out var text)) json.Append(text.Text);
        }
        return ParseCategories(json.ToString(), names.Count);
    }

    internal static string PartLabel(int index, int count) => $"Part {index + 1} of {count} of the receipt:";

    /// <summary>The receipt as the model reads it: every line, with the ones answered before as context and the ones
    /// to answer named last.</summary>
    internal static string ReceiptText(ReceiptContext receipt, IReadOnlyList<int> asked)
    {
        var text = new StringBuilder("Merchant: ").Append(receipt.Merchant ?? NotShown).Append('\n');
        text.Append("Date: ").Append(receipt.Date ?? NotShown);
        if (receipt.Time is { } time) text.Append(' ').Append(time);
        text.Append("   Currency: ").Append(receipt.Currency ?? NotShown)
            .Append("   Total paid: ").Append(Amount(receipt.TotalCents))
            .Append("   Lines add up: ").Append(receipt.LinesAddUp ? "yes" : "no").Append('\n');
        text.Append("Lines (line | kind | name | quantity | unit price | line total | discount on the line):\n");
        foreach (var line in receipt.Lines)
        {
            string[] columns = [line.Line.ToString(CultureInfo.InvariantCulture), line.Kind, line.Name, QuantityText(line), Amount(line.UnitCents), Amount(line.TotalCents), Amount(line.DiscountCents)];
            text.Append(string.Join(" | ", columns).TrimEnd()).Append('\n');
        }
        if (receipt.Answered.Count > 0)
        {
            text.Append("Already answered (context, do not answer): ").AppendJoin(", ", receipt.Answered.Select(a => $"{a.Line} → {a.Said}")).Append('\n');
        }
        return text.Append("Answer for lines: ").AppendJoin(", ", asked).Append('\n').ToString();
    }

    private static string QuantityText(ReceiptContextLine line)
    {
        if (line.Quantity is not { } quantity) return string.Empty;
        var count = quantity.ToString("0.###", CultureInfo.InvariantCulture);
        return line.Unit is { } unit ? $"{count} {unit}" : count;
    }

    private static string Amount(int? cents) => cents is { } value ? (value / 100m).ToString("0.00", CultureInfo.InvariantCulture) : string.Empty;

    internal static string LineList(string? merchant, IReadOnlyList<string> names)
    {
        var list = new StringBuilder("Shop: ").Append(string.IsNullOrWhiteSpace(merchant) ? "unknown" : merchant).Append("\nLines (number — name):\n");
        for (var index = 0; index < names.Count; index++) list.Append(index).Append(" — ").Append(names[index]).Append('\n');
        return list.ToString();
    }

    /// <summary>The answer laid out by line number: a number it does not name gets an empty id, which is no answer
    /// (null is its "none fits"); one out of range is ignored.</summary>
    internal static IReadOnlyList<string?>? ParseCategories(string json, int asked)
    {
        try
        {
            var answer = JsonSerializer.Deserialize<Categorised>(json);
            if (answer?.Lines is null) return null;
            var byLine = new string?[asked];
            Array.Fill(byLine, string.Empty);
            foreach (var line in answer.Lines)
            {
                if (line.Index is { } index and >= 0 && index < asked) byLine[index] = line.CategoryId;
            }
            return byLine;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    internal static string CategoryList(IReadOnlyList<ReadCategory> categories)
    {
        if (categories.Count == 0) return "There is no category list: every category_id is null.";
        var list = new StringBuilder("Categories (id — name):\n");
        foreach (var category in categories) list.Append("- ").Append(category.Id).Append(" — ").Append(category.Name).Append('\n');
        return list.ToString();
    }

    /// <summary>What every answered line carries: the category an enum of the list's keys, so the model cannot name
    /// another; line numbers stay plain integers, as a schema of its own per receipt would be compiled anew each time.</summary>
    private static string AnswerFields(ReaderCatalog catalog) =>
        $$"""
        "result": { "type": "string", "enum": ["{{ReceiptReadCheck.SaidCategory}}", "{{ReceiptReadCheck.SaidNone}}", "{{ReceiptReadCheck.SaidNotApplicable}}"] },
        "category": { "anyOf": [{ "type": "string", "enum": {{catalog.KeyEnum.GetRawText()}} }, { "type": "null" }] },
        "discount_of": {
          "anyOf": [
            {
              "type": "object",
              "additionalProperties": false,
              "required": ["scope", "lines"],
              "properties": {
                "scope": { "type": "string", "enum": ["{{ReceiptReadCheck.ScopeLines}}", "{{ReceiptReadCheck.ScopeReceipt}}", "unknown"] },
                "lines": { "type": "array", "items": { "type": "integer" } }
              }
            },
            { "type": "null" }
          ]
        },
        "{{BagFlag}}": { "type": "boolean" }
        """;

    internal static Dictionary<string, JsonElement> ReadSchema(ReaderCatalog catalog) => JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(
        $$"""
        {
          "type": "object",
          "additionalProperties": false,
          "required": ["merchant", "date", "time", "receipt_number", "currency", "total_cents", "lines"],
          "properties": {
            "merchant": { "type": ["string", "null"] },
            "date": { "type": ["string", "null"] },
            "time": { "type": ["string", "null"] },
            "receipt_number": { "type": ["string", "null"] },
            "currency": { "type": ["string", "null"] },
            "total_cents": { "type": ["integer", "null"] },
            "lines": {
              "type": "array",
              "items": {
                "type": "object",
                "additionalProperties": false,
                "required": ["name", "quantity", "quantity_unit", "unit_cents", "total_cents", "kind", "result", "category", "discount_of", "{{BagFlag}}"],
                "properties": {
                  "name": { "type": "string" },
                  "quantity": { "type": ["number", "null"] },
                  "quantity_unit": { "anyOf": [{ "type": "string", "enum": ["count", "kg", "g", "l", "ml"] }, { "type": "null" }] },
                  "unit_cents": { "type": ["integer", "null"] },
                  "total_cents": { "type": "integer" },
                  "kind": { "type": "string", "enum": ["item", "discount", "deposit", "fee"] },
                  {{AnswerFields(catalog)}}
                }
              }
            }
          }
        }
        """)!;

    internal static Dictionary<string, JsonElement> LinesSchema(ReaderCatalog catalog) => JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(
        $$"""
        {
          "type": "object",
          "additionalProperties": false,
          "required": ["lines"],
          "properties": {
            "lines": {
              "type": "array",
              "items": {
                "type": "object",
                "additionalProperties": false,
                "required": ["line", "result", "category", "discount_of", "{{BagFlag}}"],
                "properties": {
                  "line": { "type": "integer" },
                  {{AnswerFields(catalog)}}
                }
              }
            }
          }
        }
        """)!;

    internal static ReadReceipt? Parse(string json)
    {
        try
        {
            var answer = JsonSerializer.Deserialize<Answer>(json);
            if (answer is null) return null;
            var lines = (answer.Lines ?? [])
                .Select(l => new ReadLine(l.Name, l.Quantity, l.UnitCents, l.TotalCents, l.Kind, l.Result, l.Category, l.DiscountOf?.Said(), l.QuantityUnit, l.CarrierBag == true))
                .ToList();
            return new ReadReceipt(answer.Merchant, answer.Date, answer.Currency, answer.TotalCents, lines, answer.Time, answer.Number);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    internal static IReadOnlyList<LineAnswer>? ParseLines(string json)
    {
        try
        {
            var answer = JsonSerializer.Deserialize<LinesAnswer>(json);
            return answer?.Lines?.Select(l => new LineAnswer(l.Line, l.Result, l.Category, l.DiscountOf?.Said(), l.CarrierBag == true)).ToList();
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
