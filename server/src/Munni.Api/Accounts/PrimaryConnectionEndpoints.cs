using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Sync;
using Munni.Api.Validation;

namespace Munni.Api.Accounts;

public sealed record ChoosePrimaryRequest(Guid SourceId);

/// <summary>When the chosen connection became the primary: the app names its history line after it.</summary>
public sealed record ChoosePrimaryResponse(DateTimeOffset? Since);

/// several connections may feed one account; its holders pick which one the account takes its rows from
public static class PrimaryConnectionEndpoints
{
    public static void MapPrimaryConnections(this IEndpointRouteBuilder app)
    {
        app.MapGroup("").RequireAuthorization().WithSafeRouteParams()
            .MapPost("/feeds/{feedSpaceId}/accounts/{accountId}/primary", ChooseAsync);
    }

    // a holder whose reading is capped at what the feed held does not steer what lands in it after that
    private static async Task<IResult> ChooseAsync(
        string feedSpaceId, string accountId, ChoosePrimaryRequest request, HttpContext http, AppDbContext db, SpaceEventBroadcaster events, CancellationToken ct)
    {
        var me = http.GetUserId();
        var feed = await db.FeedSpaces.FindAsync([feedSpaceId], ct);
        // one answer for a feed that is not there and one that is not the caller's
        if (feed is null || await FeedHolders.HoldingOfAsync(db, feed, me, ct) != FeedHolders.Holding.Uncapped) return Results.NotFound();

        var (choice, sources) = await AccountSourceBook.ChooseAsync(db, feedSpaceId, accountId, request.SourceId, DateTimeOffset.UtcNow, ct);
        var chosen = sources.FirstOrDefault(s => s.Id == request.SourceId);
        switch (choice)
        {
            case AccountSourceBook.Choice.Unknown:
                return Results.NotFound();
            case AccountSourceBook.Choice.NotLive:
                return Refused("source_not_live");
            case AccountSourceBook.Choice.Unverified:
                return Refused("source_unverified");
            case AccountSourceBook.Choice.AlreadyPrimary:
                return Results.Ok(new ChoosePrimaryResponse(chosen?.PrimarySince));
            default:
                await AccountSourceView.WriteAsync(db, feedSpaceId, accountId, sources, ct);
                await db.SaveChangesAsync(ct);
                events.Publish(feedSpaceId);
                return Results.Ok(new ChoosePrimaryResponse(chosen?.PrimarySince));
        }
    }

    private static IResult Refused(string code) => Results.Json(new { error = code }, statusCode: StatusCodes.Status409Conflict);
}
