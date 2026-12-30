using System.Net;
using System.Net.Http.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Tests.Connectors;

/// <summary>#829: a backup put back lists the bank and shop connections of that night. One removed since is ended again, at
/// the control plane too, so nothing is fetched from it; one that stands goes on.</summary>
public class RestoredConnectionTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string MockBank = "mock-bank-simple";
    private const string Generation = "29990101T000000Z-run4-1";

    private sealed class Before(AccessState state) : IAccessBefore
    {
        public Task<AccessState> ReadAsync(string database, CancellationToken ct) => Task.FromResult(state);
    }

    [Fact]
    public async Task A_connection_removed_after_the_backup_is_ended_again_and_one_that_stands_goes_on()
    {
        var ct = TestContext.Current.CancellationToken;
        const string sub = "restored-connections";
        using var client = factory.ClientFor(sub);
        foreach (var connection in new[] { "conn-ended", "conn-kept" })
        {
            using var login = await client.PostAsJsonAsync($"/connectors/{MockBank}/login", new
            {
                connectionId = connection,
                inputs = new Dictionary<string, string> { ["username"] = "shopper", ["password"] = "not-a-real-password" },
            }, ct);
            Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        }
        // a restored database has members; this one test server may have none yet
        using var pushed = await client.PostAsJsonAsync(
            "/sync/space_restored/push",
            new PushRequest("dev", [new SyncOpDto(Guid.NewGuid().ToString(), "space_restored", "space", "space_restored", new(), "000000100-0000-dev")]), ct);
        Assert.Equal(HttpStatusCode.OK, pushed.StatusCode);
        var ended = factory.Read(db => db.ConnectorSessions.Single(s => s.ConnectionId == "conn-ended").Id);
        var kept = factory.Read(db => db.ConnectorSessions.Single(s => s.ConnectionId == "conn-kept").Id);
        factory.Write(db =>
        {
            db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.KeyPrefix + Generation, Value = RestoreGenerations.Rollback });
            db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.BeforePrefix + Generation, Value = "munni__before_run4-1" });
        });

        using var scope = factory.Services.CreateScope();
        var live = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var night = await LiveAccess.ReadAsync(live, ct);
        var since = night with
        {
            Connections = [.. night.Connections!.Where(c => c.ConnectionId != "conn-ended")],
            AccountRefs = [.. night.AccountRefs!.Where(r => r.ConnectionId != "conn-ended")],
        };
        var carried = await new RestoreAccessCarry(
            live, new Before(since), scope.ServiceProvider.GetRequiredService<AccountDeletion>(),
            scope.ServiceProvider.GetRequiredService<ConnectorDisconnector>(), TimeProvider.System, NullLogger.Instance).RunOnceAsync(ct);

        Assert.Equal(1, carried!.Done[AccessKinds.Connections]);
        Assert.Equal([kept], factory.Read(db => db.ConnectorSessions.Select(s => s.Id).ToList()));
        await ActivatorUtilities.CreateInstance<Munni.Api.Owed.OwedStepService>(factory.Services).RunOnceAsync(ct);
        Assert.Equal(Connector.Kit.Sessions.SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(ended));
        Assert.NotEqual(Connector.Kit.Sessions.SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(kept));
    }
}
