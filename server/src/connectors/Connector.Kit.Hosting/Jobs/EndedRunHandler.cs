using Connector.Kit.Errors;
using Connector.Kit.Hosting.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Connector.Kit.Hosting.Jobs;

/// <summary>Which inline run the requests of the current flow belong to.</summary>
internal static class InlineRun
{
    private static readonly AsyncLocal<string?> Current = new();

    public static string? JobId
    {
        get => Current.Value;
        set => Current.Value = value;
    }
}

/// an inline run that was ended asks the party nothing more. The request already on its way is let through: its answer can
/// hold the only copy of a sign-in the party renewed with it
public sealed class EndedRunHandler(IServiceScopeFactory scopes, ILogger<EndedRunHandler> logger) : DelegatingHandler
{
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (InlineRun.JobId is { } jobId && await HasEndedAsync(jobId, cancellationToken).ConfigureAwait(false))
        {
            throw new ConnectorException(ErrorCode.WorkHeld, $"job '{jobId}' was ended; nothing more is asked");
        }
        return await base.SendAsync(request, cancellationToken).ConfigureAwait(false);
    }

    private async Task<bool> HasEndedAsync(string jobId, CancellationToken ct)
    {
        try
        {
            using var scope = scopes.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();
            return !await db.Jobs.AsNoTracking().AnyAsync(j => j.Id == jobId && j.LeaseOwner == InlineJobRunner.AgentId, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            // a database that does not answer for a moment says nothing about the run
            logger.LogDebug(ex, "job {JobId}: whether it still stands could not be read", jobId);
            return false;
        }
    }
}
