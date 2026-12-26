using System.Globalization;
using Munni.Api.Data;

namespace Munni.Api.Sync;

// #752: the version check was the app's alone, and an app whose question to /health got no answer synced anyway — an
// outdated one skipped rows of kinds it did not know, for good. The sync routes ask it themselves: no number or an old
// one is 426 with the minimum, which the app shows as its update screen
public sealed class ClientProtocolFilter : IEndpointFilter
{
    public const string Error = "client-outdated";

    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        if (!Speaks(http.Request.Headers[ApiProtocol.Header].FirstOrDefault()))
        {
            return Results.Json(new { error = Error, minClientProtocol = ApiProtocol.MinClient }, statusCode: StatusCodes.Status426UpgradeRequired);
        }
        // every sync answer names the database it comes from: a device acts on none that names another than it holds
        var db = http.RequestServices.GetRequiredService<AppDbContext>();
        var current = await RestoreGenerations.CurrentAsync(db, http.RequestAborted);
        http.Response.Headers[RestoreGenerations.Header] = current;
        // and a request that names another is refused whole: a push from a worker that has not heard yet would otherwise
        // be kept before its device has settled what the put-back database lost
        var held = http.Request.Headers[RestoreGenerations.Header].FirstOrDefault();
        if (!string.IsNullOrEmpty(held) && !string.Equals(held, current, StringComparison.Ordinal))
        {
            return Results.Json(new { error = RestoreGenerations.Moved }, statusCode: StatusCodes.Status409Conflict);
        }
        return await next(context);
    }

    internal static bool Speaks(string? named) =>
        int.TryParse(named, NumberStyles.None, CultureInfo.InvariantCulture, out var protocol) && protocol >= ApiProtocol.MinClient;
}
