namespace Munni.Api.Data;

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
