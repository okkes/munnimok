namespace Munni.Api;

// bump Version with CLIENT_PROTOCOL (apps/web/src/lib/protocol.ts) when the sync/API contract changes.
// raise MinClient only when an OLD client would misbehave, not just miss a feature
public static class ApiProtocol
{
    /// <summary>the app's protocol on every request it sends; the sync routes refuse one that names none or an old one</summary>
    public const string Header = "X-Munni-Protocol";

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
    // v11 (#752): the app names its protocol on every request and the sync routes check it
    // v12 (#795): a disconnected shop connection stays as an ended record with its receipts
    // v13 (#793): a hand-kept account's balance is its opening plus its own rows, never a stored total
    // v14 (#799): an amount is kept in the minor units of its own currency, a row in one without two decimals says so
    // v15 (#797): a person's share of the sync server answers "later" (429) or "never as it is" (413) in one shape
    // v16 (#797): a receipt's total or a line's price may be missing, and a figure that was worked out says so
    // v17 (#804): a reimbursement between two currencies holds an amount for each of its two payments
    // v18 (#804): a recurring cost, an event's estimate and a shared payment's receipts name their own currency, and
    // a payment's row on an account kept in another currency is in that account's
    // v19 (#820): the entry the app makes on a hand-kept account for a payment has an id of the payment and the account.
    // (#804) an account names one currency for good, and a payment its bank states none for is kept in its account's
    // v20 (#829): every sync answer names the database it comes from, and a database put back from a backup has a new
    // name; GET /sync/generation lists the restores
    // v21 (#841): a graph is a row of its own kind and its ticks are fields of their own, as are those of
    // "All expenses"; the server moves the old lists once
    // v22 (#865): six picks of a space are fields of their own per member, moved once by the server; (#858) what a
    // space files a receipt line under is a row of its own kind
    // v23 (#874): seven more answers of a row are fields of their own per member, and hiding a block or a segment is
    // a field of its own beside the order, moved once by the server
    // v24 (#888): the copy of a connection's sign-in that a person's devices share is written with the copy it was
    // compared with, and a write that names another one is refused
    public const int Version = 24;
    /// <summary>oldest client protocol this server still speaks — v24: a v23
    /// client writes the shared copy of a sign-in without naming the one it compared with, is refused once a copy
    /// exists, and leaves the person's other devices on a sign-in the shop has already replaced</summary>
    public const int MinClient = 24;
}
