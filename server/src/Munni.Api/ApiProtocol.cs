namespace Munni.Api;

// bump Version with CLIENT_PROTOCOL (apps/web/src/lib/protocol.ts) when the sync/API contract changes.
// raise MinClient only when an OLD client would misbehave, not just miss a feature
public static class ApiProtocol
{
    // v2 (#148 r3): the txSeen entity — a v2 client's push would 400 on a v1 server
    // v3 (#546): the family default accounts retire on the client
    // v3 (#569): GET /sync/heads — a v3 client's round asks it instead of pulling every space
    // v3 (#494/#504): plan one-offs and the events segment — a v2 client misreads both
    // v4 (#557): a plan subject's row holds the period's own funding, what rolled over is derived on the client
    // v5 (#606): GET /sync/{space}/bootstrap answers in pages — a v5 client takes them for a space it does not hold yet
    // v6 (#630): a receipt's photo and invoices are receiptFile rows, the receipt names them
    // v7 (#648): a receipt lives in its connection's feed (or the scans feed) and a space's link only names it
    // v8: a bank behind an aggregator is fetched by the relay alone, within the bank's daily budget
    // v9 (#727): an event lives in a scope of its own that its spaces reach; (#238): a merged account reads as the
    // one it went into, and an account takes its rows from one primary connection
    // v10: a receipt keeps the reader's answer per line, one for every space, asked a receipt at a time
    public const int Version = 10;
    /// <summary>oldest client protocol this server still speaks — v10: a v9
    /// client keeps a receipt's answers by line name, where no app reads
    /// them any more, and asks for a route that is gone</summary>
    public const int MinClient = 10;
}
