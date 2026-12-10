using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;
using Microsoft.EntityFrameworkCore;

namespace Connector.Kit.Hosting.Agents;

/// where a run happened, told by how its machine was enrolled (the code it used, the operator's fleet list) and never by
/// the class an agent declares about itself, which it rewrites on every heartbeat
public static class RunPlace
{
    /// <summary>The control plane itself, the operator's fleet, or a hosted private slot.</summary>
    public const string Environment = "environment";

    /// <summary>A machine a person enrolled for themselves.</summary>
    public const string OwnMachine = "own_machine";

    /// null when the run never reached a machine, or the machine's enrolment names nobody
    public static string? Of(string? agentId, AgentRow? agent, ConnectorOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        if (agentId is null) return null;
        if (string.Equals(agentId, InlineJobRunner.AgentId, StringComparison.Ordinal)) return Environment;
        if (agent is null) return null;
        if (agent.Hosted || options.IsFleet(agent.OwnerSubject)) return Environment;
        return agent.OwnerSubject is null ? null : OwnMachine;
    }

    public static async Task<string?> OfJobAsync(ConnectorDbContext db, ConnectorOptions options, JobRow job, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(job);
        if (job.AgentId is null || string.Equals(job.AgentId, InlineJobRunner.AgentId, StringComparison.Ordinal))
        {
            return Of(job.AgentId, null, options);
        }

        var agent = await db.Agents.AsNoTracking().FirstOrDefaultAsync(a => a.Id == job.AgentId, ct);
        return Of(job.AgentId, agent, options);
    }

    /// one run on a person's own machine is enough to have fed the session from there, so it outweighs any number on the
    /// environment's; a run whose machine cannot be told leaves the session untold
    public static async Task<IReadOnlyDictionary<string, string?>> OfSessionsAsync(
        ConnectorDbContext db, ConnectorOptions options, IReadOnlyCollection<string> sessionIds, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(sessionIds);
        var asked = sessionIds.Distinct(StringComparer.Ordinal).ToList();
        var runs = await db.Jobs.AsNoTracking()
            .Where(j => asked.Contains(j.SessionId) && j.State == JobState.Succeeded && j.AgentId != null)
            .Select(j => new { j.SessionId, j.AgentId })
            .Distinct()
            .ToListAsync(ct);
        var agentIds = runs.Select(r => r.AgentId!).Distinct(StringComparer.Ordinal).ToList();
        var agents = await db.Agents.AsNoTracking()
            .Where(a => agentIds.Contains(a.Id))
            .ToDictionaryAsync(a => a.Id, StringComparer.Ordinal, ct);

        var places = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (var session in asked)
        {
            var seen = runs.Where(r => r.SessionId == session).Select(r => Of(r.AgentId, agents.GetValueOrDefault(r.AgentId!), options)).ToList();
            places[session] = Combined(seen);
        }

        return places;
    }

    private static string? Combined(IReadOnlyCollection<string?> places)
    {
        if (places.Contains(OwnMachine)) return OwnMachine;
        return places.Count > 0 && places.All(p => p == Environment) ? Environment : null;
    }
}
