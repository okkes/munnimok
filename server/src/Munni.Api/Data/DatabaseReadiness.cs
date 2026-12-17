namespace Munni.Api.Data;

public static class ReadinessEndpoint
{
    // Docker and the apps ask /health, which must not fail with the database
    public static void MapReadiness(this IEndpointRouteBuilder app) =>
        app.MapGet("/health/ready", async (DatabaseReadiness readiness, CancellationToken ct) =>
        {
            var database = await readiness.AnswersAsync(ct);
            return Results.Json(
                new { status = database ? "ok" : "unready", build = Environment.GetEnvironmentVariable("BUILD_NUMBER") ?? "dev", database },
                statusCode: database ? StatusCodes.Status200OK : StatusCodes.Status503ServiceUnavailable);
        }).AllowAnonymous();
}

public sealed class DatabaseReadiness(IServiceScopeFactory scopes, TimeSpan? patience = null)
{
    /// <summary>shorter than the cockpit waits for the whole answer, so a silent database is named as such</summary>
    private readonly TimeSpan _patience = patience ?? TimeSpan.FromSeconds(3);

    // a server that accepts the connection and then says nothing holds the driver past any cancellation:
    // the question is left behind with a context of its own, never the request's
    public async Task<bool> AnswersAsync(CancellationToken ct)
    {
        try
        {
            return await AskAsync().WaitAsync(_patience, ct);
        }
        catch (TimeoutException)
        {
            return false;
        }
    }

    private async Task<bool> AskAsync()
    {
        await using var scope = scopes.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.CanConnectAsync(CancellationToken.None);
    }
}
