using System.Collections.Concurrent;
using Connector.Kit;
using Connector.Kit.Adapters;
using Connector.Kit.Errors;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Normalization;
using Connector.Kit.Security;

namespace Connector.Api.Tests.Infrastructure;

// a shop with a long history whose sign-in is good for one fetch: each one spends the token it was handed and issues the
// next, and a spent token ends the session, as Albert Heijn's and Lidl's refresh tokens do
internal sealed class ShopDoor : HttpMessageHandler
{
    public const string Host = "history-store.test";

    // the one address behind the platform's client in a test: no real party is ever asked
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
        request.RequestUri?.Host == Host
            ? Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK))
            : throw new HttpRequestException("a test asks no party on the internet");
}

internal sealed class HistoryStoreAdapter : IProviderAdapter
{
    public const string ProviderId = "test-history-store";
    public const string ReceiptsResource = "receipts";
    public const int HistoryDays = 700;

    /// <summary>One receipt every so many days, counted back from today.</summary>
    public const int EveryDays = 7;

    public const int Cap = 20;

    private static readonly ProviderManifest Contract = Build();

    private static readonly ConcurrentDictionary<string, int> Issued = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<string, (int AfterReads, ErrorCode Code, int Times)> Refusals = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<(string SessionId, int AfterReads), TaskCompletionSource> Gates = new();
    private static readonly ConcurrentDictionary<(string SessionId, int Read), TaskCompletionSource> Answers = new();
    private static readonly ConcurrentDictionary<(string SessionId, int Read), ErrorCode> Breaks = new();
    private static readonly ConcurrentDictionary<string, ConcurrentQueue<ResourceRequest>> Reads = new(StringComparer.Ordinal);

    /// <summary>The windows a session was read in, in order.</summary>
    public static IReadOnlyList<ResourceRequest> ReadsOf(string sessionId) =>
        Reads.TryGetValue(sessionId, out var reads) ? [.. reads] : [];

    /// <summary>The fetch that follows so many reads of the session ends on this code, once, or as often as its job is tried.</summary>
    public static void Refuse(string sessionId, int afterReads, ErrorCode code, int times = 1) => Refusals[sessionId] = (afterReads, code, times);

    /// <summary>Holds the session's fetches until the returned source is completed.</summary>
    public static TaskCompletionSource Hold(string sessionId) => HoldAfter(sessionId, Always);

    /// <summary>Holds the one fetch that follows so many reads of the session until the returned source is completed.</summary>
    public static TaskCompletionSource HoldAfter(string sessionId, int afterReads) =>
        Gates[(sessionId, afterReads)] = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>The session's read of that number spends its sign-in and is answered only when the returned source is completed.</summary>
    public static TaskCompletionSource HoldAnswer(string sessionId, int read) =>
        Answers[(sessionId, read)] = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>The session's read of that number spends its sign-in, hands out the next one and then ends on this code.</summary>
    public static void BreakAfterRenewal(string sessionId, int read, ErrorCode code) => Breaks[(sessionId, read)] = code;

    private const int Always = -1;

    public static IReadOnlyList<DateOnly> Days(DateOnly today, DateOnly since, DateOnly until) =>
        [.. Enumerable.Range(0, (HistoryDays / EveryDays) + 1).Select(n => today.AddDays(-n * EveryDays)).Where(d => d >= since && d <= until)];

    public ProviderManifest Describe() => Contract;

    public Task<LoginResult> LoginAsync(IJobContext ctx, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(ctx);
        ctx.CredentialSubmitted();
        Issued[ctx.SessionId] = 0;
        return Task.FromResult(new LoginResult
        {
            Material = Token(0),
            Account = new ProviderAccount { DisplayName = "History Test Store", ExternalId = "history-user" },
        });
    }

    public async Task<FetchResult> FetchAsync(IJobContext ctx, ResourceRequest request, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(ctx);
        ArgumentNullException.ThrowIfNull(request);

        if (Gates.TryGetValue((ctx.SessionId, Always), out var gate) || Gates.TryGetValue((ctx.SessionId, ReadsOf(ctx.SessionId).Count), out gate))
        {
            await gate.Task.WaitAsync(ct);
        }
        if (Refusals.TryGetValue(ctx.SessionId, out var refusal) && ReadsOf(ctx.SessionId).Count == refusal.AfterReads)
        {
            if (refusal.Times > 1) Refusals[ctx.SessionId] = refusal with { Times = refusal.Times - 1 };
            else Refusals.TryRemove(ctx.SessionId, out _);
            throw new ConnectorException(refusal.Code, "refused by the test");
        }

        // through the platform's own client, which is where a run that was ended is held back
        using (var door = await ctx.Http.GetAsync(new Uri($"https://{ShopDoor.Host}/receipts"), ct)) door.EnsureSuccessStatusCode();
        var current = Issued[ctx.SessionId];
        if (ctx.Material?.RefreshToken != Token(current).RefreshToken) throw ConnectorException.SessionExpired("a spent token");
        Issued[ctx.SessionId] = current + 1;
        Reads.GetOrAdd(ctx.SessionId, _ => new ConcurrentQueue<ResourceRequest>()).Enqueue(request);
        var read = ReadsOf(ctx.SessionId).Count;
        if (Answers.TryGetValue((ctx.SessionId, read), out var answer)) await answer.Task.WaitAsync(ct);
        if (Breaks.TryRemove((ctx.SessionId, read), out var code))
        {
            await ctx.RenewedAsync(Token(current + 1), ct);
            throw new ConnectorException(code, "broken off by the test");
        }

        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var days = Days(today, request.Since ?? DateOnly.MinValue, request.Until ?? today);
        return new FetchResult
        {
            Receipts = [.. days.Take(Cap).Select(day => Receipt(ctx.SessionId, day))],
            RefreshedMaterial = Token(current + 1),
            Complete = days.Count <= Cap,
            Via = "test:history",
        };
    }

    public Task LogoutAsync(IJobContext ctx, CancellationToken ct) => Task.CompletedTask;

    private static SessionMaterial Token(int number) => new() { AccessToken = $"history-access-{number}", RefreshToken = $"history-refresh-{number}" };

    private static Receipt Receipt(string sessionId, DateOnly day)
    {
        var externalId = $"hist-{day:yyyy-MM-dd}";
        var total = new Money(1000 + (day.DayNumber % 100), "EUR");
        return new Receipt
        {
            Id = Ids.ForRecord(Ids.Receipt, sessionId, externalId),
            ExternalId = externalId,
            Merchant = new Merchant { Id = ProviderId, Name = "History Test Store" },
            PurchasedAt = new DateTimeOffset(day.ToDateTime(new TimeOnly(12, 0)), TimeSpan.Zero),
            Total = total,
            Payment = new ReceiptPayment { Method = "card" },
            Items = [new ReceiptItem { Name = "Basket", Quantity = 1, Total = total }],
        };
    }

    private static ProviderManifest Build() => new()
    {
        Id = ProviderId,
        Name = "History Test Store",
        Kind = ProviderKind.Store,
        Country = "NL",
        ManifestVersion = 1,
        Runtime = ProviderRuntime.Http,
        Agent = AgentRequirement.Inline,
        UnattendedFetch = true,
        SecretCustody = SecretCustody.Client,
        WebSupport = WebSupport.Ephemeral,
        Auth = new AuthSpec
        {
            Flow = AuthFlow.Password,
            Steps =
            [
                new AuthStep
                {
                    Id = "credentials",
                    LabelKey = "connect.step.credentials",
                    Fields =
                    [
                        new FieldSpec { Key = "username", Type = FieldType.Text, LabelKey = "connect.field.username" },
                        new FieldSpec { Key = "password", Type = FieldType.Password, Secret = true, LabelKey = "connect.field.password" },
                    ],
                },
            ],
            Session = new SessionSpec { TtlSeconds = 2_592_000, Refreshable = true, RotatesOnUse = true },
            Reauth = new ReauthSpec { Cheap = true, TriggerCodes = ["session_expired"] },
        },
        Resources =
        [
            new ResourceSpec
            {
                Id = ReceiptsResource,
                Returns = ResourceShape.Receipt,
                Params =
                [
                    new ParamSpec { Key = "since", Type = ParamType.Date, Required = true },
                    new ParamSpec { Key = "until", Type = ParamType.Date },
                    new ParamSpec { Key = "include", Type = ParamType.Enum, Values = ["items"], Multi = true },
                ],
                MaxHistoryDays = HistoryDays,
                MaxRecordsPerFetch = Cap,
                TypicalDurationSeconds = 1,
            },
        ],
        Limits = new ProviderLimits { MinIntervalSeconds = 60, MaxHistoryDays = HistoryDays },
    };
}
