using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

// #734: the invoice of an order came after the order's receipt; its file was kept and the receipt never named it
public class ReceiptInvoiceRepairTests
{
    private const string Feed = "feed-shop";
    private const string Pdf = "data:application/pdf;base64,JVBERi0=";
    private const string Stamp = "000000100-0000-srv";

    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"receipt-invoices-{Guid.NewGuid():N}").Options);

    private static async Task RowAsync(AppDbContext db, string entity, string id, object fields, bool removed = false)
    {
        var space = await db.Spaces.FindAsync(Feed) ?? db.Spaces.Add(new Space { Id = Feed }).Entity;
        var data = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(JsonSerializer.Serialize(fields))!;
        var ops = new List<SyncOpDto> { new(Guid.NewGuid().ToString("N"), Feed, entity, id, data, Stamp) };
        if (removed) ops.Add(new(Guid.NewGuid().ToString("N"), Feed, entity, id, new(), "000000200-0000-srv", true));
        await new SyncWriter(db).ApplyAsync(space, null, ops);
        await db.SaveChangesAsync();
    }

    private static string FileId(string receiptId, int place) => ImportIds.ReceiptFileId(receiptId, ImportIds.ReceiptDocumentSlot(place));

    private static Task FileAsync(AppDbContext db, string receiptId, int place, bool removed = false) =>
        RowAsync(db, ReceiptFileSplit.FileEntity, FileId(receiptId, place), new { ownerId = receiptId, dataUrl = Pdf }, removed);

    private static JsonElement Receipt(AppDbContext db, string id) =>
        JsonDocument.Parse(db.EntityRows.AsNoTracking().Single(r => r.Entity == "receipt" && r.EntityId == id).DataJson).RootElement;

    [Fact]
    public async Task A_receipt_names_the_invoice_that_was_filed_after_it_and_keeps_everything_else()
    {
        using var db = Db();
        const string without = "rcp2:shop:c1:o-1";
        const string half = "rcp2:shop:c1:o-2";
        await RowAsync(db, "receipt", without, new { storeRef = "shop:o-1", totalCents = 1598, items = new[] { new { name = "Kabel" } } });
        await FileAsync(db, without, 0);
        await RowAsync(db, "receipt", half, new { storeRef = "shop:o-2", documents = new[] { new { kind = "invoice", mime = "application/pdf", filename = "eerste.pdf", fileId = FileId(half, 0) } } });
        await FileAsync(db, half, 0);
        await FileAsync(db, half, 1);

        Assert.Equal(2, await ReceiptInvoiceRepair.RepairAsync(db, CancellationToken.None));

        var repaired = Receipt(db, without);
        var document = Assert.Single(repaired.GetProperty("documents").EnumerateArray());
        Assert.Equal(FileId(without, 0), document.GetProperty("fileId").GetString());
        Assert.Equal("application/pdf", document.GetProperty("mime").GetString());
        Assert.Equal("shop-o-1-invoice.pdf", document.GetProperty("filename").GetString());
        Assert.Equal(5, document.GetProperty("sizeBytes").GetInt32());
        Assert.Equal(1598, repaired.GetProperty("totalCents").GetInt32());
        Assert.Equal("Kabel", repaired.GetProperty("items")[0].GetProperty("name").GetString());
        Assert.Equal(
            ["eerste.pdf", "shop-o-2-invoice-2.pdf"],
            Receipt(db, half).GetProperty("documents").EnumerateArray().Select(d => d.GetProperty("filename").GetString()));

        Assert.Equal(0, await ReceiptInvoiceRepair.RepairAsync(db, CancellationToken.None));
    }

    [Fact]
    public async Task A_receipt_with_nothing_filed_a_removed_one_and_a_scan_are_left_alone()
    {
        using var db = Db();
        await RowAsync(db, "receipt", "rcp2:shop:c1:o-3", new { storeRef = "shop:o-3" });
        await RowAsync(db, "receipt", "rcp2:shop:c1:o-4", new { storeRef = "shop:o-4" }, removed: true);
        await FileAsync(db, "rcp2:shop:c1:o-4", 0);
        await RowAsync(db, "receipt", "rcp2:shop:c1:o-5", new { storeRef = "shop:o-5" });
        await FileAsync(db, "rcp2:shop:c1:o-5", 0, removed: true);
        await RowAsync(db, "receipt", "scan:1", new { totalCents = 5 });
        var ops = await db.SyncOps.CountAsync();

        Assert.Equal(0, await ReceiptInvoiceRepair.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));

        Assert.Equal(ops, await db.SyncOps.CountAsync());
        Assert.NotNull(await db.AppSettings.FindAsync(ReceiptInvoiceRepair.SettingKey));
    }

    [Fact]
    public async Task It_runs_once_per_database()
    {
        using var db = Db();
        await RowAsync(db, "receipt", "rcp2:shop:c1:o-6", new { storeRef = "shop:o-6" });
        await FileAsync(db, "rcp2:shop:c1:o-6", 0);
        Assert.Equal(1, await ReceiptInvoiceRepair.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));
        await RowAsync(db, "receipt", "rcp2:shop:c1:o-7", new { storeRef = "shop:o-7" });
        await FileAsync(db, "rcp2:shop:c1:o-7", 0);
        Assert.Equal(0, await ReceiptInvoiceRepair.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));
    }
}
