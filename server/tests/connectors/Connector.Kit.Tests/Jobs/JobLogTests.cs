using Xunit;
using Connector.Kit.Jobs;
using Connector.Kit.Normalization;

namespace Connector.Kit.Tests.Jobs;

public sealed class JobLogTests
{
    private static readonly DateOnly From = new(2026, 9, 1);
    private static readonly DateOnly To = new(2026, 9, 30);

    private static Account Account(string? iban = null, string? masked = null, AccountType type = AccountType.Current) => new()
    {
        Id = "acc_1",
        ExternalId = "x1",
        Type = type,
        DisplayName = "Everyday",
        Currency = "EUR",
        Iban = iban,
        MaskedNumber = masked,
    };

    [Fact]
    public void A_step_is_said_once_and_only_where_it_means_something_to_the_person()
    {
        var log = new JobLog();

        log.Step(JobStep.AgentAssigned);
        log.Step(JobStep.OpeningProvider);
        log.Step(JobStep.OpeningProvider);
        log.Step(JobStep.Authenticating);
        log.Step(JobStep.Parsing);
        log.Step(JobStep.Finalizing);
        log.Step(JobStep.LoggingOut);

        Assert.Equal([JobLogKind.Opening, JobLogKind.SigningIn, JobLogKind.LoggingOut], log.Lines.Select(line => line.Kind));
    }

    [Fact]
    public void Looking_in_general_gives_way_to_the_line_that_says_where()
    {
        var log = new JobLog();

        log.Step(JobStep.Downloading);
        Assert.Equal([JobLogKind.Searching], log.Lines.Select(line => line.Kind));

        log.Step(JobStep.SelectingAccounts);
        log.Step(JobStep.Downloading);
        Assert.Equal([JobLogKind.FindingAccounts], log.Lines.Select(line => line.Kind));

        var direct = new JobLog();
        direct.Step(JobStep.Downloading);
        direct.Fetching(account: null, From, To);
        Assert.Equal([JobLogKind.Fetching], direct.Lines.Select(line => line.Kind));
    }

    [Theory]
    [InlineData("NL02INGB0009876543", null, "6543")]
    [InlineData(null, "•••• 0042", "0042")]
    [InlineData(null, "42", "42")]
    [InlineData(null, "••••", null)]
    [InlineData(null, null, null)]
    public void An_account_is_named_by_its_last_characters_only(string? iban, string? masked, string? expected)
    {
        var log = new JobLog();

        log.Fetching(Account(iban, masked), From, To);
        log.Fetched(Account(iban, masked), 7);

        Assert.All(log.Lines, line => Assert.Equal(expected, line.Account));
        Assert.Equal((From, To), (log.Lines[0].From!.Value, log.Lines[0].To!.Value));
        Assert.Equal(7, log.Lines[1].Count);
    }

    [Fact]
    public void An_account_without_a_number_is_named_by_its_kind()
    {
        var log = new JobLog();

        log.Fetching(Account(type: AccountType.Savings), From, To);
        log.Fetched(Account(type: AccountType.Savings), 3);
        log.Fetching(Account(iban: "NL02INGB0009876543", type: AccountType.Savings), From, To);
        log.Fetching(account: null, From, To);

        Assert.Equal([AccountType.Savings, AccountType.Savings, null, null], log.Lines.Select(line => line.Type));
        Assert.Equal([null, null, "6543", null], log.Lines.Select(line => line.Account));
    }

    [Fact]
    public void A_log_stops_growing_at_its_cap()
    {
        var log = new JobLog();

        for (var i = 0; i <= JobLog.MaximumLines; i++) log.Fetched(account: null, i);

        Assert.Equal(JobLog.MaximumLines, log.Lines.Count);
    }
}
