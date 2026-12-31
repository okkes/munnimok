using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Owed;

namespace Munni.Api.Connectors;

/// <summary>A connection put on hold while the control plane may still be at work for it: its runs go on from step to step by
/// themselves, so it has to be told. The session stays, and how far a shop's receipts are in stays on the row.</summary>
public sealed class ConnectorStops(AppDbContext db, ConnectorClient client, SubjectMinter minter, TimeProvider time, ILogger<ConnectorStops> logger) : IOwedStepHandler
{
    public const string StepKind = "connector-stop";

    public string Kind => StepKind;

    /// <summary>Written with the caller's save, the one that puts the connection on hold.</summary>
    public static Task OweAsync(AppDbContext db, ConnectorSession session, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(session);
        return OwedSteps.OweAsync(db, new OwedStep { Kind = StepKind, Key = session.Id, UserId = session.UserId }, now, ct);
    }

    public async Task<StepAnswer> TryAsync(OwedStep step, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(step);
        // kept by its owner before this got through: its work is wanted again. Or gone, and then its end takes the work along
        var held = await db.ConnectorSessions.AsNoTracking()
            .Where(s => s.Id == step.Key && s.HeldAt != null).Select(s => new { s.Provider, s.UserId }).FirstOrDefaultAsync(ct);
        if (held is null) return new StepAnswer(StepEnd.Done);
        try
        {
            var reply = await client.PostAsync($"v1/{held.Provider}/sessions/{step.Key}/stop", new ConnectorCall
            {
                Subject = minter.For(held.UserId),
                // the owner can speak while this is on its way: what is asked for from here on is not meant
                Body = new WireStop(time.GetUtcNow()),
            }, ct);
            if (reply.IsSuccess) return new StepAnswer(StepEnd.Done);
            if (ConnectorEnds.IsGone(reply)) return new StepAnswer(StepEnd.Done, reply.Error!.Code);
            var code = reply.Error?.Code ?? "-";
            logger.LogWarning("the work of a held {Provider} connection was not stopped ({Code}); it is asked again", held.Provider, code);
            return new StepAnswer(code == MunniSide.Code ? StepEnd.Away : StepEnd.Refused, code);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "the work of a held {Provider} connection could not be stopped: the control plane did not answer; it is asked again", held.Provider);
            return new StepAnswer(StepEnd.Away);
        }
    }
}

internal sealed record WireStop(DateTimeOffset Before);
