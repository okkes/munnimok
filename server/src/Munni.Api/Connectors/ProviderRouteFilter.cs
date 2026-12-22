namespace Munni.Api.Connectors;

/// the relay forwards a provider as a path word under the api's own token, which also opens the operator's routes;
/// the control plane's own first words are therefore no providers, or one would be answered by a route that is nobody's
public sealed class ProviderRouteFilter : IEndpointFilter
{
    private static readonly HashSet<string> PathWords = new(StringComparer.OrdinalIgnoreCase)
    {
        "admin", "agents", "private-agents", "providers", "status", "health",
    };

    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        if (context.HttpContext.Request.RouteValues.TryGetValue("provider", out var named)
            && named is string provider && PathWords.Contains(provider))
        {
            return Results.BadRequest(new { error = "malformed route parameter" });
        }

        return await next(context);
    }
}
