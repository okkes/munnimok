using Connector.Kit.AgentProtocol;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;
using Microsoft.Extensions.DependencyInjection;

namespace Connector.Api.Tests.Infrastructure;

internal static class Leases
{
    // one host and one queue serve every class, oldest first: a sign-in another test left waiting is handed out before this one
    public static async Task<LeasedJob?> OwnLoginAsync(IServiceScope scope, string agentId, string provider, string jobId, TimeSpan ttl)
    {
        ArgumentNullException.ThrowIfNull(scope);

        var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();

        for (var attempt = 0; attempt < 25; attempt++)
        {
            var leased = await queue.TryLeaseAsync(
                agentId, null, new AgentCapabilities { Providers = [provider] }, [JobKind.Login], ttl, CancellationToken.None);

            if (leased is null || leased.JobId == jobId) return leased;
        }

        return null;
    }
}
