using BankConnector.Adapters;
using Connector.Kit.Hosting.Endpoints;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;

namespace Connector.Api.Tests;

// the days a bank is asked for are the caller's since, widened by the party's settlement lag in the kit, as every party's
// are; the bank adapter asks what it was handed
public sealed class BankWindowTests
{
    private static readonly DateTimeOffset Now = new(2026, 7, 26, 12, 0, 0, TimeSpan.Zero);

    private static readonly DateOnly Today = DateOnly.FromDateTime(Now.UtcDateTime);

    private static ProviderManifest Bank() =>
        BankAdapters.MockFleet().Select(a => a.Describe()).Single(m => string.Equals(m.Id, "mock-bank-simple", StringComparison.Ordinal));

    private static FetchWindow Asked(string? since, string? until = null)
    {
        var manifest = Bank();
        var query = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal);
        if (since is not null) query["since"] = [since];
        if (until is not null) query["until"] = [until];
        var bound = ParamBinder.Bind(manifest, manifest.Resource(BankResources.Transactions)!, query, Now);
        return BankWindow.Resolve(bound, manifest, Today);
    }

    [Fact]
    public void A_since_reaches_the_bank_widened_by_the_settlement_lag_once()
    {
        var lag = Bank().Limits.SettlementLagDays;

        var window = Asked("2026-07-20");

        Assert.Equal(14, lag);
        Assert.Equal(new DateOnly(2026, 7, 20).AddDays(-lag), window.From);
        Assert.Equal(Today, window.To);
    }

    [Fact]
    public void A_pass_over_older_history_keeps_its_until_and_is_widened_below_its_since_alone()
    {
        var window = Asked("2026-03-01", "2026-05-01");

        Assert.Equal(new DateOnly(2026, 3, 1).AddDays(-Bank().Limits.SettlementLagDays), window.From);
        Assert.Equal(new DateOnly(2026, 5, 1), window.To);
    }

    [Fact]
    public void The_floor_the_relay_sends_for_a_first_sync_stays_the_floor()
    {
        var floor = Today.AddDays(-Bank().Resource(BankResources.Transactions)!.MaxHistoryDays!.Value);

        Assert.Equal(floor, Asked(floor.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture)).From);
    }

    [Fact]
    public void Without_any_since_the_adapter_asks_its_own_default_days()
    {
        Assert.Equal(Today.AddDays(-BankWindow.DefaultSinceDays), Asked(since: null).From);
    }
}
