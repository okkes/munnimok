using System.Text.Json.Nodes;
using Munni.Api.Accounts;

namespace Munni.Api.Connectors;

internal sealed record WireRunPlaces(IReadOnlyList<string> SessionIds);

/// where the control plane's own job history says each session's runs ran, for runs fetched before pages carried ran_on
public static class ConnectorRunPlaces
{
    /// <summary>The most sessions the control plane places in one call.</summary>
    public const int Batch = 500;

    public static RunPlaces? From(IServiceProvider services)
    {
        ArgumentNullException.ThrowIfNull(services);
        return services.GetService<ConnectorClient>() is { } client ? (ids, ct) => AskAsync(client, ids, ct) : null;
    }

    public static async Task<IReadOnlyDictionary<string, string?>> AskAsync(
        ConnectorClient client, IReadOnlyCollection<string> sessionIds, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(client);
        ArgumentNullException.ThrowIfNull(sessionIds);
        var places = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (var batch in sessionIds.Distinct(StringComparer.Ordinal).Chunk(Batch))
        {
            var reply = await client.PostAsync("v1/admin/sessions/ran-on", new ConnectorCall { Body = new WireRunPlaces(batch) }, ct);
            if (!reply.IsSuccess) throw new ConnectorReplyException(reply);
            foreach (var session in (reply.Object["sessions"] as JsonArray ?? []).OfType<JsonObject>())
            {
                if (session.Text("session_id") is { } id) places[id] = session.Text("ran_on");
            }
        }
        return places;
    }
}
