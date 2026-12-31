using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

/// <summary>#878: nobody is let in on who had access at a backup until what was taken away since is taken away again.</summary>
public sealed class RestoreGateTests : IDisposable
{
    private const string Generation = "20261204T090000Z-run9-1";
    private static readonly DateTimeOffset Restored = new(2026, 12, 4, 9, 0, 0, TimeSpan.Zero);

    private readonly string _name = $"gate-{Guid.NewGuid():N}";
    private readonly OwnDatabaseFactory _writer;
    private readonly List<OwnDatabaseFactory> _starts = [];

    public RestoreGateTests() => _writer = new OwnDatabaseFactory(_name);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        foreach (var start in _starts) start.Dispose();
        _writer.Dispose();
    }

    private Task<int> SaveAsync(params object[] rows) => _writer.InDb(async db =>
    {
        db.AddRange(rows);
        return await db.SaveChangesAsync(Ct);
    });

    private static AppSetting Row(string prefix, string value = "x") => new() { Key = prefix + Generation, Value = value };

    private static AppSetting Carried(params string[] unread) => Row(
        RestoreGenerations.CarriedPrefix,
        JsonSerializer.Serialize(new AccessCarried(Restored, unread.Length == 0, new Dictionary<string, int>(), new Dictionary<string, int>(), unread, 0)));

    private static AppSetting SignInsCarried(params string[] unread) =>
        Row(RestoreGenerations.SignInsCarriedPrefix, JsonSerializer.Serialize(new SignInsCarried(Restored, new Dictionary<string, int>(), unread)));

    /// a start of the api on the database as it stands: a process keeps to what it found once it lets people in
    private OwnDatabaseFactory Start()
    {
        var start = new OwnDatabaseFactory(_name);
        _starts.Add(start);
        return start;
    }

    private static async Task<HttpStatusCode> AskAsync(OwnDatabaseFactory start)
    {
        using var client = start.ClientFor("ada");
        using var answer = await client.GetAsync("/sync/heads", Ct);
        if (answer.StatusCode == HttpStatusCode.ServiceUnavailable) Assert.Equal(TimeSpan.FromSeconds(30), answer.Headers.RetryAfter!.Delta);
        return answer.StatusCode;
    }

    [Fact]
    public async Task People_wait_until_both_passes_have_written_their_last_row_and_need_no_new_start()
    {
        await SaveAsync(Row(RestoreGenerations.KeyPrefix, "recover"), Row(RestoreGenerations.BeforePrefix), Row(RestoreGenerations.SignInsBeforePrefix));
        var api = Start();
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync(api));
        await SaveAsync(Carried());
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync(api));
        await SaveAsync(SignInsCarried());
        Assert.Equal(HttpStatusCode.OK, await AskAsync(api));
    }

    [Fact]
    public async Task What_is_still_owed_to_other_services_keeps_nobody_waiting()
    {
        await SaveAsync(
            Row(RestoreGenerations.KeyPrefix, "recover"), Row(RestoreGenerations.BeforePrefix), Carried(),
            new Owed.OwedStep { Kind = Auth.SignInEnds.StepKind, Key = "person:bo" });
        Assert.Equal(HttpStatusCode.OK, await AskAsync(Start()));
    }

    [Fact]
    public async Task The_mark_written_on_the_server_itself_lets_people_in_at_once()
    {
        await SaveAsync(Row(RestoreGenerations.KeyPrefix, "recover"), Row(RestoreGenerations.BeforePrefix));
        var api = Start();
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync(api));
        // of an earlier restore: it says nothing about this one
        await SaveAsync(new AppSetting { Key = RestoreGenerations.OpenPrefix + "20261101T090000Z-run1-1", Value = "yes" });
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync(api));
        await SaveAsync(Row(RestoreGenerations.OpenPrefix));
        Assert.Equal(HttpStatusCode.OK, await AskAsync(api));
    }

    [Theory]
    [InlineData(AccessKinds.Memberships, false)]
    [InlineData(AccessKinds.Devices, false)]
    [InlineData(AccessKinds.Connections, true)]
    [InlineData(AccessKinds.Notifications, true)]
    public async Task A_finished_pass_that_could_not_read_a_permission_in_force_lets_nobody_in(string unread, bool letsIn)
    {
        await SaveAsync(Row(RestoreGenerations.KeyPrefix, "recover"), Row(RestoreGenerations.BeforePrefix), Carried(unread));
        Assert.Equal(letsIn ? HttpStatusCode.OK : HttpStatusCode.ServiceUnavailable, await AskAsync(Start()));
    }

    [Fact]
    public async Task Roles_that_could_not_be_read_in_the_sign_in_service_hold_people_out_and_are_said_once()
    {
        await SaveAsync(Row(RestoreGenerations.KeyPrefix, "recover"), Row(RestoreGenerations.SignInsBeforePrefix), SignInsCarried(SignInKinds.Roles, SignInKinds.Invitations));
        var lines = new List<string>();
        using var logging = LoggerFactory.Create(log => log.AddProvider(new Kept(lines)));
        var gate = new RestoreGate(logging.CreateLogger<RestoreGate>());
        for (var i = 0; i < 3; i++) Assert.False(await _writer.InDb(async db => await gate.IsOpenAsync(db, Ct)));
        Assert.Contains(SignInKinds.Roles, Assert.Single(lines), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_server_made_anew_or_restored_by_an_older_procedure_has_nothing_to_wait_for(bool madeAnew)
    {
        await SaveAsync(Row(RestoreGenerations.KeyPrefix, "recover"));
        if (madeAnew) await SaveAsync(Row(RestoreGenerations.HoldPrefix, "connections"));
        Assert.Equal(HttpStatusCode.OK, await AskAsync(Start()));
    }

    [Theory]
    [InlineData(-1, false, false)]
    [InlineData(1, false, true)]
    [InlineData(1, true, false)]
    public async Task A_restore_people_have_worked_on_since_does_not_shut_them_out_later(int hoursAfter, bool disconnected, bool letsIn)
    {
        await SaveAsync(
            Row(RestoreGenerations.KeyPrefix, "recover"), Row(RestoreGenerations.BeforePrefix),
            new UserDevice { Id = "bo-phone", UserId = Guid.NewGuid(), LastSeenAt = Restored.AddHours(hoursAfter), RevokedAt = disconnected ? Restored.AddHours(hoursAfter) : null });
        Assert.Equal(letsIn ? HttpStatusCode.OK : HttpStatusCode.ServiceUnavailable, await AskAsync(Start()));
    }

    private sealed class Kept(List<string> lines) : ILoggerProvider, ILogger
    {
        public ILogger CreateLogger(string categoryName) => this;

        public void Dispose()
        {
            // nothing is held
        }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Error;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (IsEnabled(logLevel)) lines.Add(formatter(state, exception));
        }
    }
}
