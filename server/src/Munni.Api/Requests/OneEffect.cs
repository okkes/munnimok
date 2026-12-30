using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Munni.Api.Auth;
using Munni.Api.Data;

namespace Munni.Api.Requests;

/// a change that made a second thing, or undid what happened since, when a lost answer made somebody ask twice: the app
/// sends a key per intent and keeps it across its tries. A request without a key is served as ever
public static class OneEffect
{
    public const string Header = "Idempotency-Key";

    /// <summary>The change was saved, and what was answered to it is not known.</summary>
    public const string TakenCode = "already-taken";

    public static RouteHandlerBuilder WithOneEffect(this RouteHandlerBuilder builder) =>
        builder.AddEndpointFilter((context, next) => RunAsync(context, next, string.Empty));

    /// <summary>For an endpoint whose question is also in its body.</summary>
    public static RouteHandlerBuilder WithOneEffect<TBody>(this RouteHandlerBuilder builder) where TBody : class =>
        builder.AddEndpointFilter((context, next) => RunAsync(context, next, JsonSerializer.Serialize(context.Arguments.OfType<TBody>().FirstOrDefault())));

    private static async ValueTask<object?> RunAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next, string body)
    {
        var http = context.HttpContext;
        var key = http.Request.Headers[Header].ToString();
        if (key.Length == 0) return await next(context);
        if (!RequestOutcomes.IsKey(key)) return Results.BadRequest(new { error = "invalid idempotency key" });

        var db = http.RequestServices.GetRequiredService<AppDbContext>();
        var user = http.GetUserId();
        var asked = RequestOutcomes.AskedMark(http.Request.Method, $"{http.Request.Path}{http.Request.QueryString}", body);
        // a second ask waits for the first one's answer
        using var held = await KeyedLock.AcquireAsync($"one-effect:{user}:{key}", http.RequestAborted);
        var kept = await db.RequestOutcomes.AsNoTracking().FirstOrDefaultAsync(o => o.UserId == user && o.RequestKey == key, http.RequestAborted);
        if (kept is not null) return AnswerOf(kept, asked);

        var now = http.RequestServices.GetRequiredService<TimeProvider>().GetUtcNow();
        // in the endpoint's own unit of work: its first save writes the change and the key together, or neither
        var row = new RequestOutcome { UserId = user, RequestKey = key, Asked = asked, At = now };
        db.RequestOutcomes.Add(row);
        var result = await next(context);
        await SettleAsync(http, db, row, result);
        return result;
    }

    private static IResult AnswerOf(RequestOutcome kept, string asked)
    {
        if (kept.Asked != asked) return Results.BadRequest(new { error = "the key was used for another request" });
        if (kept.Status is not { } status) return Results.Json(new { error = TakenCode }, statusCode: StatusCodes.Status409Conflict);
        return kept.BodyJson is { } json ? Results.Content(json, "application/json", statusCode: status) : Results.StatusCode(status);
    }

    // past the change: a caller who hung up meanwhile is the one who asks again, so nothing here follows their cancel
    private static async Task SettleAsync(HttpContext http, AppDbContext db, RequestOutcome row, object? result)
    {
        var entry = db.Entry(row);
        if (result is not IStatusCodeHttpResult { StatusCode: >= 200 and < 300 and var status })
        {
            // a refusal changed nothing: the same intent may be asked again once what refused it is gone
            if (entry.State == EntityState.Added) entry.State = EntityState.Detached;
            else if (entry.State != EntityState.Detached)
            {
                db.RequestOutcomes.Remove(row);
                await db.SaveChangesAsync(CancellationToken.None);
            }
            return;
        }
        row.Status = status;
        if (result is IValueHttpResult { Value: { } value })
        {
            row.BodyJson = JsonSerializer.Serialize(value, value.GetType(), http.RequestServices.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions);
        }
        if (entry.State == EntityState.Detached) db.RequestOutcomes.Add(row);
        await db.SaveChangesAsync(CancellationToken.None);
        await RequestOutcomes.ForgetOldAsync(db, row.At, CancellationToken.None);
    }
}
