using System.Globalization;
using System.Text.Json;
using Munni.Api.Data;

namespace Munni.Api.Shopping;

/// <summary>What a model's tokens cost, per million, in <see cref="ReaderPrices.Currency"/>. <c>Set</c>: the operator's own figure.</summary>
public sealed record ReaderPrice(decimal Input, decimal Output, bool Set);

/// <summary>What one read costs, as an estimate from above, in the provider's currency.</summary>
public sealed record ReadCost(string Currency, decimal PerRead);

public static class ReaderPrices
{
    /// the provider bills in this currency whatever the operator pays with
    public const string Currency = "USD";
    public const decimal Highest = 10_000m;
    private const string KeyPrefix = "receiptAi.price.";

    /// from the provider's public price page (platform.claude.com/docs/en/about-claude/pricing); a model that is not
    /// here has no price until the operator sets one. Haiku 5.5: the price of a prompt under 100,000 tokens, which every
    /// receipt is
    private static readonly Dictionary<string, ReaderPrice> Known = new(StringComparer.Ordinal)
    {
        ["claude-fable-5-2"] = new(8m, 40m, false),
        ["claude-fable-5-1"] = new(10m, 50m, false),
        ["claude-opus-5-6"] = new(4m, 20m, false),
        ["claude-opus-5-5"] = new(4m, 20m, false),
        ["claude-opus-5"] = new(5m, 25m, false),
        ["claude-sonnet-5-6"] = new(2m, 10m, false),
        ["claude-sonnet-5-5"] = new(2m, 10m, false),
        ["claude-haiku-5-5"] = new(0.10m, 0.50m, false),
        ["claude-haiku-4-5"] = new(1m, 5m, false),
    };

    public static async Task<ReaderPrice?> OfAsync(AppDbContext db, string model, CancellationToken ct)
    {
        var set = (await db.AppSettings.FindAsync([KeyPrefix + model], ct))?.Value.Split('|');
        if (set is [var input, var output] && Amount(input) is { } per && Amount(output) is { } outPer) return new ReaderPrice(per, outPer, true);
        return Known.GetValueOrDefault(model);
    }

    /// <summary>The price of every model there is one for, the ones named here included.</summary>
    public static async Task<Dictionary<string, ReaderPrice>> AllAsync(AppDbContext db, IEnumerable<string?> named, CancellationToken ct)
    {
        var prices = new Dictionary<string, ReaderPrice>(StringComparer.Ordinal);
        foreach (var model in Known.Keys.Concat(named.OfType<string>()).Distinct(StringComparer.Ordinal))
        {
            if (await OfAsync(db, model, ct) is { } price) prices[model] = price;
        }
        return prices;
    }

    public static bool IsPrice(decimal? input, decimal? output) =>
        (input is null && output is null) || (input is > 0 and <= Highest && output is > 0 and <= Highest);

    /// <summary>Kept per model, so another model never inherits this one's price; nothing given = the known price again.
    /// The caller saves.</summary>
    public static async Task StoreAsync(AppDbContext db, string model, decimal? input, decimal? output, CancellationToken ct)
    {
        var setting = await db.AppSettings.FindAsync([KeyPrefix + model], ct);
        if (input is not { } per || output is not { } outPer)
        {
            if (setting is not null) db.AppSettings.Remove(setting);
            return;
        }
        var value = string.Create(CultureInfo.InvariantCulture, $"{per}|{outPer}");
        if (setting is null) db.AppSettings.Add(new AppSetting { Key = KeyPrefix + model, Value = value });
        else setting.Value = value;
    }

    private static decimal? Amount(string text) =>
        decimal.TryParse(text, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var value) && value > 0 ? value : null;
}

/// <summary>What reads took, summed: <c>Requests</c> of them.</summary>
public sealed record ReadTokens(long Requests, long Input, long CacheRead, long CacheWrite, long Output)
{
    public ReadTokens Plus(ReadTokens more) =>
        new(Requests + more.Requests, Input + more.Input, CacheRead + more.CacheRead, CacheWrite + more.CacheWrite, Output + more.Output);

    public ReadTokens Halved() => new(Requests / 2, Input / 2, CacheRead / 2, CacheWrite / 2, Output / 2);
}

/// the measured tokens of a read per route and model, kept across a restart in the settings; counts only
public static class ReaderAverages
{
    public const string KeyPrefix = "receiptAi.average.";

    /// a restart loses at most this many reads of the average
    public const int SaveEvery = 10;

    /// past this many reads the older half weighs half, so the average follows a changed prompt
    private const int Window = 200;

    // the provider bills what is written to its cache a quarter above the input price
    private const decimal CacheWriteWeight = 1.25m;

    private static string KeyOf(string route, string model) => $"{KeyPrefix}{route}.{model}";

    private static async Task<ReadTokens?> StoredAsync(AppDbContext db, string route, string model, CancellationToken ct)
    {
        var setting = await db.AppSettings.FindAsync([KeyOf(route, model)], ct);
        return setting is null ? null : JsonSerializer.Deserialize<ReadTokens>(setting.Value);
    }

    /// <summary>The first read of a model is kept at once, so an estimate is there after any restart; then one in ten.</summary>
    public static async Task SaveDueAsync(AppDbContext db, ReaderUsage usage, CancellationToken ct)
    {
        foreach (var (route, model) in usage.Unsaved())
        {
            using var turn = await KeyedLock.AcquireAsync(KeyOf(route, model), ct);
            var stored = await StoredAsync(db, route, model, ct);
            if (usage.UnsavedOf(route, model) is not { } fresh || (stored is not null && fresh.Requests < SaveEvery)) continue;
            var sum = stored?.Requests >= Window ? stored.Halved().Plus(fresh) : stored?.Plus(fresh) ?? fresh;
            var value = JsonSerializer.Serialize(sum);
            if (await db.AppSettings.FindAsync([KeyOf(route, model)], ct) is { } setting) setting.Value = value;
            else db.AppSettings.Add(new AppSetting { Key = KeyOf(route, model), Value = value });
            await db.SaveChangesAsync(ct);
            usage.Saved(route, model, fresh);
        }
    }

    /// <summary>One read of this route with this model; null without a measured read or without a price. From above: a
    /// token read back from the provider's cache costs far less than the input price it is counted at here.</summary>
    public static async Task<ReadCost?> CostAsync(AppDbContext db, ReaderUsage usage, string route, string model, CancellationToken ct)
    {
        if (await ReaderPrices.OfAsync(db, model, ct) is not { } price) return null;
        var stored = await StoredAsync(db, route, model, ct);
        var fresh = usage.UnsavedOf(route, model);
        var measured = stored is not null && fresh is not null ? stored.Plus(fresh) : stored ?? fresh;
        if (measured is not { Requests: > 0 }) return null;
        var input = measured.Input + measured.CacheRead + measured.CacheWrite * CacheWriteWeight;
        var perRead = (input * price.Input + measured.Output * price.Output) / 1_000_000m / measured.Requests;
        return new ReadCost(ReaderPrices.Currency, Math.Round(perRead, 6, MidpointRounding.ToPositiveInfinity));
    }
}
