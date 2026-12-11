using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Connectors;

public sealed record StandInConnectionCount(int Connections, int People);

// counted, never changed: what a person connected before their environment stopped offering stand-ins stays theirs to remove
public static class StandInConnections
{
    // every stand-in party's id carries it; the manifest's own flag needs the control plane, which a start may not reach
    internal const string IdPrefix = "mock-";

    public static async Task<StandInConnectionCount> CountAsync(AppDbContext db, bool offered, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        var owners = await db.ConnectorSessions
            .Where(s => s.Provider.StartsWith(IdPrefix))
            .Select(s => s.UserId)
            .ToListAsync(ct);
        var count = new StandInConnectionCount(owners.Count, owners.Distinct().Count());
        var level = offered || count.Connections == 0 ? LogLevel.Information : LogLevel.Warning;
        if (logger.IsEnabled(level))
        {
            logger.Log(
                level,
                "stand-in parties: {Connections} connection(s) of {People} person(s); this environment {Offer} them to people",
                count.Connections, count.People, offered ? "offers" : "does not offer");
        }
        return count;
    }
}
