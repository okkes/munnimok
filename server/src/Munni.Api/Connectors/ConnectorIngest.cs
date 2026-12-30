using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;
using Munni.Currency;

namespace Munni.Api.Connectors;

public sealed record ConnectorIngestCounts(int Receipts, int Accounts, int Transactions, int Positions, int Dropped)
{
    public static ConnectorIngestCounts None { get; } = new(0, 0, 0, 0, 0);

    public int Records => Receipts + Accounts + Transactions + Positions;

    public ConnectorIngestCounts Plus(ConnectorIngestCounts other) => new(
        Receipts + other.Receipts,
        Accounts + other.Accounts,
        Transactions + other.Transactions,
        Positions + other.Positions,
        Dropped + other.Dropped);
}

/// <summary>Who fetched, through which connection, and where the control plane says the run ran (<c>ran_on</c>).</summary>
public sealed record ConnectorFetch(Guid UserId, string Provider, string ProviderName, string ConnectionId, string? RanOn = null);

public sealed record ConnectorIngestResult(
    ConnectorIngestCounts Counts,
    IReadOnlySet<string> TouchedSpaces,
    /// <summary>The sync settles the account's earlier pending rows against these once the fetch is complete (§15).</summary>
    IReadOnlyList<ConnectorPendingTx>? Pending = null,
    // the booked rows each space shows for the first time; not counted: a reserved row (the bank rebooks it under a new
    // reference), one the feed already held, one from before the day the space shows the account from
    IReadOnlyDictionary<string, int>? Fresh = null)
{
    private static readonly Dictionary<string, int> None = [];

    public IReadOnlyList<ConnectorPendingTx> PendingRows => Pending ?? [];

    public IReadOnlyDictionary<string, int> NewBySpace => Fresh ?? None;
}

// the server acting as one more device; every op id is deterministic, so a re-fetch is a no-op
// and a crash between fetch and ack costs nothing; ingest never writes a space link: attaching is the user's step
// two connections reaching one account are one primary and a standby (AccountSources): only the primary's facts land
public sealed class ConnectorIngest(AppDbContext db, TimeProvider time, ILogger<ConnectorIngest> logger, Push.PushNotifier? notifier = null)
{
    public const string Source = "connector";

    public const string RegistryFeedRef = "REG";

    private const string AccountEntity = "account";
    private const string TransactionEntity = "transaction";
    private const string ReceiptEntity = "receipt";
    private const string ExternalIdField = "external_id";
    /// <summary>What a bank party prefixes the external id of a row the bank has not booked yet (§15).</summary>
    public const string PendingPrefix = "pending:";
    /// <summary>A row's money direction as the keyword predictor reads it (the other being <c>debit</c>).</summary>
    private const string CreditDirection = "credit";
    /// <summary>The app's account type for a card the party calls credit, revolving or deferred.</summary>
    private const string CreditAccountType = "credit";
    private const string SourceField = "source";
    private const string CurrencyField = "currency";
    private const string AmountField = "amount";
    private const string ProviderField = "provider";
    private const string NameField = "name";
    private const string TypeField = "type";
    /// <summary>#536: the account's kind as the party that feeds it states it; a row that carries one is attached as that type.</summary>
    public const string PartyTypeField = "partyType";
    private const string NoteField = "note";
    private const string BalanceField = "balanceCents";
    private const string BalanceAsOfField = "balanceAsOf";
    private const string MinorUnitsField = "minorUnits";
    private static readonly string[] LoanAmounts = ["original_amount", "monthly_amount"];

    private const int EntityIdMaximumLength = 128;

    public static readonly IReadOnlySet<string> OpenBankingProviders = new HashSet<string>(StringComparer.Ordinal) { "enablebanking", "gocardless" };

    /// <summary>The connection whose fetch wrote a row: the app tells two sources' rows of the same days apart by it.</summary>
    public const string FetchedByField = "fetchedBy";

    // worked in this order: accounts before the transactions that name them
    private static readonly string[] Shapes = [AccountEntity, TransactionEntity, ReceiptEntity, "credit_registration", "student_debt"];

    private int _counter;

    // a feed this pass joined someone to who did not hold it before, with who held it then: told once the account landed
    private readonly Dictionary<string, List<Guid>> _joined = new(StringComparer.Ordinal);

    // a page is not one shape (a transactions pass carries its accounts): records are filed by their own id prefix,
    // the resource's declared shape only stands in for a record without one
    public Task<ConnectorIngestResult> IngestAsync(
        Guid userId, string provider, string providerName, string connectionId, string shape, JsonArray records, CancellationToken ct) =>
        IngestAsync(new ConnectorFetch(userId, provider, providerName, connectionId), shape, records, ct);

    public async Task<ConnectorIngestResult> IngestAsync(ConnectorFetch fetch, string shape, JsonArray records, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(fetch);
        var (userId, provider, providerName, _, _) = fetch;
        var user = await db.Users.FindAsync([userId], ct) ?? throw new InvalidOperationException($"user {userId} missing");
        var touched = new HashSet<string>(StringComparer.Ordinal);
        var pending = new List<ConnectorPendingTx>();
        var fresh = new Dictionary<string, int>(StringComparer.Ordinal);
        var byShape = records.OfType<JsonObject>().GroupBy(r => ShapeOf(r, shape)).ToDictionary(g => g.Key, g => g.ToList());

        var counts = ConnectorIngestCounts.None;
        foreach (var kind in Shapes)
        {
            if (!byShape.Remove(kind, out var items)) continue;
            counts = counts.Plus(kind switch
            {
                AccountEntity => await AccountsAsync(user, fetch, items, touched, ct),
                TransactionEntity => await TransactionsAsync(user, provider, items, touched, pending, fresh, ct),
                ReceiptEntity => await ReceiptsAsync(user, fetch, items, touched, ct),
                "credit_registration" => await RegistrationsAsync(user, provider, items, touched, ct),
                _ => await StudentDebtsAsync(user, provider, providerName, items, touched, ct),
            });
        }
        foreach (var (unknown, items) in byShape) counts = counts.Plus(Unknown(unknown, items.Count));

        return new ConnectorIngestResult(counts, touched, pending, fresh);
    }

    internal static string ShapeOf(JsonObject record, string declared) => record.Text("id") switch
    {
        { } id when id.StartsWith("acc_", StringComparison.Ordinal) => AccountEntity,
        { } id when id.StartsWith("txn_", StringComparison.Ordinal) => TransactionEntity,
        { } id when id.StartsWith("rcp_", StringComparison.Ordinal) => ReceiptEntity,
        { } id when id.StartsWith("crd_", StringComparison.Ordinal) => "credit_registration",
        { } id when id.StartsWith("sdt_", StringComparison.Ordinal) => "student_debt",
        _ => declared,
    };

    private ConnectorIngestCounts Unknown(string shape, int count)
    {
        if (logger.IsEnabled(LogLevel.Warning))
        {
            logger.LogWarning("connector ingest: {Count} record(s) of an unknown shape '{Shape}' dropped", count, shape);
        }
        return new ConnectorIngestCounts(0, 0, 0, 0, count);
    }

    private async Task<ConnectorIngestCounts> ReceiptsAsync(
        User user, ConnectorFetch fetch, List<JsonObject> records, HashSet<string> touched, CancellationToken ct)
    {
        var (_, provider, _, connectionId, ranOn) = fetch;
        // #648: a connection's receipts are a feed of their own — a space is given this shop to read, not every shop
        var feed = await EnsurePersonalFeedAsync(user, ImportIds.ReceiptFeedRef(connectionId), ct);
        var ops = new List<SyncOpDto>();
        var dropped = 0;

        var files = new List<SyncOpDto>();
        foreach (var receipt in records)
        {
            var op = ReceiptOp(feed.Id, provider, connectionId, receipt, files);
            if (op is null) dropped++;
            else ops.Add(op);
        }

        // #630: the files before the receipts that name them — a pull cut between the two never holds a receipt that
        // points at nothing; counted by receipt: an invoice is part of the receipt it came with
        await ApplyAsync(feed, files, touched);
        var accepted = await ApplyAsync(feed, await ChangedAsync(feed, ops, ReceiptFieldsKeptApart, ct), touched);
        await ApplyAsync(feed, await LaterInvoicesAsync(feed, ops, ct), touched);
        // what the product memory may learn from: lines as this fetch wrote them, and where it ran
        await Shopping.ReceiptProvenances.NoteAsync(db, feed.Id, ops, ranOn, ct);
        return new ConnectorIngestCounts(accepted, 0, 0, 0, dropped);
    }

    // a shop adds an invoice days after the order: the content hash leaves documents out, so a receipt that gained one is
    // the op the feed already holds. Never fewer than the row names: a download that failed today is no invoice withdrawn
    private async Task<List<SyncOpDto>> LaterInvoicesAsync(Space feed, List<SyncOpDto> receipts, CancellationToken ct)
    {
        var later = new List<SyncOpDto>();
        foreach (var receipt in receipts)
        {
            if (!receipt.Fields.TryGetValue(ReceiptFileSplit.DocumentsField, out var fetched)) continue;
            var row = await db.EntityRows.FindAsync([feed.Id, ReceiptEntity, receipt.EntityId], ct);
            if (row is null || row.Deleted || ReceiptFileSplit.DocumentsNamed(row) >= fetched.GetArrayLength()) continue;
            later.Add(ReceiptFileSplit.DocumentsOp(feed.Id, receipt.EntityId, fetched, ServerHlc.Now(_counter++)));
        }
        return later;
    }

    private SyncOpDto? ReceiptOp(string feedId, string provider, string connectionId, JsonObject receipt, List<SyncOpDto> files)
    {
        var externalId = receipt.Text(ExternalIdField);
        var purchasedAt = receipt["purchased_at"]?.GetValue<DateTimeOffset>();
        if (externalId is null || purchasedAt is null) return null;
        // a receipt without a total still proves a purchase: kept with the total missing, never a zero
        var total = Money(receipt["total"]);
        var currency = total?.Currency ?? receipt.Text(CurrencyField);

        var entityId = Fit($"{ImportIds.FetchedReceiptPrefix}{provider}:{connectionId}:", externalId);
        var fields = new Dictionary<string, JsonElement>
        {
            [SourceField] = Json(provider),
            ["date"] = Json(purchasedAt.Value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)),
            [TotalCentsField] = total is { } stated ? Json(stated.Value) : Missing,
        };
        if (currency is not null) fields[CurrencyField] = Json(currency);
        fields["storeRef"] = Json($"{provider}:{externalId}");
        fields["instanceId"] = Json(connectionId);
        if (total is not null && Derived(receipt)) fields[TotalSureField] = Json(Estimated);
        if (OpenState(receipt.Text("order_state")) is { } state) fields[OrderStateField] = Json(state);
        if (receipt["merchant"] is JsonObject merchant && merchant.Text(NameField) is { } merchantName)
        {
            fields["merchant"] = Json(merchantName);
        }
        var items = receipt["items"] is JsonArray lines ? lines.OfType<JsonObject>().Select(line => ReceiptLine(line, currency)).OfType<JsonObject>().ToList() : [];
        if (items.Count > 0) fields["items"] = Json(items);
        if (receipt["payment"] is JsonObject payment) fields["payment"] = Json(ReceiptPayment(payment));
        if (receipt["reconciled"]?.GetValue<bool>() == false && Checked(total, receipt, items)) fields["reconciled"] = Json(false);
        MarkMinorUnits(fields, currency);

        var documents = Documents(feedId, entityId, receipt["documents"] as JsonArray, files);
        if (documents.Count > 0) fields[ReceiptFileSplit.DocumentsField] = Json(documents);

        return Op(feedId, ReceiptEntity, entityId, fields, Seed(entityId, receipt, fields));
    }

    private List<object> Documents(string feedId, string receiptId, JsonArray? documents, List<SyncOpDto> files)
    {
        var listed = new List<object>();
        foreach (var document in documents?.OfType<JsonObject>() ?? [])
        {
            // its place among the documents the receipt keeps: one left out takes no place
            if (Document(feedId, receiptId, listed.Count, document, files) is { } entry) listed.Add(entry);
        }
        return listed;
    }

    /// <summary>What the receipt says about a document; what the document holds goes to a file of its own (#630),
    /// as a data URL so the browser opens it without a decoding step.</summary>
    private object? Document(string feedId, string receiptId, int place, JsonObject document, List<SyncOpDto> files)
    {
        var mediaType = document.Text("media_type");
        var content = document.Text("content_base64");
        if (mediaType is null || content is null) return null;
        // named as a device names it (feedIds.ts receiptFileId)
        var fileId = ImportIds.ReceiptFileId(receiptId, ImportIds.ReceiptDocumentSlot(place));
        files.Add(ReceiptFileSplit.FileOp(feedId, receiptId, fileId, $"data:{mediaType};base64,{content}", ServerHlc.Now(_counter++)));
        return new
        {
            kind = document.Text("kind") ?? "invoice",
            mime = mediaType,
            name = document.Text(NameField),
            filename = document.Text("filename"),
            sizeBytes = document["size_bytes"]?.GetValue<int>(),
            fileId,
        };
    }

    /// <summary>A line as the app draws it; a kind other than a product rides along so a breakdown can say what a line was.
    /// A line whose price is missing is kept for its name, its total an explicit null.</summary>
    private static JsonObject? ReceiptLine(JsonObject line, string? currency)
    {
        var name = line.Text(NameField);
        if (name is null) return null;
        var total = Money(line["total"]);
        var unit = Money(line["unit_price"]);
        var exact = ExactPrice.Read(line.Text("unit_price_exact"));
        var discount = line["discount"] as JsonObject;
        var drawn = JsonSerializer.SerializeToNode(new
        {
            name,
            qty = line["quantity"]?.GetValue<decimal>(),
            // a price finer than a cent is no amount to some readers, which then send it exact alone
            unitCents = unit?.Value ?? (exact is { } alone ? ExactPrice.Times(alone, 1, currency) : null),
            unitExact = exact is { } price ? ExactPrice.Finer(price, unit?.Currency ?? currency) : null,
            totalCents = total?.Value,
            // what came off this very line: without it the lines add up to more than the receipt charged
            discountCents = Money(discount?["amount"])?.Value,
            discountLabel = discount?.Text("label"),
            kind = line.Text("kind") is { } kind && kind != "product" ? kind : null,
            // a null is left out: a line that names neither is written, and hashed, exactly as before
            productId = Shopping.ProductCategoryCache.ProductIdOf(line.Text("product_id")),
            unit = Shopping.ReceiptReadCheck.UnitOf(line.Text("quantity_unit")),
            sure = total is not null && Derived(line) ? Estimated : null,
        }, JsonWeb)!.AsObject();
        if (total is null) drawn[TotalCentsField] = null;
        return drawn;
    }

    /// <summary>Where an order stands when it is no completed purchase; a word munni does not know is never read as one.
    /// Null for a confirmed order and for a shop that states nothing: the row then carries no state.</summary>
    private static string? OpenState(string? stated) => stated switch
    {
        null or "" or "confirmed" => null,
        "pending" or "cancelled" or "refunded" => stated,
        _ => "unknown",
    };

    private static bool Derived(JsonObject record) => record["total_is_derived"]?.GetValue<bool>() == true;

    // the lines-add-up verdict holds only for a stated total and lines that all have a price: a staged result from an
    // older control plane also says false for a total it summed itself
    private static bool Checked((long Value, string Currency)? total, JsonObject receipt, List<JsonObject> items) =>
        total is not null && !Derived(receipt) && items.TrueForAll(item => item[TotalCentsField] is not null);

    private static object ReceiptPayment(JsonObject payment) => new
    {
        method = payment.Text("method"),
        accountTail = payment.Text("card_last4") ?? payment.Text("iban_tail"),
    };

    private async Task<ConnectorIngestCounts> AccountsAsync(
        User user, ConnectorFetch fetch, List<JsonObject> records, HashSet<string> touched, CancellationToken ct)
    {
        var (_, provider, _, connectionId, ranOn) = fetch;
        var written = 0;
        var dropped = 0;
        var pass = new AccountPass(user, provider, connectionId, time.GetUtcNow(), records.Count(IsNamedWallet) == 1, ranOn);

        // a second connection reaching these accounts is kept beside the first as a standby, never ended for it
        foreach (var account in records)
        {
            var landed = await AccountAsync(pass, account, touched, ct);
            if (landed is null)
            {
                dropped++;
                continue;
            }
            written += landed.Accepted;
        }

        return new ConnectorIngestCounts(0, written, 0, 0, dropped);
    }

    private sealed record AccountLanding(int Accepted);

    private sealed record AccountPass(User User, string Provider, string ConnectionId, DateTimeOffset Now, bool OneWallet, string? RanOn);

    private static bool IsNamedWallet(JsonObject account) =>
        string.IsNullOrWhiteSpace(account.Text("iban")) && account.Text("identity") is { Length: > 0 };

    // Accepted is zero when this minute already wrote the same row, which a transactions pass carrying its accounts does
    private async Task<AccountLanding?> AccountAsync(AccountPass pass, JsonObject account, HashSet<string> touched, CancellationToken ct)
    {
        var (user, provider, connectionId, now, _, ranOn) = pass;
        var id = account.Text("id");
        var externalId = account.Text(ExternalIdField);
        if (id is null || externalId is null) return null;
        // an account the person dropped while its consent lives on: the party still lists it, the relay leaves it alone
        if (await db.ConnectorAccountRefs.AnyAsync(a => a.Id == id && a.Excluded, ct)) return new AccountLanding(0);

        var iban = account.Text("iban");
        var identity = account.Text("identity") is { Length: > 0 } stated ? stated : null;
        var accountRef = string.IsNullOrWhiteSpace(iban)
            ? await CardRefAsync(pass, id, externalId, identity, ct)
            : ImportIds.Normalize(iban);
        var isIban = !accountRef.StartsWith("CONN:", StringComparison.Ordinal);
        var verified = AccountSourceBook.Classify(provider, ranOn).Proof == SourceProofs.Verified;
        var feed = isIban
            ? await EnsureIbanFeedAsync(user, accountRef, verified, ct)
            : await EnsurePersonalFeedAsync(user, accountRef, ct);
        var accountEntityId = await AccountEntityIdAsync(feed.Id, accountRef, isIban);
        var currency = await AccountCurrencyAsync(provider, feed.Id, accountEntityId, account, ct);

        var reference = new ConnectorAccountRef
        {
            Id = id,
            UserId = user.Id,
            Provider = provider,
            ExternalId = externalId,
            ConnectionId = connectionId,
            AccountRef = accountRef,
            FeedSpaceId = feed.Id,
            AccountEntityId = accountEntityId,
            Currency = currency,
            SeenAt = now,
            Identity = identity,
        };
        // remembered first: a lead this fetch takes over hands its reserved rows to the references the account has
        await RememberAccountAsync(reference, ct);
        var recorded = await AccountSourceBook.RecordFetchAsync(
            db, new AccountSourceBook.Fetch(feed.Id, accountEntityId, user.Id, provider, connectionId, ranOn), now, ct);
        var accepted = 0;
        if (recorded.Mine.Role == SourceRoles.Primary)
        {
            var fields = await AccountFieldsAsync(reference, account, ct);
            foreach (var (name, value) in AccountSourceView.Fields(recorded.Sources)) fields[name] = value;
            // minute-grained seed per party: a balance refresh re-emits, a same-minute retry is a no-op
            var op = Op(feed.Id, AccountEntity, accountEntityId, fields, $"conn:{accountEntityId}:{provider}:{now:yyyy-MM-ddTHH:mm}");
            accepted = await ApplyAsync(feed, await NamedCurrencyOpAsync(reference, ct) is { } named ? [op, named] : [op], touched);
        }
        else if (await AccountSourceView.WriteAsync(db, feed.Id, accountEntityId, recorded.Sources, ct))
        {
            // a standby's balance and name are not the account's: only who stands by is news
            touched.Add(feed.Id);
        }
        await db.SaveChangesAsync(ct);
        if (_joined.Remove(feed.Id, out var holders))
        {
            touched.UnionWith(await HolderNotices.JoinedAsync(db, notifier, (feed.Id, accountEntityId), user, holders, ct));
        }
        return new AccountLanding(accepted);
    }

    // a card or wallet's external id is per session, so each new consent filed the same wallet as a new account (#491).
    // an earlier ref with the same identity lends its reference
    private async Task<string> CardRefAsync(AccountPass pass, string id, string externalId, string? identity, CancellationToken ct)
    {
        var (user, provider, _, _, _, _) = pass;
        var perSession = $"CONN:{provider}:{externalId}";
        if (identity is null) return perSession;
        var known = await db.ConnectorAccountRefs
            .Where(a => a.UserId == user.Id && a.Provider == provider && (a.Id == id || a.Identity == identity))
            .Select(a => new { a.Id, a.AccountRef, a.SeenAt })
            .ToListAsync(ct);
        var own = known.Find(a => a.Id == id);
        if (own is not null) return own.AccountRef;
        return known.OrderByDescending(a => a.SeenAt).Select(a => a.AccountRef).FirstOrDefault()
               ?? await ContinuedWalletAsync(pass, identity, ct)
               ?? $"CONN:{provider}:{identity}";
    }

    // a consent from before identities were read states no wallet identity: one unnamed wallet behind the connection and
    // one in the pass count as the same, anything else cannot be told apart; it is named from here on
    private async Task<string?> ContinuedWalletAsync(AccountPass pass, string identity, CancellationToken ct)
    {
        if (!pass.OneWallet) return null;
        var unnamed = await db.ConnectorAccountRefs
            .Where(a => a.UserId == pass.User.Id && a.Provider == pass.Provider && a.ConnectionId == pass.ConnectionId
                        && a.Identity == null && a.AccountRef.StartsWith("CONN:"))
            .ToListAsync(ct);
        if (unnamed is not [{ Excluded: false } earlier]) return null;
        earlier.Identity = identity;
        await db.SaveChangesAsync(ct);
        return earlier.AccountRef;
    }

    // an account has one currency for good: the one its bank states for it, else the one its bank states its balance in,
    // else the one the person names in the app. Once it names one, a provider that states another does not move it, and
    // its figures in that other currency are then no balance of the account (MoneyIn leaves them out)
    private async Task<string> AccountCurrencyAsync(string provider, string feedSpaceId, string accountEntityId, JsonObject account, CancellationToken ct)
    {
        var stated = account.Text(CurrencyField) ?? "EUR";
        var existing = await db.EntityRows
            .Where(r => r.SpaceId == feedSpaceId && r.Entity == AccountEntity && r.EntityId == accountEntityId)
            .Select(r => r.DataJson)
            .FirstOrDefaultAsync(ct);
        var kept = existing is null ? null : JsonNode.Parse(existing)?.AsObject().Text(CurrencyField);
        if (CurrencyCodes.Named(kept).Length == 0)
        {
            if (CurrencyCodes.Named(stated).Length > 0) return stated;
            // only a currency the balance itself states: one this server would fill in for a figure that states none is no word of the bank
            var balanceIn = (account["balance"] as JsonObject)?[AmountField] is JsonObject figure ? figure.Text(CurrencyField) : null;
            return CurrencyCodes.Named(balanceIn).Length > 0 ? balanceIn! : kept ?? stated;
        }
        if (CurrencyCodes.Named(stated).Length == 0 || string.Equals(kept, stated, StringComparison.OrdinalIgnoreCase)) return kept!;
        if (logger.IsEnabled(LogLevel.Warning))
        {
            logger.LogWarning(
                "connector ingest {Provider}: an account kept in {KeptCurrency} was stated in {StatedCurrency}; it keeps its currency and the stated balance is left out",
                provider, kept, stated);
        }
        return kept!;
    }

    private async Task<Dictionary<string, JsonElement>> AccountFieldsAsync(ConnectorAccountRef reference, JsonObject account, CancellationToken ct)
    {
        var isIban = !reference.AccountRef.StartsWith("CONN:", StringComparison.Ordinal);
        var fields = new Dictionary<string, JsonElement>
        {
            [SourceField] = Json(Source),
            ["lastSyncedAt"] = Json(reference.SeenAt.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture)),
        };
        // provider and connectionId say who fetches it: only the primary writes this op, and the source view names it
        var existing = await db.EntityRows
            .Where(r => r.SpaceId == reference.FeedSpaceId && r.Entity == AccountEntity && r.EntityId == reference.AccountEntityId)
            .Select(r => r.DataJson)
            .FirstOrDefaultAsync(ct);
        // the currency only seeds the row: written again on every fetch it would outrank the one a person named for an
        // account whose bank states none, on a phone that had no connection yet
        if (existing is null) fields[CurrencyField] = Json(reference.Currency);
        fields[ProviderField] = Json(reference.Provider);
        if (reference.ConnectionId is { } connectionId) fields["connectionId"] = Json(connectionId);
        if (isIban) fields["iban"] = Json(reference.AccountRef);
        if (account.Text("masked_number") is { } masked) fields["maskedNumber"] = Json(masked);
        if (account.Text("institution") is { Length: > 0 } institution) fields["bankId"] = Json(institution);

        AddIdentity(fields, reference, account, seedAsIban: existing is null ? isIban : null);
        MarkMinorUnits(fields, reference.Currency);
        if (account["loan"] is JsonObject loan)
        {
            BankLoanTerms.Apply(fields, existing is null ? [] : JsonNode.Parse(existing)!.AsObject(), LoanIn(loan, reference.Currency));
        }
        if (account["balance"] is JsonObject balance && MoneyIn(balance[AmountField], reference.Currency) is { } money)
        {
            fields[BalanceField] = Json(money);
            var asOf = balance["as_of"]?.GetValue<DateTimeOffset>() ?? reference.SeenAt;
            fields[BalanceAsOfField] = Json(asOf.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
        }
        return fields;
    }

    // an account that named no currency and whose bank now states one takes it right behind the value it had, so the
    // currency a person named meanwhile is the later word and stays
    private async Task<SyncOpDto?> NamedCurrencyOpAsync(ConnectorAccountRef reference, CancellationToken ct)
    {
        if (CurrencyCodes.Named(reference.Currency).Length == 0) return null;
        var existing = await db.EntityRows
            .Where(r => r.SpaceId == reference.FeedSpaceId && r.Entity == AccountEntity && r.EntityId == reference.AccountEntityId)
            .Select(r => new { r.DataJson, r.FieldVersionsJson })
            .FirstOrDefaultAsync(ct);
        if (existing is null || CurrencyCodes.Named(JsonNode.Parse(existing.DataJson)?.AsObject().Text(CurrencyField)).Length > 0) return null;
        var stamp = JsonNode.Parse(existing.FieldVersionsJson)?.AsObject().Text(CurrencyField) is { Length: > 0 } kept ? kept : ServerHlc.Floor;
        return new SyncOpDto(
            ImportIds.OpId($"account-currency:{reference.FeedSpaceId}:{reference.AccountEntityId}:{stamp}:{reference.Currency}"),
            reference.FeedSpaceId,
            AccountEntity,
            reference.AccountEntityId,
            new Dictionary<string, JsonElement> { [CurrencyField] = Json(reference.Currency) },
            ReceiptFeeds.Behind(stamp));
    }

    // name and type only seed the row (seedAsIban says there is no row yet): re-asserting them every fetch clobbered renames
    // made in the app. #536: what the party itself calls the account is stated on every fetch, apart from that seeded type
    private static void AddIdentity(Dictionary<string, JsonElement> fields, ConnectorAccountRef reference, JsonObject account, bool? seedAsIban)
    {
        if (seedAsIban is { } isIban)
        {
            fields[NameField] = Json(account.Text("display_name") ?? (isIban ? $"Bank · {reference.AccountRef[^4..]}" : "Card"));
            fields[TypeField] = Json(AccountTypeOf(account.Text(TypeField)));
        }
        if (StatedTypeOf(reference.Provider, account.Text(TypeField)) is { } stated) fields[PartyTypeField] = Json(stated);
    }

    private async Task<ConnectorIngestCounts> TransactionsAsync(
        User user, string provider, List<JsonObject> records, HashSet<string> touched,
        List<ConnectorPendingTx> pending, Dictionary<string, int> fresh, CancellationToken ct)
    {
        var accountIds = records.Select(t => t.Text("account_id")).Where(a => a is not null).Distinct().ToList();
        var known = await db.ConnectorAccountRefs
            .Where(a => a.UserId == user.Id && accountIds.Contains(a.Id))
            .ToDictionaryAsync(a => a.Id, ct);

        // every id this pass will write, so a derived row never adopts a row the pass itself lands
        var incoming = new HashSet<string>(StringComparer.Ordinal);
        foreach (var tx in records)
        {
            var account = tx.Text("account_id") is { } accountId ? known.GetValueOrDefault(accountId) : null;
            if (account is not null && tx.Text(ExternalIdField) is { } externalId) incoming.Add(TransactionIdOf(account, externalId));
        }
        var reconciler = new DerivedRowReconciler(db, incoming);
        var connections = known.Values.Select(a => a.ConnectionId).OfType<string>().Distinct(StringComparer.Ordinal).ToList();
        var batch = new TransactionBatch(await AccountSourceBook.OfConnectionsAsync(db, user.Id, provider, connections, ct));
        foreach (var tx in records) await PlaceAsync(tx, known, batch, pending, reconciler, ct);

        if (batch.Dropped > 0 && logger.IsEnabled(LogLevel.Warning))
        {
            // the account ids themselves stay out of the log: a party may use the IBAN as its id (CodeQL cs/cleartext-storage)
            logger.LogWarning(
                "connector ingest {Provider}: {Dropped} of {Total} transactions dropped — {Orphaned} name one of {Accounts} accounts this relay never saw, the rest lack an id, a date or an amount",
                provider, batch.Dropped, records.Count, batch.Orphaned, batch.OrphanAccounts);
        }
        if (batch.Waiting > 0 && logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "connector ingest {Provider}: {Waiting} of {Total} transactions left out — their account takes its rows from another connection, or not from before this one's turn",
                provider, batch.Waiting, records.Count);
        }

        // asked before the feeds are written: afterwards every row of the page is one the feed holds
        var held = await HeldRowsAsync(batch.ByFeed, ct);
        var added = 0;
        foreach (var (feedId, ops) in batch.ByFeed)
        {
            var feed = await db.Spaces.FindAsync([feedId], ct) ?? throw new InvalidOperationException($"feed {feedId} missing");
            await ApplyAsync(feed, await ChangedAsync(feed, ops, TransactionFieldsKeptApart, ct), touched);
            added += ops.Select(op => op.EntityId).Distinct(StringComparer.Ordinal).Count(id => !held.Contains((feedId, id)));
        }
        var standing = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (spaceId, metas) in batch.Overlays)
        {
            var space = await db.Spaces.FindAsync([spaceId], ct);
            if (space is null) continue;   // an attachment to a space that is gone: nothing to predict for
            await ApplyAsync(space, metas, touched);
            standing.Add(spaceId);
        }
        foreach (var spaceId in batch.Shown.Where(s => standing.Contains(s.SpaceId) && !held.Contains((s.FeedId, s.EntityId))).Select(s => s.SpaceId))
        {
            fresh[spaceId] = fresh.GetValueOrDefault(spaceId) + 1;
        }

        // #783: what the person reads as "new" is a row their account did not hold; a row fetched again with another
        // balance or text beside it is written too, and is nothing new
        return new ConnectorIngestCounts(0, 0, added, 0, batch.Dropped);
    }

    private async Task<HashSet<(string FeedId, string EntityId)>> HeldRowsAsync(
        IReadOnlyDictionary<string, List<SyncOpDto>> byFeed, CancellationToken ct)
    {
        var held = new HashSet<(string, string)>();
        foreach (var (feedId, ops) in byFeed)
        {
            var ids = ops.Select(op => op.EntityId).Distinct(StringComparer.Ordinal).ToList();
            var known = await db.EntityRows
                .Where(r => r.SpaceId == feedId && r.Entity == TransactionEntity && ids.Contains(r.EntityId))
                .Select(r => r.EntityId)
                .ToListAsync(ct);
            foreach (var id in known) held.Add((feedId, id));
        }
        return held;
    }

    private sealed record ShownRow(string SpaceId, string FeedId, string EntityId);

    private sealed record Attachment(string SpaceId, string HistoryFrom, bool Archived)
    {
        /// <summary>An archived attachment shows nothing new, and a live one nothing from before its first day.</summary>
        public bool Shows(string bookedAt) => !Archived && string.CompareOrdinal(bookedAt, HistoryFrom) >= 0;
    }

    private sealed class TransactionBatch(IReadOnlyDictionary<(string FeedSpaceId, string AccountEntityId, string ConnectionId), AccountSource> sources)
    {
        public Dictionary<string, List<SyncOpDto>> ByFeed { get; } = new(StringComparer.Ordinal);

        /// <summary>Rows a standby fetched, or the primary's from before its turn began.</summary>
        public int Waiting { get; set; }

        // a reference no source speaks for is from before sources were recorded: its rows land as they always did
        public bool Counts(ConnectorAccountRef account, string? bookedAt) =>
            account.ConnectionId is not { } connection
            || bookedAt is null
            || AccountSourceBook.Counts(sources.GetValueOrDefault((account.FeedSpaceId, account.AccountEntityId, connection)), bookedAt);

        /// <summary>The prediction overlay goes to every space the account is attached to, never to the feed (§15).</summary>
        public Dictionary<string, List<SyncOpDto>> Overlays { get; } = new(StringComparer.Ordinal);

        public Dictionary<string, List<Attachment>> SpacesOf { get; } = new(StringComparer.Ordinal);

        public HashSet<ShownRow> Shown { get; } = [];

        public int Dropped { get; set; }

        public int Orphaned { get; private set; }

        /// <summary>how many different accounts the orphaned rows name; the ids are only compared, never kept for the log</summary>
        public int OrphanAccounts { get; private set; }

        private readonly HashSet<string> _orphans = new(StringComparer.Ordinal);

        public void Orphan(string accountId)
        {
            Orphaned++;
            if (_orphans.Add(accountId)) OrphanAccounts++;
        }
    }

    private async Task PlaceAsync(
        JsonObject tx, Dictionary<string, ConnectorAccountRef> known, TransactionBatch batch, List<ConnectorPendingTx> pending,
        DerivedRowReconciler reconciler, CancellationToken ct)
    {
        var accountId = tx.Text("account_id");
        var account = accountId is null ? null : known.GetValueOrDefault(accountId);
        if (account is null || account.Excluded)
        {
            batch.Dropped++;
            if (accountId is not null && account is null)
            {
                batch.Orphan(accountId);
            }
            return;
        }
        if (!batch.Counts(account, tx.Text("booked_at")))
        {
            batch.Waiting++;
            return;
        }
        var row = await TransactionOpAsync(account, tx, reconciler, ct);
        if (row is null)
        {
            batch.Dropped++;
            return;
        }
        if (!batch.ByFeed.TryGetValue(row.Op.SpaceId, out var ops)) batch.ByFeed[row.Op.SpaceId] = ops = [];
        ops.Add(row.Op);
        if (row.Pending)
        {
            pending.Add(new ConnectorPendingTx { AccountRefId = account.Id, EntityId = row.EntityId });
            return;   // a pending row is a fact the bank may still withdraw: no opinion on it yet
        }
        await ShowInSpacesAsync(account, row, batch, ct);
    }

    private async Task ShowInSpacesAsync(ConnectorAccountRef account, TransactionRow row, TransactionBatch batch, CancellationToken ct)
    {
        if (!batch.SpacesOf.TryGetValue(account.Id, out var spaces)) batch.SpacesOf[account.Id] = spaces = await AttachedSpacesAsync(account, ct);
        foreach (var space in spaces)
        {
            if (!batch.Overlays.TryGetValue(space.SpaceId, out var metas)) batch.Overlays[space.SpaceId] = metas = [];
            metas.Add(OverlayOp(space.SpaceId, row));
            if (space.Shows(row.BookedAt)) batch.Shown.Add(new ShownRow(space.SpaceId, row.Op.SpaceId, row.EntityId));
        }
    }

    private sealed record TransactionRow(SyncOpDto Op, string EntityId, bool Pending, string Direction, string Text, string BookedAt);

    // an external id the party prefixed `pending:` is mirrored as pending (§15): the bank has not booked it, and may withdraw it
    private async Task<TransactionRow?> TransactionOpAsync(ConnectorAccountRef account, JsonObject tx, DerivedRowReconciler reconciler, CancellationToken ct)
    {
        var externalId = tx.Text(ExternalIdField);
        var bookedAt = tx.Text("booked_at");
        var amount = Money(tx[AmountField]);
        if (externalId is null || bookedAt is null || amount is null) return null;

        var entityId = TransactionIdOf(account, externalId);
        var pending = externalId.StartsWith(PendingPrefix, StringComparison.Ordinal);
        var counterparty = tx["counterparty"] as JsonObject;
        var description = tx.Text("description") ?? string.Empty;
        var merchant = counterparty?.Text(NameField);
        // an id the connector invented may have moved: the row it is the same transaction as keeps its id
        if (tx["id_is_derived"] is JsonValue derivedFlag && derivedFlag.TryGetValue<bool>(out var derived) && derived && !pending)
        {
            var merchantFace = string.IsNullOrWhiteSpace(merchant) ? Truncate(description, 40) : merchant;
            var key = DerivedRowReconciler.Key(bookedAt, amount.Value.Value, amount.Value.Currency, merchantFace);
            entityId = await reconciler.ResolveAsync(account, entityId, externalId, key, ct).ConfigureAwait(false);
        }
        // a figure that names no currency, on an account that names one, is in the account's: the row says so itself
        var own = CurrencyCodes.Named(amount.Value.Currency).Length == 0 && CurrencyCodes.Named(account.Currency).Length > 0;
        var (cents, currency) = own ? (In(amount.Value, account.Currency) ?? amount.Value.Value, account.Currency) : amount.Value;
        var fields = new Dictionary<string, JsonElement>
        {
            ["accountId"] = Json(account.AccountEntityId),
            ["date"] = Json(bookedAt),
            ["amountCents"] = Json(cents),
            [CurrencyField] = Json(currency),
            ["merchant"] = Json(string.IsNullOrWhiteSpace(merchant) ? Truncate(description, 40) : merchant),
            ["description"] = Json(description),
            ["importRef"] = Json(externalId),
        };
        if (counterparty?.Text("iban") is { Length: > 0 } counterIban) fields["counterIban"] = Json(ImportIds.Normalize(counterIban));
        if (pending) fields["pending"] = Json(1);
        if (account.ConnectionId is { } fetchedBy) fields[FetchedByField] = Json(fetchedBy);
        MarkMinorUnits(fields, currency);

        var op = Op(account.FeedSpaceId, TransactionEntity, entityId, fields, Seed(entityId, tx, fields));
        return new TransactionRow(op, entityId, pending, cents < 0 ? "debit" : CreditDirection, $"{merchant} {description}", bookedAt);
    }

    // FLOOR clock: it only fills what nobody said yet, a person's choice (before or after) always outranks it.
    // a live server clock once buried an evening's categorisations (TxMetaOverlayRepair)
    // a SUGGESTION: every fetched row waits in the review prefilled, only the person takes one out (NeedsReviewRepair)
    private static SyncOpDto OverlayOp(string spaceId, TransactionRow row)
    {
        var predicted = KeywordPredictor.Predict(row.Text, row.Direction);
        var fields = new Dictionary<string, JsonElement>
        {
            ["txId"] = Json(row.EntityId),
            ["catId"] = Json(predicted?.CatId ?? "uncategorized"),
            ["txType"] = Json(predicted?.TxType ?? (row.Direction == CreditDirection ? "income" : "expense")),
            ["needsReview"] = Json(1),
        };
        return new SyncOpDto(ImportIds.OpId($"connmeta:{spaceId}:{row.EntityId}"), spaceId, "txMeta", ImportIds.TxMetaId(spaceId, row.EntityId), fields, ServerHlc.Floor);
    }

    private async Task<List<Attachment>> AttachedSpacesAsync(ConnectorAccountRef account, CancellationToken ct)
    {
        var links = await db.SpaceAccountLinks
            .Where(l => l.FeedSpaceId == account.FeedSpaceId && l.AccountId == account.AccountEntityId)
            .Select(l => new Attachment(l.SpaceId, l.HistoryFrom, l.Archived))
            .ToListAsync(ct);
        // one per space: the live attachment that reaches furthest back speaks for it
        return [.. links.GroupBy(l => l.SpaceId, StringComparer.Ordinal).Select(g => g.OrderBy(l => l.Archived).ThenBy(l => l.HistoryFrom, StringComparer.Ordinal).First())];
    }

    internal static List<string> AccountIdsOf(JsonArray? records) =>
        [.. (records ?? []).OfType<JsonObject>().Where(r => ShapeOf(r, string.Empty) == AccountEntity).Select(r => r.Text("id")).OfType<string>()];

    // a complete fetch settles the pending mirror (§15): pending rows the party no longer reports are tombstoned
    /// <param name="carried">The account records the pass itself carried; only their accounts are judged.</param>
    public async Task<int> SettlePendingAsync(
        Guid userId, string provider, string connectionId, IReadOnlyCollection<string> carried, IReadOnlyList<ConnectorPendingTx> seen, CancellationToken ct)
    {
        var reached = await db.ConnectorAccountRefs
            .Where(a => a.UserId == userId && a.Provider == provider && a.ConnectionId == connectionId)
            .ToListAsync(ct);
        // A page that is gone carries no account and says nothing about what the party reports.
        // Judged by account, not by reference: an earlier session of this connection may still track the account's rows.
        var judged = reached.Where(a => carried.Contains(a.Id)).Select(a => (a.FeedSpaceId, a.AccountEntityId)).ToHashSet();
        var accounts = reached.Where(a => judged.Contains((a.FeedSpaceId, a.AccountEntityId))).ToList();
        if (accounts.Count == 0) return 0;
        var accountIds = accounts.Select(a => a.Id).ToList();
        var tracked = await db.ConnectorPendingTxs.Where(p => accountIds.Contains(p.AccountRefId)).ToListAsync(ct);
        var current = seen.Where(p => accountIds.Contains(p.AccountRefId)).Select(p => p.EntityId).ToHashSet(StringComparer.Ordinal);
        var stale = tracked.Where(p => !current.Contains(p.EntityId)).ToList();

        var tombstoned = 0;
        var touched = new HashSet<string>(StringComparer.Ordinal);
        foreach (var byAccount in stale.GroupBy(p => p.AccountRefId))
        {
            var account = accounts.First(a => a.Id == byAccount.Key);
            var feed = await db.Spaces.FindAsync([account.FeedSpaceId], ct);
            if (feed is null) continue;
            var ops = byAccount.Select(p => new SyncOpDto(
                ImportIds.OpId($"connpendrm:{p.EntityId}:{time.GetUtcNow().Ticks}"),
                account.FeedSpaceId, TransactionEntity, p.EntityId, new Dictionary<string, JsonElement>(), ServerHlc.Now(_counter++), Deleted: true)).ToList();
            tombstoned += await ApplyAsync(feed, ops, touched);
        }
        db.ConnectorPendingTxs.RemoveRange(stale);
        var trackedIds = tracked.Select(p => p.EntityId).ToHashSet(StringComparer.Ordinal);
        foreach (var fresh in seen.Where(p => accountIds.Contains(p.AccountRefId) && !trackedIds.Contains(p.EntityId)).DistinctBy(p => p.EntityId))
        {
            db.ConnectorPendingTxs.Add(new ConnectorPendingTx { AccountRefId = fresh.AccountRefId, EntityId = fresh.EntityId });
        }
        await db.SaveChangesAsync(ct);
        return tombstoned;
    }

    // an unfinished pass settles nothing, but the bank may book what it landed before the next whole pass, which then
    // no longer reports the row: a reserved row nobody remembered would stand beside its booked twin for good
    public async Task TrackPendingAsync(IReadOnlyList<ConnectorPendingTx> seen, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(seen);
        if (seen.Count == 0) return;
        var accountIds = seen.Select(p => p.AccountRefId).Distinct().ToList();
        var tracked = (await db.ConnectorPendingTxs.Where(p => accountIds.Contains(p.AccountRefId)).Select(p => new { p.AccountRefId, p.EntityId }).ToListAsync(ct))
            .Select(p => (p.AccountRefId, p.EntityId))
            .ToHashSet();
        foreach (var fresh in seen.DistinctBy(p => (p.AccountRefId, p.EntityId)).Where(p => !tracked.Contains((p.AccountRefId, p.EntityId))))
        {
            db.ConnectorPendingTxs.Add(new ConnectorPendingTx { AccountRefId = fresh.AccountRefId, EntityId = fresh.EntityId });
        }
        await db.SaveChangesAsync(ct);
    }

    private async Task RememberAccountAsync(ConnectorAccountRef fresh, CancellationToken ct)
    {
        var known = await db.ConnectorAccountRefs.FindAsync([fresh.Id], ct);
        if (known is null)
        {
            db.ConnectorAccountRefs.Add(fresh);
        }
        else
        {
            known.AccountRef = fresh.AccountRef;
            known.FeedSpaceId = fresh.FeedSpaceId;
            known.AccountEntityId = fresh.AccountEntityId;
            known.Currency = fresh.Currency;
            known.SeenAt = fresh.SeenAt;
            known.ConnectionId = fresh.ConnectionId ?? known.ConnectionId;
            known.Identity = fresh.Identity ?? known.Identity;
        }
        await db.SaveChangesAsync(ct);
    }

    internal static string AccountTypeOf(string? type) => type switch
    {
        "savings" => "savings",
        "credit_card" => CreditAccountType,
        "loan" => "loan",
        _ => AccountTypes.Default,
    };

    // #536: what a party itself calls an account decides its type in every space. An open-banking connection calls every
    // IBAN a current account, which says nothing; and a current account stays the space's choice, because a shared pot
    // one only pays into is a current account at the bank too
    internal static string? StatedTypeOf(string? provider, string? type)
    {
        if (provider is null || OpenBankingProviders.Contains(provider)) return null;
        var stated = AccountTypeOf(type);
        return stated == AccountTypes.Default ? null : stated;
    }

    // the canonical id, unless a statement import already owns that row on the feed: then the party forks to its own row
    // and the user merges the two in the app (#311)
    private async Task<string> BankAccountEntityIdAsync(string feedId, string accountRef)
    {
        var canonical = ImportIds.AccountId(accountRef);
        var row = await db.EntityRows.FirstOrDefaultAsync(r =>
            r.SpaceId == feedId && r.Entity == AccountEntity && r.EntityId == canonical && !r.Deleted);
        if (row is null) return canonical;
        using var data = JsonDocument.Parse(row.DataJson);
        var providerOwned = data.RootElement.TryGetProperty(SourceField, out var source)
                            && source.GetString() is "gocardless" or Source;
        return providerOwned ? canonical : ImportIds.BankAccountId(accountRef);
    }

    private async Task<ConnectorIngestCounts> RegistrationsAsync(
        User user, string provider, List<JsonObject> records, HashSet<string> touched, CancellationToken ct)
    {
        var feed = await EnsurePersonalFeedAsync(user, RegistryFeedRef, ct);
        var ops = new List<SyncOpDto>();
        var dropped = 0;

        foreach (var credit in records)
        {
            var externalId = credit.Text(ExternalIdField);
            var amount = Money(credit[AmountField]);
            if (externalId is null || amount is null)
            {
                dropped++;
                continue;
            }

            var entityId = Fit($"acct:{provider}:", externalId);
            var ended = credit.Text("status") == "ended";
            var fields = new Dictionary<string, JsonElement>
            {
                [SourceField] = Json(Source),
                [ProviderField] = Json(provider),
                [NameField] = Json(credit.Text("creditor") ?? provider),
                [TypeField] = Json(LiabilityTypeOf(credit.Text("kind"))),
                [PartyTypeField] = Json(LiabilityTypeOf(credit.Text("kind"))),
                [CurrencyField] = Json(amount.Value.Currency),
                // the registry states what was registered, not what is left —
                // the note says so, and an ended credit reads as settled
                ["originalCents"] = Json(amount.Value.Value),
                [BalanceField] = Json(ended ? 0L : Owed(amount.Value.Value)),
                ["archived"] = Json(ended ? 1 : 0),
                [NoteField] = Json(RegistrationNote(credit)),
            };
            if (MoneyIn(credit["monthly_amount"], amount.Value.Currency) is { } monthly)
            {
                fields["paymentCents"] = Json(monthly);
                fields["paymentEvery"] = Json("month");
            }
            if (credit.Text("started_on") is { } started) fields[BalanceAsOfField] = Json(started);
            MarkMinorUnits(fields, amount.Value.Currency);

            ops.Add(Op(feed.Id, AccountEntity, entityId, fields, Seed(entityId, credit, fields)));
        }

        var accepted = await ApplyAsync(feed, await ChangedAsync(feed, ops, NoFieldsKeptApart, ct), touched);
        return new ConnectorIngestCounts(0, 0, 0, accepted, dropped);
    }

    private async Task<ConnectorIngestCounts> StudentDebtsAsync(
        User user, string provider, string providerName, List<JsonObject> records, HashSet<string> touched, CancellationToken ct)
    {
        var feed = await EnsurePersonalFeedAsync(user, RegistryFeedRef, ct);
        var ops = new List<SyncOpDto>();
        var dropped = 0;

        foreach (var debt in records)
        {
            var externalId = debt.Text(ExternalIdField);
            var total = Money(debt["total"]);
            if (externalId is null || total is null)
            {
                dropped++;
                continue;
            }

            var entityId = Fit($"acct:{provider}:", externalId);
            var fields = new Dictionary<string, JsonElement>
            {
                [SourceField] = Json(Source),
                [ProviderField] = Json(provider),
                [NameField] = Json(providerName),
                [TypeField] = Json("loan"),
                [PartyTypeField] = Json("loan"),
                [CurrencyField] = Json(total.Value.Currency),
                [BalanceField] = Json(Owed(total.Value.Value)),
                [NoteField] = Json(StudentDebtNote(debt)),
            };
            if (debt["interest_rate"]?.GetValue<decimal>() is { } rate) fields["interestPctYear"] = Json(rate);
            // #566: the record's day (DUO's "rente is berekend tot") is as_of
            if (debt.Text("as_of") is { } asOf) fields[BalanceAsOfField] = Json(asOf);
            AddRepaymentPlan(debt, total.Value.Currency, fields);
            MarkMinorUnits(fields, total.Value.Currency);

            ops.Add(Op(feed.Id, AccountEntity, entityId, fields, Seed(entityId, debt, fields)));
        }

        var accepted = await ApplyAsync(feed, await ChangedAsync(feed, ops, NoFieldsKeptApart, ct), touched);
        return new ConnectorIngestCounts(0, 0, 0, accepted, dropped);
    }

    /// a registry states what is owed as a plain amount; a liability's balance is stored below zero, which is how the
    /// app tells a debt from money held
    internal static long Owed(long statedCents) => -statedCents;

    internal static string LiabilityTypeOf(string? kind) => kind switch
    {
        "mortgage" => "mortgage",
        "revolving" or "deferred_payment" => CreditAccountType,
        _ => "loan",
    };

    private static string RegistrationNote(JsonObject credit)
    {
        var parts = new List<string>();
        if (credit.Text("kind_label") is { Length: > 0 } label) parts.Add(label);
        parts.Add(credit.Text("status") == "ended" ? "beëindigd" : "geregistreerd bedrag, niet het openstaande saldo");
        if (credit.Text("ends_on") is { } ends) parts.Add($"tot {ends}");
        if (credit.Text("arrears_code") is { Length: > 0 } arrears) parts.Add($"code {arrears}");
        return string.Join(" · ", parts);
    }

    /// <summary>The registry's own words, so there is no wording of ours in one language (#566).</summary>
    private static string StudentDebtNote(JsonObject debt)
    {
        var parts = new List<string>();
        if (debt.Text("phase_label") is { Length: > 0 } phase) parts.Add(phase);
        if (debt.Text("interest_regime") is { Length: > 0 } regime) parts.Add(regime);
        return string.Join(" · ", parts);
    }

    /// <summary>#566: original = what was owed when repayment began, the size the progress measures against.</summary>
    private static void AddRepaymentPlan(JsonObject debt, string currency, Dictionary<string, JsonElement> fields)
    {
        var started = (debt["history"] as JsonArray ?? [])
            .OfType<JsonObject>()
            .FirstOrDefault(h => string.Equals(h.Text("kind")?.Replace("_", string.Empty, StringComparison.Ordinal), "repaymentstart", StringComparison.OrdinalIgnoreCase));
        if (MoneyIn(started?[AmountField], currency) is > 0 and { } original) fields["originalCents"] = Json(original);

        if (MoneyIn(debt["monthly_amount"], currency) is not { } monthly || monthly <= 0) return;
        fields["paymentCents"] = Json(monthly);
        fields["paymentEvery"] = Json("month");
        if (DateOnly.TryParseExact(debt.Text("next_payment_due"), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var due))
        {
            fields["paymentDay"] = Json(due.Day);
        }
    }

    private async Task<Space> EnsurePersonalFeedAsync(User user, string accountRef, CancellationToken ct)
    {
        var feedId = ImportIds.PersonalFeedSpaceId(accountRef, user.Sub);
        if (await db.FeedSpaces.FindAsync([feedId], ct) is null)
        {
            db.FeedSpaces.Add(new FeedSpace { Id = feedId, OwnerUserId = user.Id, AccountRef = ImportIds.Normalize(accountRef) });
        }
        return await EnsureSpaceAsync(feedId, user.Id, ct);
    }

    // the first to connect an IBAN's account creates its feed; an IBAN alone proves nothing, so only a verified source
    // joins a feed someone else holds (a joint account's co-owners), and any other lands in the person's own copy of it
    private async Task<Space> EnsureIbanFeedAsync(User user, string iban, bool verified, CancellationToken ct)
    {
        var feedId = ImportIds.FeedSpaceId(iban);
        var feed = await db.FeedSpaces.FindAsync([feedId], ct);
        if (feed is null)
        {
            db.FeedSpaces.Add(new FeedSpace { Id = feedId, OwnerUserId = user.Id, AccountRef = ImportIds.Normalize(iban) });
        }
        else if (verified)
        {
            await AdmitAsync(feed, user.Id, ct);
        }
        else if (await FeedHolders.HoldingOfAsync(db, feed, user.Id, ct) != FeedHolders.Holding.Uncapped)
        {
            return await EnsurePersonalFeedAsync(user, iban, ct);
        }
        return await EnsureSpaceAsync(feedId, user.Id, ct);
    }

    // someone who did not hold the account, or held it capped, now does in full: who held it before is told once it landed
    private async Task AdmitAsync(FeedSpace feed, Guid userId, CancellationToken ct)
    {
        var newcomer = await FeedHolders.HoldingOfAsync(db, feed, userId, ct) != FeedHolders.Holding.Uncapped;
        var holders = newcomer ? await HolderNotices.OtherHoldersAsync(db, feed, userId, ct) : [];
        await FeedHolders.AdmitVerifiedAsync(db, feed, userId, ct);
        if (holders.Count > 0) _joined[feed.Id] = holders;
    }

    private async Task<string> AccountEntityIdAsync(string feedId, string accountRef, bool isIban)
    {
        if (!isIban) return ImportIds.AccountId(accountRef);
        return ImportIds.IsFork(accountRef, feedId) ? ImportIds.ForkAccountId(accountRef, feedId) : await BankAccountEntityIdAsync(feedId, accountRef);
    }

    /// <summary>A row's id in the account's own feed, salted with the feed's id in a person's own copy of it.</summary>
    private static string TransactionIdOf(ConnectorAccountRef account, string externalId) =>
        ImportIds.IsFork(account.AccountRef, account.FeedSpaceId)
            ? ImportIds.ForkTransactionId(account.AccountRef, account.FeedSpaceId, externalId)
            : ImportIds.TransactionId(account.AccountRef, externalId);

    private async Task<Space> EnsureSpaceAsync(string feedId, Guid userId, CancellationToken ct)
    {
        var space = await db.Spaces.FindAsync([feedId], ct);
        if (space is null)
        {
            space = new Space { Id = feedId };
            db.Spaces.Add(space);
        }
        if (!await db.SpaceMembers.AnyAsync(m => m.SpaceId == feedId && m.UserId == userId, ct))
        {
            db.SpaceMembers.Add(new SpaceMember { SpaceId = feedId, UserId = userId, Role = SpaceRoles.Owner });
        }
        await db.SaveChangesAsync(ct);
        return space;
    }

    private async Task<int> ApplyAsync(Space space, List<SyncOpDto> ops, HashSet<string> touched)
    {
        if (ops.Count == 0) return 0;
        var (_, accepted) = await new SyncWriter(db).ApplyAsync(space, null, ops);
        await db.SaveChangesAsync();
        if (accepted > 0) touched.Add(space.Id);
        return accepted;
    }

    // documents only ever grow (LaterInvoicesAsync); the reconciliation verdict is no new content (ContentHash)
    private static readonly HashSet<string> ReceiptFieldsKeptApart = new(StringComparer.Ordinal) { ReceiptFileSplit.DocumentsField, "reconciled" };
    private static readonly HashSet<string> NoFieldsKeptApart = new(StringComparer.Ordinal);

    // which connection fetched a row is said once, when the row lands: a later fetch by another one is no change to it
    private static readonly HashSet<string> TransactionFieldsKeptApart = new(StringComparer.Ordinal) { FetchedByField };

    // a stored row is changed by what munni keeps from the source, not by the connector's hash, which leaves fields out,
    // and a field a person wrote is theirs: it is neither a change nor overwritten by one
    private async Task<List<SyncOpDto>> ChangedAsync(Space feed, List<SyncOpDto> ops, HashSet<string> keptApart, CancellationToken ct)
    {
        var changed = new List<SyncOpDto>();
        var stored = await StoredRowsAsync(feed, ops, ct);
        foreach (var op in ops)
        {
            var row = stored.GetValueOrDefault((op.Entity, op.EntityId));
            // a new or a removed row keeps the op id the record's content hash gave it, the one an earlier fetch wrote.
            // A removal has no fields to compare and passes as it is
            if (row is null || row.Deleted || op.Deleted)
            {
                changed.Add(op);
                continue;
            }
            var held = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(row.DataJson) ?? [];
            var versions = JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson) ?? [];
            var fetched = op.Entity == ReceiptEntity ? ReceiptExactPrices.AsHeld(op.Fields, held) : op.Fields;
            var fields = fetched
                .Where(f => !keptApart.Contains(f.Key) && SourceOwns(versions.GetValueOrDefault(f.Key)))
                .Where(f => !held.TryGetValue(f.Key, out var value) || !JsonElement.DeepEquals(value, f.Value))
                .ToDictionary(StringComparer.Ordinal);
            foreach (var mark in Marks.Where(m => !op.Fields.ContainsKey(m) && HeldValue(held, m) && SourceOwns(versions.GetValueOrDefault(m))))
            {
                fields[mark] = Missing;
            }
            if (fields.Count == 0) continue;
            // the row's stamps take part: a value returning to an earlier one is a new event, not a repeat of the first
            var seed = $"conn:{op.EntityId}:{Fingerprint(fields)}:{Fingerprint(versions)}";
            var stamp = ServerHlc.After(op.Hlc, fields.Keys.Select(versions.GetValueOrDefault));
            changed.Add(op with { OpId = ImportIds.OpId(seed), Fields = fields, Hlc = stamp });
        }
        return changed;
    }

    // one read for the whole page: a bank's first fetch brings thousands of rows
    private async Task<Dictionary<(string Entity, string EntityId), EntityRow>> StoredRowsAsync(Space feed, List<SyncOpDto> ops, CancellationToken ct)
    {
        var stored = new Dictionary<(string, string), EntityRow>();
        var entities = ops.Select(op => op.Entity).Distinct(StringComparer.Ordinal).ToList();
        foreach (var ids in ops.Select(op => op.EntityId).Distinct(StringComparer.Ordinal).Chunk(500))
        {
            var rows = await db.EntityRows.AsNoTracking()
                .Where(r => r.SpaceId == feed.Id && entities.Contains(r.Entity) && ids.Contains(r.EntityId))
                .ToListAsync(ct);
            foreach (var row in rows) stored[(row.Entity, row.EntityId)] = row;
        }
        return stored;
    }

    // a mark the record no longer states is cleared: a total the party now states is no estimate any more, an order that
    // is confirmed has no state left. Written only to a row that holds one, so a row that never did is not written again
    private static readonly string[] Marks = [TotalSureField, OrderStateField];

    private static bool HeldValue(Dictionary<string, JsonElement> held, string field) =>
        held.TryGetValue(field, out var value) && value.ValueKind != JsonValueKind.Null;

    // a device's migration keeps the stamp it replaces with a "~" behind it, so that value is still the source's
    internal static bool SourceOwns(string? stamp) =>
        stamp is null || stamp.TrimEnd('~').EndsWith("-" + ServerHlc.DeviceId, StringComparison.Ordinal);

    // keys in a fixed order: the same content is the same fingerprint whatever order it was assembled in
    internal static string Fingerprint<T>(Dictionary<string, T> fields)
    {
        var ordered = new SortedDictionary<string, T>(fields, StringComparer.Ordinal);
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(ordered))));
    }

    private SyncOpDto Op(string spaceId, string entity, string entityId, Dictionary<string, JsonElement> fields, string seed) =>
        new(ImportIds.OpId(seed), spaceId, entity, entityId, fields, ServerHlc.Now(_counter++));

    // the record's content hash, else a hash of what was written: the same fact fetched twice is one op
    private static string Seed(string entityId, JsonObject record, Dictionary<string, JsonElement> fields)
    {
        var hash = record.Text("content_hash");
        if (string.IsNullOrEmpty(hash))
        {
            var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(fields)));
            hash = Convert.ToHexString(bytes, 0, 16).ToLowerInvariant();
        }
        return $"conn:{entityId}:{hash}";
    }

    /// <summary>An entity id within the sync limit: a party's external id that would push it over is replaced by its uuid.</summary>
    private static string Fit(string prefix, string externalId)
    {
        var id = prefix + externalId;
        return id.Length <= EntityIdMaximumLength ? id : prefix + ImportIds.OpId(externalId);
    }

    private static (long Value, string Currency)? Money(JsonNode? node)
    {
        if (node is not JsonObject money) return null;
        var value = money["value"];
        if (value is null) return null;
        var currency = money.Text(CurrencyField) ?? "EUR";
        // an agent that predates scaling by currency, or a result it staged, states hundredths of every currency
        return (money["minor_units"] is null ? FromHundredths(value.GetValue<long>(), currency) : value.GetValue<long>(), currency);
    }

    private static long FromHundredths(long hundredths, string currency) =>
        CurrencyMinorUnits.Of(currency) == 2 ? hundredths : CurrencyMinorUnits.ToMinor(hundredths / 100m, currency);

    /// <summary>The figure in minor units when it is in the row's own currency; one in another currency has no place in it.
    /// A row that names no currency (a wallet its bank states as "XXX") has no other one, and neither has a figure that
    /// names none: the figure is taken as it stands, in the decimals of the row's own currency.</summary>
    private static long? MoneyIn(JsonNode? node, string currency) => Money(node) is { } money ? In(money, currency) : null;

    private static long? In((long Value, string Currency) money, string currency)
    {
        if (string.Equals(money.Currency, currency, StringComparison.OrdinalIgnoreCase)) return money.Value;
        if (CurrencyCodes.Named(currency).Length > 0 && CurrencyCodes.Named(money.Currency).Length > 0) return null;
        return CurrencyMinorUnits.ToMinor(CurrencyMinorUnits.ToMajor(money.Value, money.Currency), currency);
    }

    // the loan terms read a figure as a plain number, so each reaches them in minor units of the account's own currency
    private static JsonObject LoanIn(JsonObject loan, string currency)
    {
        var terms = (JsonObject)loan.DeepClone();
        foreach (var name in LoanAmounts.Where(terms.ContainsKey))
        {
            // parsed, not built: a figure is read back as any number type, as one from the page is
            terms[name] = MoneyIn(loan[name], currency) is { } minor
                ? JsonNode.Parse(JsonSerializer.Serialize(new { value = minor, currency }))
                : null;
        }
        return terms;
    }

    // the devices' and the server's migration pass rescale a row of such a currency that lacks it, so a new row says it is done
    private static void MarkMinorUnits(Dictionary<string, JsonElement> fields, string? currency)
    {
        if (CurrencyMinorUnits.Of(currency) is var digits and not 2) fields[MinorUnitsField] = Json(digits);
    }

    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value, JsonWeb);

    private const string TotalCentsField = "totalCents";
    private const string TotalSureField = "totalSure";
    private const string OrderStateField = "orderState";
    /// the mark on a figure that was worked out, not stated (the app's FigureSure)
    private const string Estimated = "est";
    private static readonly JsonElement Missing = JsonSerializer.SerializeToElement<object?>(null);

    private static readonly JsonSerializerOptions JsonWeb = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    private static string Truncate(string s, int max) => s.Length <= max ? s : s[..max];
}
