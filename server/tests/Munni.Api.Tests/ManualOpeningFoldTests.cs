using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

// the same fixture as apps/web/src/domain/manualBalance.test.ts and application/manualOpenings.test.ts: the server and
// every device must write the one identical change
public class ManualOpeningFoldTests
{
    private const string Space = "space-fixture";
    private const string Loan = "acct-fixture-loan";
    private const string Stamp = "0001781000000000-0000-fixture";
    private const string RowStamp = "0001780000000000-0000-seed";

    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"manual-opening-{Guid.NewGuid():N}").Options);

    private static JsonElement J<T>(T value) => JsonSerializer.SerializeToElement(value);

    private static SyncOpDto Op(string entity, string id, Dictionary<string, JsonElement> fields, string hlc, bool deleted = false) =>
        new(Guid.NewGuid().ToString("N"), Space, entity, id, fields, hlc, deleted);

    private static SyncOpDto Row(string id, string date, long amountCents, string accountId = Loan, Dictionary<string, JsonElement>? extra = null)
    {
        var fields = new Dictionary<string, JsonElement>
        {
            ["accountId"] = J(accountId),
            ["date"] = J(date),
            ["amountCents"] = J(amountCents),
            ["currency"] = J("EUR"),
        };
        foreach (var (key, value) in extra ?? []) fields[key] = value;
        return Op("transaction", id, fields, RowStamp);
    }

    private static async Task<Space> SeededAsync(AppDbContext db)
    {
        var space = new Space { Id = Space };
        db.Spaces.Add(space);
        await db.SaveChangesAsync();
        var loan = new Dictionary<string, JsonElement>
        {
            ["name"] = J("Car loan"),
            ["type"] = J("loan"),
            ["source"] = J("manual"),
            ["balanceCents"] = J(-1_000_000),
            ["balanceAsOf"] = J("2026-06-01"),
        };
        var bank = new Dictionary<string, JsonElement> { ["type"] = J("checking"), ["source"] = J("connector"), ["balanceCents"] = J(1) };
        await new SyncWriter(db).ApplyAsync(space, null,
        [
            Op("account", Loan, loan, Stamp),
            Op("account", "acct-bank", bank, Stamp),
            Row("r1", "2026-05-15", 50_000),
            Row("r2", "2026-06-01", 20_000),
            Row("r3", "2026-06-02", 30_000),
            Row("r4", "2026-07-01", -5_000),
            Row("r5", "2026-07-02", 10_000, extra: new() { ["replacedBy"] = J("r6") }),
            Row("r6", "2026-07-02", 12_000),
            Row("r7", "2026-05-01", 7_000, extra: new() { ["loanCounted"] = J(1) }),
            Row("r8", "2026-07-01", 99_999, accountId: "other"),
        ]);
        await new SyncWriter(db).ApplyAsync(space, null, [Op("transaction", "r4", [], RowStamp + "1", deleted: true)]);
        await db.SaveChangesAsync();
        return space;
    }

    private static JsonElement AccountData(AppDbContext db, string id, string space = Space) =>
        JsonDocument.Parse(db.EntityRows.Single(r => r.SpaceId == space && r.EntityId == id).DataJson).RootElement;

    [Fact]
    public async Task A_hand_kept_loan_gets_the_pinned_opening_under_the_pinned_id_and_stamp_once()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        await SeededAsync(db);

        Assert.Equal(1, await ManualOpeningFold.RunOnceAsync(db, NullLogger.Instance, ct));

        var loan = AccountData(db, Loan);
        Assert.Equal(-1_049_000, loan.GetProperty("openingCents").GetInt64());
        Assert.Equal("2026-06-02", loan.GetProperty("openingDate").GetString());
        Assert.Equal(-1_000_000, loan.GetProperty("balanceCents").GetInt64());
        Assert.False(AccountData(db, "acct-bank").TryGetProperty("openingCents", out _));
        var told = await db.SyncOps.Where(o => o.SpaceId == Space).OrderByDescending(o => o.Seq).FirstAsync(ct);
        Assert.Equal("2245cc50-7c99-544d-baac-a52213d47fd9", told.OpId);
        Assert.Equal($"{Stamp}~254dc303", told.Hlc);

        Assert.Equal(0, await ManualOpeningFold.RunOnceAsync(db, NullLogger.Instance, ct));
    }

    [Fact]
    public async Task A_row_in_another_currency_is_left_out_of_the_opening_as_the_balance_leaves_it_out()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        var space = await SeededAsync(db);
        await new SyncWriter(db).ApplyAsync(space, null,
        [
            Op("account", Loan, new() { ["currency"] = J("EUR") }, Stamp),
            Row("r9", "2026-07-03", 4_000, extra: new() { ["currency"] = J("USD") }),
        ]);
        await db.SaveChangesAsync(ct);

        Assert.Equal(1, await ManualOpeningFold.RunOnceAsync(db, NullLogger.Instance, ct));

        Assert.Equal(-1_049_000, AccountData(db, Loan).GetProperty("openingCents").GetInt64());
        var told = await db.SyncOps.Where(o => o.SpaceId == Space).OrderByDescending(o => o.Seq).FirstAsync(ct);
        Assert.Equal("2245cc50-7c99-544d-baac-a52213d47fd9", told.OpId);
        Assert.Equal($"{Stamp}~254dc303", told.Hlc);
    }

    [Fact]
    public async Task An_account_under_a_banks_code_for_no_currency_counts_every_row_as_one_that_names_none_does()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        var space = await SeededAsync(db);
        await new SyncWriter(db).ApplyAsync(space, null,
        [
            Op("account", Loan, new() { ["currency"] = J("XXX") }, Stamp),
            Row("r9", "2026-07-03", 4_000, extra: new() { ["currency"] = J("USD") }),
        ]);
        await db.SaveChangesAsync(ct);

        Assert.Equal(1, await ManualOpeningFold.RunOnceAsync(db, NullLogger.Instance, ct));

        // the euro rows and the dollar row all count: the 49,000 of the fixture and the 4,000 of r9
        Assert.Equal(-1_053_000, AccountData(db, Loan).GetProperty("openingCents").GetInt64());
    }

    // one bank payment shown in two spaces gets a counter entry in each, and the two carry one id
    [Fact]
    public async Task A_counter_entry_two_spaces_hold_under_one_id_counts_on_the_wallet_of_each()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        var here = await SeededAsync(db);
        const string Elsewhere = "space-fixture-other";
        var there = new Space { Id = Elsewhere };
        db.Spaces.Add(there);
        await db.SaveChangesAsync(ct);
        static SyncOpDto In(string space, string entity, string id, Dictionary<string, JsonElement> fields) =>
            new(Guid.NewGuid().ToString("N"), space, entity, id, fields, Stamp);
        static Dictionary<string, JsonElement> Wallet() => new() { ["type"] = J("cash"), ["source"] = J("manual"), ["balanceCents"] = J(-2_500) };
        static Dictionary<string, JsonElement> Leg(string wallet) =>
            new() { ["accountId"] = J(wallet), ["date"] = J("2026-07-05"), ["amountCents"] = J(-2_500), ["currency"] = J("EUR") };
        await new SyncWriter(db).ApplyAsync(here, null, [In(Space, "account", "wallet-here", Wallet()), In(Space, "transaction", "leg-shared", Leg("wallet-here"))]);
        await new SyncWriter(db).ApplyAsync(there, null, [In(Elsewhere, "account", "wallet-there", Wallet()), In(Elsewhere, "transaction", "leg-shared", Leg("wallet-there"))]);
        await db.SaveChangesAsync(ct);

        Assert.Equal(3, await ManualOpeningFold.RunOnceAsync(db, NullLogger.Instance, ct));

        Assert.Equal(0, AccountData(db, "wallet-here").GetProperty("openingCents").GetInt64());
        Assert.Equal(0, AccountData(db, "wallet-there", Elsewhere).GetProperty("openingCents").GetInt64());
    }

    // a device keeps one row per id, so a row two spaces hold for one account is one row to it
    [Fact]
    public async Task A_row_two_spaces_hold_for_one_account_counts_once_as_a_device_counts_it()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        await SeededAsync(db);
        const string Elsewhere = "space-fixture-other";
        var there = new Space { Id = Elsewhere };
        db.Spaces.Add(there);
        await db.SaveChangesAsync(ct);
        var again = new Dictionary<string, JsonElement> { ["accountId"] = J(Loan), ["date"] = J("2026-06-02"), ["amountCents"] = J(30_000), ["currency"] = J("EUR") };
        await new SyncWriter(db).ApplyAsync(there, null, [new(Guid.NewGuid().ToString("N"), Elsewhere, "transaction", "r3", again, RowStamp)]);
        await db.SaveChangesAsync(ct);

        Assert.Equal(1, await ManualOpeningFold.RunOnceAsync(db, NullLogger.Instance, ct));

        Assert.Equal(-1_049_000, AccountData(db, Loan).GetProperty("openingCents").GetInt64());
    }

    [Fact]
    public void The_stamp_stands_behind_a_derived_one_too_and_stays_inside_the_room_for_a_stamp()
    {
        var clock = "0mxa00000-0000-" + new string('d', 36);
        Assert.Equal($"{clock}~254dc303", ManualOpeningFold.StampBehind(clock, "254dc303"));
        Assert.Equal($"{clock}~~254dc303", ManualOpeningFold.StampBehind($"{clock}~abc1234", "254dc303"));
        var deep = ManualOpeningFold.StampBehind($"{clock}~~~~~~abc1234", "254dc303");
        Assert.Equal($"{clock}~~~~~~~254dc3", deep);
        Assert.Equal(64, deep.Length);
        Assert.Equal("000000000-0000-derived~254dc303", ManualOpeningFold.StampBehind("000000000-0000-derived", "254dc303"));
    }

    [Fact]
    public void An_asset_keeps_its_known_date_and_an_account_without_one_gets_none()
    {
        Assert.Equal("2026-06-01", ManualOpeningFold.OpeningDateOf("2026-06-01", liability: false));
        Assert.Equal("2026-06-02", ManualOpeningFold.OpeningDateOf("2026-06-01", liability: true));
        Assert.Equal("2027-01-01", ManualOpeningFold.OpeningDateOf("2026-12-31", liability: true));
        Assert.Null(ManualOpeningFold.OpeningDateOf(null, liability: true));
        Assert.Null(ManualOpeningFold.OpeningDateOf("yesterday", liability: false));
    }
}
