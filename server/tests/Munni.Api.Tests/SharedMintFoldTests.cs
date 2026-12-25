using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

public class SharedMintFoldTests
{
    private const string Here = "space-here";
    private const string There = "space-there";
    private const string Feed = "feed-fixture";
    private const string Payment = "tx-fixture";
    private const string WalletHere = "wallet-here";
    private const string WalletThere = "wallet-there";
    private const string Made = "0mxa00000-0000-phone";
    private const string Named = "0mxa00001-0000-phone";
    private static readonly string Shared = ImportIds.LegacyMintId(Payment);

    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"shared-mint-{Guid.NewGuid():N}").Options);

    private static JsonElement J<T>(T value) => JsonSerializer.SerializeToElement(value);

    private static SyncOpDto Op(string space, string entity, string id, Dictionary<string, JsonElement> fields, string hlc = Made, bool deleted = false) =>
        new(Guid.NewGuid().ToString("N"), space, entity, id, fields, hlc, deleted);

    private static Dictionary<string, JsonElement> Entry(string wallet, string peer = Payment, long amountCents = 2_500) => new()
    {
        ["accountId"] = J(wallet),
        ["date"] = J("2026-07-05"),
        ["amountCents"] = J(amountCents),
        ["currency"] = J("EUR"),
        ["merchant"] = J("Corner shop"),
        ["linkedAccountId"] = J("acct-bank"),
        ["transferPeerId"] = J(peer),
    };

    private static Dictionary<string, JsonElement> Story(string wallet, string peer, string txId = Payment) => new()
    {
        ["txId"] = J(txId),
        ["linkedAccountId"] = J(wallet),
        ["transferPeerId"] = J(peer),
    };

    private static async Task ApplyAsync(AppDbContext db, string spaceId, params SyncOpDto[] ops)
    {
        var space = await db.Spaces.FindAsync(spaceId);
        if (space is null)
        {
            space = new Space { Id = spaceId };
            db.Spaces.Add(space);
        }
        await new SyncWriter(db).ApplyAsync(space, null, ops);
        await db.SaveChangesAsync();
    }

    /// one bank payment read in two spaces, each naming a wallet of its own as the other side
    private static async Task<AppDbContext> TwoSpacesAsync()
    {
        var db = Db();
        await ApplyAsync(db, Feed, Op(Feed, "transaction", Payment, new() { ["accountId"] = J("acct-bank"), ["amountCents"] = J(-2_500) }));
        await ApplyAsync(db, Here,
            Op(Here, "transaction", Shared, Entry(WalletHere)),
            Op(Here, "txMeta", ImportIds.TxMetaId(Here, Payment), Story(WalletHere, Shared), Named));
        await ApplyAsync(db, There,
            Op(There, "transaction", Shared, Entry(WalletThere)),
            Op(There, "txMeta", ImportIds.TxMetaId(There, Payment), Story(WalletThere, Shared), Named));
        return db;
    }

    private static EntityRow? RowOf(AppDbContext db, string space, string entity, string id) =>
        db.EntityRows.AsNoTracking().SingleOrDefault(r => r.SpaceId == space && r.Entity == entity && r.EntityId == id);

    private static JsonElement Data(AppDbContext db, string space, string entity, string id) =>
        JsonDocument.Parse(RowOf(db, space, entity, id)!.DataJson).RootElement;

    private static Dictionary<string, string> Stamps(AppDbContext db, string space, string entity, string id) =>
        JsonSerializer.Deserialize<Dictionary<string, string>>(RowOf(db, space, entity, id)!.FieldVersionsJson)!;

    [Fact]
    public async Task Two_spaces_that_hold_one_id_each_get_an_entry_of_their_own()
    {
        using var db = await TwoSpacesAsync();
        var mineHere = ImportIds.MintId(Payment, WalletHere);
        var mineThere = ImportIds.MintId(Payment, WalletThere);

        var outcome = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(2, outcome.Moved);
        Assert.Equal(2, outcome.Repointed);
        Assert.NotEqual(mineHere, mineThere);
        Assert.True(RowOf(db, Here, "transaction", Shared)!.Deleted);
        Assert.True(RowOf(db, There, "transaction", Shared)!.Deleted);
        var here = Data(db, Here, "transaction", mineHere);
        Assert.False(RowOf(db, Here, "transaction", mineHere)!.Deleted);
        Assert.Equal(WalletHere, here.GetProperty("accountId").GetString());
        Assert.Equal(2_500, here.GetProperty("amountCents").GetInt64());
        Assert.Equal("Corner shop", here.GetProperty("merchant").GetString());
        Assert.Equal(Payment, here.GetProperty("transferPeerId").GetString());
        Assert.Equal(Here, here.GetProperty("mintedFor").GetString());
        Assert.Equal(WalletThere, Data(db, There, "transaction", mineThere).GetProperty("accountId").GetString());
        Assert.Null(RowOf(db, Here, "transaction", mineThere));
        Assert.Equal(mineHere, Data(db, Here, "txMeta", ImportIds.TxMetaId(Here, Payment)).GetProperty("transferPeerId").GetString());
        Assert.Equal(mineThere, Data(db, There, "txMeta", ImportIds.TxMetaId(There, Payment)).GetProperty("transferPeerId").GetString());
    }

    [Fact]
    public async Task Every_wallet_still_counts_its_one_entry()
    {
        using var db = await TwoSpacesAsync();

        await SharedMintFold.FoldAsync(db, CancellationToken.None);

        foreach (var (space, wallet) in new[] { (Here, WalletHere), (There, WalletThere) })
        {
            var live = db.EntityRows.AsNoTracking().Where(r => r.SpaceId == space && r.Entity == "transaction" && !r.Deleted).ToList()
                .Select(r => JsonDocument.Parse(r.DataJson).RootElement)
                .Where(d => d.GetProperty("accountId").GetString() == wallet)
                .ToList();
            Assert.Equal(2_500, Assert.Single(live).GetProperty("amountCents").GetInt64());
        }
    }

    [Fact]
    public async Task Every_value_moves_right_behind_the_stamp_it_had_so_a_change_made_since_wins()
    {
        using var db = await TwoSpacesAsync();
        var mine = ImportIds.MintId(Payment, WalletHere);
        var holder = ImportIds.TxMetaId(Here, Payment);

        await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(Made + "~", Stamps(db, Here, "transaction", mine)["amountCents"]);
        Assert.Equal(Made + "~", Stamps(db, Here, "transaction", Shared)[LwwMerge.DeletedField]);
        Assert.Equal(Named + "~", Stamps(db, Here, "txMeta", holder)["transferPeerId"]);
        // somebody took the wallet off the payment on a phone that was offline: their change is the newer one
        await ApplyAsync(db, Here, Op(Here, "txMeta", holder, new() { ["transferPeerId"] = J<string?>(null) }, "0mxa00002-0000-phone"));
        Assert.Equal(JsonValueKind.Null, Data(db, Here, "txMeta", holder).GetProperty("transferPeerId").ValueKind);
    }

    [Fact]
    public async Task An_entry_one_space_holds_keeps_its_id()
    {
        using var db = Db();
        await ApplyAsync(db, Here,
            Op(Here, "transaction", Shared, Entry(WalletHere)),
            Op(Here, "txMeta", ImportIds.TxMetaId(Here, Payment), Story(WalletHere, Shared), Named));
        var before = db.SyncOps.Count();

        var outcome = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(0, outcome.Moved);
        Assert.False(RowOf(db, Here, "transaction", Shared)!.Deleted);
        Assert.Equal(before, db.SyncOps.Count());
    }

    [Fact]
    public async Task A_row_two_spaces_share_that_is_no_counter_entry_is_left_alone()
    {
        using var db = Db();
        await ApplyAsync(db, Here, Op(Here, "transaction", "row-shared", Entry(WalletHere)));
        await ApplyAsync(db, There, Op(There, "transaction", "row-shared", Entry(WalletThere)));

        var outcome = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(0, outcome.Moved);
        Assert.False(RowOf(db, Here, "transaction", "row-shared")!.Deleted);
        Assert.False(RowOf(db, There, "transaction", "row-shared")!.Deleted);
    }

    [Fact]
    public async Task The_entry_of_one_space_moves_where_the_other_space_ended_its_own()
    {
        using var db = await TwoSpacesAsync();
        await ApplyAsync(db, There, Op(There, "transaction", Shared, new(), "0mxa00005-0000-phone", deleted: true));

        var outcome = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(1, outcome.Moved);
        Assert.False(RowOf(db, Here, "transaction", ImportIds.MintId(Payment, WalletHere))!.Deleted);
        Assert.Null(RowOf(db, There, "transaction", ImportIds.MintId(Payment, WalletThere)));
    }

    [Fact]
    public async Task A_parts_entry_moves_and_only_that_part_names_the_new_one()
    {
        using var db = Db();
        var partRef = ImportIds.PartMintRef(Payment, "part-1");
        var shared = ImportIds.LegacyMintId(partRef);
        static JsonElement Parts(string wallet, string peer) => J(new object[]
        {
            new { id = "part-1", amountCents = -1_000, linkedAccountId = wallet, transferPeerId = peer },
            new { id = "part-2", amountCents = -1_500, catId = "cat-food" },
        });
        await ApplyAsync(db, Here,
            Op(Here, "transaction", shared, Entry(WalletHere, partRef, 1_000)),
            Op(Here, "txMeta", ImportIds.TxMetaId(Here, Payment), new() { ["txId"] = J(Payment), ["splits"] = Parts(WalletHere, shared) }, Named));
        await ApplyAsync(db, There,
            Op(There, "transaction", shared, Entry(WalletThere, partRef, 1_000)),
            Op(There, "txMeta", ImportIds.TxMetaId(There, Payment), new() { ["txId"] = J(Payment), ["splits"] = Parts(WalletThere, shared) }, Named));

        var outcome = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(2, outcome.Moved);
        Assert.Equal(2, outcome.Repointed);
        var mine = ImportIds.MintId(partRef, WalletHere);
        Assert.Equal(Here, Data(db, Here, "transaction", mine).GetProperty("mintedFor").GetString());
        var parts = Data(db, Here, "txMeta", ImportIds.TxMetaId(Here, Payment)).GetProperty("splits");
        Assert.Equal(mine, parts[0].GetProperty("transferPeerId").GetString());
        Assert.Equal(-1_000, parts[0].GetProperty("amountCents").GetInt64());
        Assert.Equal("cat-food", parts[1].GetProperty("catId").GetString());
        Assert.False(parts[1].TryGetProperty("transferPeerId", out _));
        Assert.Equal(Named + "~", Stamps(db, Here, "txMeta", ImportIds.TxMetaId(Here, Payment))["splits"]);
    }

    [Fact]
    public async Task A_payment_that_carries_its_own_story_names_the_new_entry_too()
    {
        using var db = Db();
        var own = new Dictionary<string, JsonElement>
        {
            ["accountId"] = J("acct-cash"),
            ["amountCents"] = J(-2_500),
            ["linkedAccountId"] = J(WalletHere),
            ["transferPeerId"] = J(Shared),
        };
        await ApplyAsync(db, Here, Op(Here, "transaction", Payment, own, Named), Op(Here, "transaction", Shared, Entry(WalletHere)));
        await ApplyAsync(db, There,
            Op(There, "transaction", Shared, Entry(WalletThere)),
            Op(There, "txMeta", ImportIds.TxMetaId(There, Payment), Story(WalletThere, Shared), Named));

        var outcome = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(2, outcome.Moved);
        Assert.Equal(ImportIds.MintId(Payment, WalletHere), Data(db, Here, "transaction", Payment).GetProperty("transferPeerId").GetString());
        Assert.Equal(-2_500, Data(db, Here, "transaction", Payment).GetProperty("amountCents").GetInt64());
    }

    [Fact]
    public async Task A_pointer_that_names_another_account_is_counted_and_left_as_it_is()
    {
        using var db = await TwoSpacesAsync();
        const string Third = "space-third";
        await ApplyAsync(db, Third, Op(Third, "txMeta", ImportIds.TxMetaId(Third, Payment), Story("wallet-gone", Shared), Named));

        var outcome = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(2, outcome.Moved);
        Assert.Equal(1, outcome.PointersLeft);
        Assert.Equal(Shared, Data(db, Third, "txMeta", ImportIds.TxMetaId(Third, Payment)).GetProperty("transferPeerId").GetString());
    }

    [Fact]
    public async Task What_else_names_the_old_id_is_counted_by_kind_and_not_changed()
    {
        using var db = await TwoSpacesAsync();
        await ApplyAsync(db, Here,
            Op(Here, "receipt", "receipt-1", new() { ["txId"] = J(Shared), ["total"] = J(2_500) }),
            Op(Here, "txMeta", ImportIds.TxMetaId(Here, Shared), new() { ["txId"] = J(Shared), ["catId"] = J("cat-food") }));

        var outcome = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(1, outcome.OtherReferences["receipt"]);
        Assert.Equal(1, outcome.OtherReferences["txMeta"]);
        Assert.Equal(Shared, Data(db, Here, "receipt", "receipt-1").GetProperty("txId").GetString());
    }

    [Fact]
    public async Task Two_rows_under_one_id_on_one_account_are_left_alone()
    {
        using var db = Db();
        await ApplyAsync(db, Here, Op(Here, "transaction", Shared, Entry(WalletHere)));
        await ApplyAsync(db, There, Op(There, "transaction", Shared, Entry(WalletHere)));

        var outcome = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(0, outcome.Moved);
        Assert.False(RowOf(db, Here, "transaction", Shared)!.Deleted);
    }

    [Fact]
    public async Task It_runs_once_per_database()
    {
        using var db = await TwoSpacesAsync();

        Assert.Equal(2, await SharedMintFold.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));
        var after = db.SyncOps.Count();
        Assert.Equal(0, await SharedMintFold.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));

        Assert.Equal(after, db.SyncOps.Count());
        Assert.NotNull(await db.AppSettings.FindAsync(SharedMintFold.SettingKey));
    }

    [Fact]
    public async Task A_second_pass_over_a_moved_database_changes_nothing()
    {
        using var db = await TwoSpacesAsync();
        await SharedMintFold.FoldAsync(db, CancellationToken.None);
        var after = db.SyncOps.Count();

        var again = await SharedMintFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(0, again.Moved);
        Assert.Equal(after, db.SyncOps.Count());
    }
}
