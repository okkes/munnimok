using System.Text.Json;
using System.Text.Json.Nodes;
using Munni.Api.Data;
using Munni.Api.Owed;

namespace Munni.Api.Connectors;

/// <summary>A connector session this API has forgotten and the control plane still has to end. It names the session, so a
/// new sign-in to the same bank or shop is never ended by it.</summary>
public sealed class ConnectorEnds(ConnectorClient client, SubjectMinter minter, ILogger<ConnectorEnds> logger) : IOwedStepHandler
{
    public const string StepKind = "connector-end";

    /// <param name="Provider">the party</param>
    /// <param name="Bundle">the pointer the relay kept to sign out with; never a bundle only a device holds</param>
    /// <param name="Subject">whose it is at the control plane, where no row here says so any more</param>
    private sealed record Detail(string Provider, string? Bundle, string? Subject = null);

    public string Kind => StepKind;

    /// <summary>Written with the caller's save, the one that forgets the session.</summary>
    public static Task OweAsync(AppDbContext db, ConnectorSession session, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(session);
        return OwedSteps.OweAsync(db, new OwedStep
        {
            Kind = StepKind,
            Key = session.Id,
            UserId = session.UserId,
            DetailJson = JsonSerializer.Serialize(new Detail(session.Provider, session.KeptBundle)),
        }, now, ct);
    }

    /// <summary>The same for a session only the control plane still has, known here by its pseudonyms alone.</summary>
    public static Task OweAsync(AppDbContext db, string sessionId, string provider, string subject, DateTimeOffset now, CancellationToken ct) =>
        OwedSteps.OweAsync(db, new OwedStep { Kind = StepKind, Key = sessionId, DetailJson = JsonSerializer.Serialize(new Detail(provider, null, subject)) }, now, ct);

    public Task<StepAnswer> TryAsync(OwedStep step, CancellationToken ct) => TryAsync(step, null, null, ct);

    /// <param name="step">the end that is owed</param>
    /// <param name="bundle">what a device holds to sign out with, for this try alone</param>
    /// <param name="answered">hears what the control plane said of an end it carried out</param>
    /// <param name="ct">ends the try</param>
    public async Task<StepAnswer> TryAsync(OwedStep step, string? bundle, Action<JsonObject>? answered, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(step);
        var detail = JsonSerializer.Deserialize<Detail>(step.DetailJson!)!;
        try
        {
            var reply = await client.DeleteAsync($"v1/{detail.Provider}/sessions/{step.Key}", new ConnectorCall
            {
                Subject = detail.Subject ?? minter.For(step.UserId!.Value),
                Body = new WireDisconnect(bundle ?? detail.Bundle),
            }, ct);
            if (reply.IsSuccess)
            {
                answered?.Invoke(reply.Object);
                return new StepAnswer(StepEnd.Done);
            }
            // the control plane no longer has it: nothing to end
            if (IsGone(reply)) return new StepAnswer(StepEnd.Done, reply.Error!.Code);
            var code = reply.Error?.Code ?? "-";
            logger.LogWarning("a connector session of {Provider} was not ended ({Code}); it is asked again", detail.Provider, code);
            // a gateway's answer, or a control plane that is starting: nobody there took the request
            return new StepAnswer(code == MunniSide.Code ? StepEnd.Away : StepEnd.Refused, code);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "a connector session of {Provider} could not be ended: the control plane did not answer; it is asked again", detail.Provider);
            return new StepAnswer(StepEnd.Away);
        }
    }

    internal static bool IsGone(ConnectorReply reply) => reply.Error?.Code is "unsupported_resource" or "session_expired";
}
