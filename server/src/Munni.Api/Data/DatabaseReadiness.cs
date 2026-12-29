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

    /// <summary>half of what the app gives /health at its start: the answer still arrives, without what the database adds</summary>
    public static readonly TimeSpan HealthPatience = TimeSpan.FromMilliseconds(1500);

    public Task<bool> AnswersAsync(CancellationToken ct) =>
        SaidAsync(db => db.Database.CanConnectAsync(CancellationToken.None), false, _patience, ct);

    // a catch filter decides with this and cannot wait any other way (DatabaseOutage)
    public bool Answers() => AnswersAsync(CancellationToken.None).GetAwaiter().GetResult();

    /// <summary>What the database adds to an answer that is given with or without it; <paramref name="unsaid"/> when it
    /// does not come in time.</summary>
    public async Task<T> SaidAsync<T>(Func<AppDbContext, Task<T>> question, T unsaid, TimeSpan patience, CancellationToken ct)
    {
        // a server that accepts the connection and then says nothing holds the driver past any cancellation:
        // the question is left behind with a context of its own, never the request's
        var asked = OnItsOwnAsync(question);
        // left behind it still ends, on an error nobody would look at: seen here, or it is filed as one that got away
        _ = asked.ContinueWith(
            static left => _ = left.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
        try
        {
            return await asked.WaitAsync(patience, ct);
        }
        catch (TimeoutException)
        {
            return unsaid;
        }
    }

    private async Task<T> OnItsOwnAsync<T>(Func<AppDbContext, Task<T>> question)
    {
        await using var scope = scopes.CreateAsyncScope();
        return await question(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }
}
