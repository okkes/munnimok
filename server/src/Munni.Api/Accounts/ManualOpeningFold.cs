using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Sync;
using Munni.Currency;

namespace Munni.Api.Accounts;

// a hand-kept account's balance was one stored total that every device moved from the copy it held, so two moves made
// at once kept only one. Its balance is now an opening plus its own rows. Once per database every such account gets
// the opening under which its rows add up to the balance it shows, written exactly as every device writes it
// (apps/web/src/domain/manualBalance.ts openingMove): the same id, the stored balance's stamp with "~" and the
// counted rows' digest behind it, so a later write always wins and the copies settle on one
public static class ManualOpeningFold
{
    public const string SettingKey = "repair:manual-opening:2026-12-22";
    private const string AccountEntity = "account";
    private const string TransactionEntity = "transaction";
    private static readonly HashSet<string> Liabilities = new(StringComparer.Ordinal) { "credit", "mortgage", "loan" };
    // the longest stamp a push may carry, and the web's FLOOR_STAMP (apps/web/src/sync/hlc.ts): what the change stands
    // behind where the balance was never stamped
    private const int StampRoom = 64;
    private const string FloorStamp = "000000000-0000-derived";

    public sealed record CountedRow(string Id, string? Date, long AmountCents, bool Replaced, bool CountedIn, string? Currency = null);

    public sealed record ManualAccount(string Id, string SpaceId, string? Type, long BalanceCents, string? BalanceAsOf, string Stamp, string? Currency = null);

    public static async Task<int> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return 0;
        var moved = await FoldAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{moved} openings at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("manual opening fold: {Accounts} hand-kept account(s) given an opening", moved);
        }
        return moved;
    }

    public static async Task<int> FoldAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var accounts = await PendingAccountsAsync(db, ct);
        if (accounts.Count == 0) return 0;
        var rows = await RowsOfAsync(db, accounts.Select(a => a.Id).ToHashSet(StringComparer.Ordinal), ct);
        var moved = 0;
        foreach (var bySpace in accounts.GroupBy(a => a.SpaceId, StringComparer.Ordinal))
        {
            var space = await db.Spaces.FindAsync([bySpace.Key], ct);
            if (space is null) continue;
            var ops = bySpace.Select(a => MoveOf(a, rows.TryGetValue(a.Id, out var own) ? own : [])).ToList();
            var (_, accepted) = await new SyncWriter(db).ApplyAsync(space, null, ops);
            await db.SaveChangesAsync(ct);
            moved += accepted;
        }
        return moved;
    }

    /// the one change for one account; pinned against the web's openingMove on the same fixture
    public static SyncOpDto MoveOf(ManualAccount account, IReadOnlyList<CountedRow> rows)
    {
        ArgumentNullException.ThrowIfNull(account);
        ArgumentNullException.ThrowIfNull(rows);
        var openingDate = OpeningDateOf(account.BalanceAsOf, account.Type is not null && Liabilities.Contains(account.Type));
        var counted = rows.Where(r => Counts(r, openingDate) && InAccountCurrency(account.Currency, r.Currency)).ToList();
        var ids = counted.Select(r => r.Id).OrderBy(id => id, StringComparer.Ordinal);
        var digest = ImportIds.OpId($"opening-rows:{string.Join(',', ids)}")[..8];
        var fields = new Dictionary<string, JsonElement>
        {
            ["openingCents"] = JsonSerializer.SerializeToElement(account.BalanceCents - counted.Sum(r => r.AmountCents)),
        };
        if (openingDate is not null) fields["openingDate"] = JsonSerializer.SerializeToElement(openingDate);
        return new SyncOpDto(
            ImportIds.OpId($"opening:{account.Id}:{account.Stamp}:{digest}"),
            account.SpaceId,
            AccountEntity,
            account.Id,
            fields,
            StampBehind(account.Stamp, digest));
    }

    /// right behind the balance's stamp as the web's behindStamp builds it: behind a stamp that is itself derived one
    /// more "~" in place of its mark, and the digest gives way where the room for a stamp runs out
    public static string StampBehind(string stamp, string digest)
    {
        ArgumentNullException.ThrowIfNull(stamp);
        ArgumentNullException.ThrowIfNull(digest);
        var mark = stamp.IndexOf('~', StringComparison.Ordinal);
        var clock = mark < 0 ? stamp : stamp[..mark];
        var behind = mark < 0 ? 0 : stamp.Skip(mark).TakeWhile(c => c == '~').Count();
        var head = clock + new string('~', behind + 1);
        return head + digest[..Math.Clamp(StampRoom - head.Length, 1, digest.Length)];
    }

    // an asset counted every row from its known date on, a loan only rows strictly after it
    public static string? OpeningDateOf(string? balanceAsOf, bool liability)
    {
        if (balanceAsOf is null || !DateOnly.TryParseExact(balanceAsOf, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)) return null;
        return liability ? day.AddDays(1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : balanceAsOf;
    }

    private static bool Counts(CountedRow row, string? openingDate) =>
        !row.Replaced && (row.CountedIn || openingDate is null || (row.Date is not null && string.CompareOrdinal(row.Date, openingDate) >= 0));

    // as the web's inAccountCurrency: a row in another currency is no part of the balance, one that states none is
    private static bool InAccountCurrency(string? account, string? row) => CurrencyCodes.ReadAsOne(account, row);

    private static async Task<List<ManualAccount>> PendingAccountsAsync(AppDbContext db, CancellationToken ct)
    {
        var rows = await db.EntityRows
            .Where(r => r.Entity == AccountEntity && !r.Deleted)
            .Select(r => new { r.SpaceId, r.EntityId, r.DataJson, r.FieldVersionsJson })
            .ToListAsync(ct);
        var accounts = new List<ManualAccount>();
        foreach (var row in rows)
        {
            using var data = JsonDocument.Parse(row.DataJson);
            var root = data.RootElement;
            if (Text(root, "source") != "manual" || HasValue(root, "openingCents")) continue;
            var stamps = JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson) ?? [];
            accounts.Add(new ManualAccount(
                row.EntityId,
                row.SpaceId,
                Text(root, "type"),
                Cents(root, "balanceCents"),
                Text(root, "balanceAsOf"),
                stamps.TryGetValue("balanceCents", out var stamp) ? stamp : FloorStamp,
                Text(root, "currency")));
        }
        return accounts;
    }

    private static async Task<Dictionary<string, List<CountedRow>>> RowsOfAsync(AppDbContext db, HashSet<string> accountIds, CancellationToken ct)
    {
        var byAccount = new Dictionary<string, List<CountedRow>>(StringComparer.Ordinal);
        // a device keeps one row per id, so a row two spaces hold for one account is one row. Two spaces that show one
        // bank payment each give it a counter entry under the same id on a wallet of their own: that is a row of each
        var seen = new HashSet<(string Account, string Row)>();
        var rows = db.EntityRows
            .Where(r => r.Entity == TransactionEntity && !r.Deleted)
            .Select(r => new { r.EntityId, r.DataJson })
            .AsAsyncEnumerable();
        await foreach (var row in rows.WithCancellation(ct))
        {
            using var data = JsonDocument.Parse(row.DataJson);
            var root = data.RootElement;
            if (Text(root, "accountId") is not { } accountId || !accountIds.Contains(accountId) || !seen.Add((accountId, row.EntityId))) continue;
            if (!byAccount.TryGetValue(accountId, out var list)) byAccount[accountId] = list = [];
            list.Add(new CountedRow(
                row.EntityId,
                Text(root, "date"),
                Cents(root, "amountCents"),
                !string.IsNullOrEmpty(Text(root, "replacedBy")),
                Cents(root, "loanCounted") == 1,
                Text(root, "currency")));
        }
        return byAccount;
    }

    private static string? Text(JsonElement root, string field) =>
        root.TryGetProperty(field, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static bool HasValue(JsonElement root, string field) =>
        root.TryGetProperty(field, out var value) && value.ValueKind != JsonValueKind.Null;

    private static long Cents(JsonElement root, string field) =>
        root.TryGetProperty(field, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var cents) ? cents : 0;
}
