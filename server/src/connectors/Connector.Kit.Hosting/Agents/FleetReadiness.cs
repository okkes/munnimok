using System.Data.Common;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Manifests;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Connector.Kit.Hosting.Agents;

public sealed class FleetReadiness(IServiceScopeFactory scopes)
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(3);

    /// is one of the environment's own pooled agents online; null = the database did not answer.
    /// A database that accepts and then says nothing holds the driver past any cancellation: the question is left behind
    /// with a context of its own, never the request's
    public async Task<bool?> AskAsync(DateTimeOffset now, CancellationToken ct)
    {
        try
        {
            return await OnItsOwnAsync(now).WaitAsync(Patience, ct);
        }
        // the execution strategy wraps the driver's own error in an InvalidOperationException
        catch (Exception ex) when (ex is TimeoutException or DbException or InvalidOperationException { InnerException: DbException })
        {
            return null;
        }
    }

    private async Task<bool> OnItsOwnAsync(DateTimeOffset now)
    {
        await using var scope = scopes.CreateAsyncScope();
        return await OnlineAsync(scope.ServiceProvider.GetRequiredService<ConnectorDbContext>(), now);
    }

    /// a household's agent never counts
    public static Task<bool> OnlineAsync(ConnectorDbContext db, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(db);
        var since = AgentLiveness.OnlineSince(now);
        return db.Agents.AsNoTracking().AnyAsync(a => a.Class == AgentClass.Pooled && !a.Revoked && a.LastHeartbeatAt > since);
    }
}
