using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Sync;
using Munni.Currency;

namespace Munni.Api.ImportWatch;

// CAMT.053 files dropped in the folder ingest as raw feed rows for the configured owner.
// ids match the device import, so both dedupe
public sealed class WatchFolderService(IServiceScopeFactory scopeFactory, IConfiguration config, DatabaseOutage outage, ILogger<WatchFolderService> logger) : BackgroundService
{
    /// <summary>poll cadence; tests shrink it</summary>
    internal TimeSpan PollInterval { get; set; } = TimeSpan.FromSeconds(30);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var path = config["ImportWatch:Path"];
        var ownerSub = config["ImportWatch:OwnerSub"];
        if (string.IsNullOrEmpty(path) || string.IsNullOrEmpty(ownerSub)) return;
        if (logger.IsEnabled(LogLevel.Information))
            logger.LogInformation("watch-folder importer active on {Path} for {OwnerSub}", path, ownerSub);

        using var timer = new PeriodicTimer(PollInterval);
        do
        {
            try
            {
                await ProcessOnceAsync(path, ownerSub, stoppingToken);
            }
            catch (Exception ex)
            {
                if (!outage.Note(ex, "watch-folder")) logger.LogError(ex, "watch-folder cycle failed");
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    internal async Task ProcessOnceAsync(string path, string ownerSub, CancellationToken ct)
    {
        if (!Directory.Exists(path)) return;
        Directory.CreateDirectory(Path.Combine(path, "processed"));
        Directory.CreateDirectory(Path.Combine(path, "failed"));

        foreach (var file in Directory.EnumerateFiles(path, "*.xml", SearchOption.TopDirectoryOnly))
        {
            using var scope = scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            try
            {
                var (accepted, feedIds) = await IngestFileAsync(db, ownerSub, await File.ReadAllTextAsync(file, ct));
                Move(file, Path.Combine(path, "processed"));
                if (logger.IsEnabled(LogLevel.Information))
                    logger.LogInformation("watch-folder: imported {File} — {Accepted} new transactions", Path.GetFileName(file), accepted);
                if (accepted > 0)
                {
                    var events = scope.ServiceProvider.GetRequiredService<SpaceEventBroadcaster>();
                    foreach (var feedId in feedIds) events.Publish(feedId);
                }
            }
            // a database out of reach says nothing about the file: it stays in the folder for the next cycle
            catch (Exception ex) when (DatabaseOutage.KindOf(ex) is null)
            {
                logger.LogWarning(ex, "watch-folder: {File} failed — moved to failed/", Path.GetFileName(file));
                Move(file, Path.Combine(path, "failed"));
            }
        }
    }

    private static void Move(string file, string targetDir)
    {
        var target = Path.Combine(targetDir, Path.GetFileName(file));
        if (File.Exists(target))
            target = Path.Combine(targetDir, $"{Path.GetFileNameWithoutExtension(file)}-{DateTime.UtcNow.Ticks}{Path.GetExtension(file)}");
        File.Move(file, target);
    }

    internal static async Task<(int Accepted, IReadOnlyList<string> FeedIds)> IngestFileAsync(AppDbContext db, string ownerSub, string xml)
    {
        var statements = CamtParser.Parse(xml);
        var owner = await ResolveOwnerAsync(db, ownerSub);

        var accepted = 0;
        var feedIds = new List<string>();
        foreach (var stmt in statements)
        {
            if (string.IsNullOrEmpty(stmt.Iban)) throw new FormatException("statement without IBAN");
            accepted += await IngestStatementAsync(db, owner, stmt);
            feedIds.Add(ImportIds.FeedSpaceId(stmt.Iban));
        }
        return (accepted, feedIds);
    }

    private static async Task<User> ResolveOwnerAsync(AppDbContext db, string ownerSub)
    {
        var owner = await db.Users.FirstOrDefaultAsync(u => u.Sub == ownerSub);
        if (owner is null)
        {
            owner = new User { Id = Guid.NewGuid(), Sub = ownerSub };
            db.Users.Add(owner);
            await db.SaveChangesAsync();
        }
        return owner;
    }

    private static async Task<int> IngestStatementAsync(AppDbContext db, User owner, CamtStatement stmt)
    {
        var iban = ImportIds.Normalize(stmt.Iban);
        var feedId = ImportIds.FeedSpaceId(iban);

        // the feed registry is the squatting defence — never write into
        // someone else's feed from a dropped file
        var feed = await db.FeedSpaces.FindAsync(feedId);
        if (feed is null)
        {
            db.FeedSpaces.Add(new FeedSpace { Id = feedId, OwnerUserId = owner.Id, AccountRef = iban });
        }
        else if (feed.OwnerUserId != owner.Id)
        {
            throw new InvalidOperationException($"feed for {iban} is owned by another user");
        }
        var space = await db.Spaces.FindAsync(feedId);
        if (space is null)
        {
            space = new Space { Id = feedId };
            db.Spaces.Add(space);
        }
        if (!await db.SpaceMembers.AnyAsync(m => m.SpaceId == feedId && m.UserId == owner.Id))
            db.SpaceMembers.Add(new SpaceMember { SpaceId = feedId, UserId = owner.Id, Role = Social.SpaceRoles.Owner });
        await db.SaveChangesAsync();

        var counter = 0;
        string NextHlc() => ServerHlc.Now(counter++);
        var (entryOps, fillOps) = await EntryOpsAsync(db, feedId, iban, stmt, NextHlc);

        var accountId = ImportIds.AccountId(iban);
        var held = await db.EntityRows
            .Where(r => r.SpaceId == feedId && r.Entity == "account" && r.EntityId == accountId && !r.Deleted)
            .Select(r => r.DataJson)
            .FirstOrDefaultAsync();
        var writer = new SyncWriter(db);
        await writer.ApplyAsync(space, null, [AccountOp(feedId, iban, stmt, held, NextHlc())]);
        if (fillOps.Count > 0) await writer.ApplyAsync(space, null, fillOps);
        // returns NEW transactions only (the account refresh and the filled fields aren't counted)
        var (_, accepted) = await writer.ApplyAsync(space, null, entryOps);
        await AccountSourceBook.RecordFileAsync(db, feedId, ImportIds.AccountId(iban), owner.Id, DateTimeOffset.UtcNow, CancellationToken.None);
        await db.SaveChangesAsync();
        return accepted;
    }

    // an entry the account already holds from another route is that row: no new row, only what the row left empty is filled
    // (docs/connectors/camt053.md, "One payment, two routes")
    private static async Task<(List<SyncOpDto> Entries, List<SyncOpDto> Fills)> EntryOpsAsync(
        AppDbContext db, string feedId, string iban, CamtStatement stmt, Func<string> nextHlc)
    {
        var accountId = ImportIds.AccountId(iban);
        var stored = await db.EntityRows
            .Where(r => r.SpaceId == feedId && r.Entity == "transaction" && !r.Deleted)
            .Select(r => new { r.EntityId, r.DataJson })
            .ToListAsync();
        var existing = stored.Select(r => r.EntityId).ToHashSet(StringComparer.Ordinal);
        var held = stored
            .Select(r => JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(r.DataJson) is { } data ? HeldRow.Of(r.EntityId, data, accountId) : null)
            .OfType<HeldRow>()
            .ToList();
        var own = stmt.Entries.Select(entry => ImportIds.TransactionId(iban, entry.Ref)).ToHashSet(StringComparer.Ordinal);
        var taken = new HashSet<string>(StringComparer.Ordinal);

        var entries = new List<SyncOpDto>();
        var fills = new List<SyncOpDto>();
        foreach (var entry in stmt.Entries)
        {
            var row = existing.Contains(ImportIds.TransactionId(iban, entry.Ref)) ? null : SameEntry.HeldRowFor(entry, held, taken, own);
            if (row is null)
            {
                entries.Add(EntryOp(feedId, iban, entry, nextHlc()));
                continue;
            }
            taken.Add(row.Id);
            if (FillOp(feedId, row, entry, nextHlc()) is { } fill) fills.Add(fill);
        }
        return (entries, fills);
    }

    private static SyncOpDto? FillOp(string feedId, HeldRow row, CamtEntry entry, string hlc)
    {
        var fields = new Dictionary<string, JsonElement>();
        if (string.IsNullOrWhiteSpace(row.CounterIban) && !string.IsNullOrWhiteSpace(entry.CounterpartyIban))
            fields["counterIban"] = Json(ImportIds.Normalize(entry.CounterpartyIban));
        if (string.IsNullOrEmpty(row.Description) && entry.Description.Length > 0) fields["description"] = Json(entry.Description);
        return fields.Count == 0 ? null : new SyncOpDto(ImportIds.OpId($"camtfill:{row.Id}"), feedId, "transaction", row.Id, fields, hlc);
    }

    // name, kind and source only seed the row: re-stated, a rename was lost, and a source taken from a bank connection sent
    // its next fetch into an account of its own
    private static SyncOpDto AccountOp(string feedId, string iban, CamtStatement stmt, string? heldJson, string hlc)
    {
        var fields = heldJson is not null
            ? new Dictionary<string, JsonElement>()
            : new Dictionary<string, JsonElement>
            {
                ["name"] = Json($"Bank · {iban[^4..]}"),
                ["type"] = Json("checking"),
                ["source"] = Json("camt053"),
                ["currency"] = Json(stmt.Currency),
                ["iban"] = Json(iban),
            };
        if (stmt.ClosingBalanceCents is { } balance && IsNews(stmt.BalanceAsOf, BalanceDayOf(heldJson)))
        {
            fields["balanceCents"] = Json(balance);
            if (stmt.BalanceAsOf is not null) fields["balanceAsOf"] = Json(stmt.BalanceAsOf);
        }
        fields["lastSyncedAt"] = Json(DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ"));
        MarkMinorUnits(fields, stmt.Currency);
        // per-statement seed: a newer statement's balance must not be
        // dropped as an "idempotent retry" of the previous file's op
        var hundredths = stmt.ClosingBalanceCents is { } closing ? CurrencyMinorUnits.LegacyHundredths(closing, stmt.Currency).ToString(CultureInfo.InvariantCulture) : null;
        var seed = $"camtacct:{iban}:{stmt.BalanceAsOf ?? hundredths ?? "none"}";
        return new SyncOpDto(ImportIds.OpId(seed), feedId, "account", ImportIds.AccountId(iban), fields, hlc);
    }

    // the day a balance stands for decides, not the moment its file was dropped: an older statement dropped later would
    // put its balance over a newer one. A statement that names no day is no news to an account that has one
    private static bool IsNews(string? statementDay, string? heldDay) =>
        heldDay is null || (statementDay is not null && string.CompareOrdinal(statementDay, heldDay) >= 0);

    private static string? BalanceDayOf(string? accountJson)
    {
        if (accountJson is null) return null;
        using var account = JsonDocument.Parse(accountJson);
        return account.RootElement.TryGetProperty("balanceAsOf", out var asOf) && asOf.ValueKind == JsonValueKind.String && asOf.GetString() is { Length: >= 10 } day
            ? day[..10]
            : null;
    }

    private static SyncOpDto EntryOp(string feedId, string iban, CamtEntry entry, string hlc)
    {
        var entityId = ImportIds.TransactionId(iban, entry.Ref);
        var fields = new Dictionary<string, JsonElement>
        {
            ["accountId"] = Json(ImportIds.AccountId(iban)),
            ["date"] = Json(entry.Date),
            ["amountCents"] = Json(entry.AmountCents),
            ["currency"] = Json(entry.Currency),
            ["merchant"] = Json(entry.CounterpartyName ?? Truncate(entry.Description, 40)),
            ["description"] = Json(entry.Description),
            ["importRef"] = Json(entry.Ref),
        };
        if (!string.IsNullOrWhiteSpace(entry.CounterpartyIban))
            fields["counterIban"] = Json(ImportIds.Normalize(entry.CounterpartyIban));
        MarkMinorUnits(fields, entry.Currency);
        // deterministic op id: re-dropping the same file is a no-op
        return new SyncOpDto(ImportIds.OpId($"camt:{entityId}"), feedId, "transaction", entityId, fields, hlc);
    }

    private static string Truncate(string value, int max) => value.Length <= max ? value : value[..max];

    // the device's and the server's migration pass rescale a row of such a currency that lacks it, so a new row says it is done
    private static void MarkMinorUnits(Dictionary<string, JsonElement> fields, string currency)
    {
        if (CurrencyMinorUnits.Of(currency) is var digits and not 2) fields["minorUnits"] = Json(digits);
    }

    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);
}
