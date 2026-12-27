using System.Data.Common;
using Connector.Kit.Hosting.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace Connector.Kit.Hosting.Agents;

public sealed class FleetReadiness(IServiceScopeFactory scopes, IOptions<ConnectorOptions> options)
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(3);

    /// is one of the environment's own pooled agents online; null = the database did not answer.
    /// A database that accepts and then says nothing holds the driver past any cancellation: the question is left behind
    /// with a context of its own, never the request's
    public async Task<bool?> AskAsync(DateTimeOffset now, CancellationToken ct)
    {
        var asked = OnItsOwnAsync(now);
        // left behind it still ends, on an error nobody would look at: seen here, or it is filed as one that got away
        _ = asked.ContinueWith(
            static left => _ = left.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
        try
        {
            return await asked.WaitAsync(Patience, ct);
        }
        // the execution strategy wraps the driver's own error in an InvalidOperationException
        catch (Exception ex) when (ex is TimeoutException or DbException or InvalidOperationException { InnerException: DbException })
        {
            return null;
        }
    }

    // a catch filter decides with this and cannot wait any other way (DatabaseOutage)
    public bool DatabaseAnswers(DateTimeOffset now) => AskAsync(now, CancellationToken.None).GetAwaiter().GetResult() is not null;

    private async Task<bool> OnItsOwnAsync(DateTimeOffset now)
    {
        await using var scope = scopes.CreateAsyncScope();
        return await OnlineAsync(scope.ServiceProvider.GetRequiredService<ConnectorDbContext>(), options.Value.EffectiveFleetSubjects, now);
    }

    /// a household's agent never counts, whatever class it declares: the fleet is who enrolled it
    public static Task<bool> OnlineAsync(ConnectorDbContext db, IReadOnlyList<string> fleetSubjects, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(fleetSubjects);
        var since = AgentLiveness.OnlineSince(now);
        return db.Agents.AsNoTracking().AnyAsync(
            a => a.OwnerSubject != null && fleetSubjects.Contains(a.OwnerSubject) && !a.Revoked && a.LastHeartbeatAt > since);
    }
}
