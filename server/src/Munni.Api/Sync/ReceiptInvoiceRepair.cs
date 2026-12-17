using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;

namespace Munni.Api.Sync;

/// #734 repair: an invoice a shop added after the receipt was fetched got its file, and the receipt never named it. A
/// later fetch asks for the last weeks only, so a receipt older than that would stay without. Once per database.
public static class ReceiptInvoiceRepair
{
    public const string SettingKey = "repair:receipt-invoices:2026-12-17";
    // the most a shop's fetch attaches to one receipt
    private const int MostDocuments = 10;
    private const int Batch = 50;
    private const string PdfType = "application/pdf";

    public static async Task<int> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return 0;
        var receipts = await RepairAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{receipts} receipts at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("receipt-invoice repair: {Receipts} receipt(s) now name the invoice that came after them", receipts);
        }
        return receipts;
    }

    public static async Task<int> RepairAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var keys = await db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == ReceiptFeeds.ReceiptEntity && !r.Deleted && r.EntityId.StartsWith(ImportIds.FetchedReceiptPrefix))
            .OrderBy(r => r.SpaceId).ThenBy(r => r.EntityId)
            .Select(r => new RowKey(r.SpaceId, r.EntityId))
            .ToListAsync(ct);
        var receipts = 0;
        foreach (var batch in keys.Chunk(Batch))
        {
            foreach (var key in batch) receipts += await NameAsync(db, key, ct);
            await db.SaveChangesAsync(ct);
            // the files just read hold megabytes
            db.ChangeTracker.Clear();
        }
        return receipts;
    }

    private static async Task<int> NameAsync(AppDbContext db, RowKey key, CancellationToken ct)
    {
        var row = await db.EntityRows.FindAsync([key.SpaceId, ReceiptFeeds.ReceiptEntity, key.EntityId], ct);
        if (row is null) return 0;
        var named = ReceiptFileSplit.DocumentsNamed(row);
        var later = await FilesAfterAsync(db, key, named, ct);
        if (later.Count == 0 || await db.Spaces.FindAsync([key.SpaceId], ct) is not { } space) return 0;

        using var data = JsonDocument.Parse(row.DataJson);
        var documents = named == 0
            ? []
            : data.RootElement.GetProperty(ReceiptFileSplit.DocumentsField).EnumerateArray().Select(document => document.Clone()).ToList();
        foreach (var (fileId, dataUrl) in later) documents.Add(Entry(data.RootElement, documents.Count, fileId, dataUrl));

        var op = ReceiptFileSplit.DocumentsOp(key.SpaceId, key.EntityId, JsonSerializer.SerializeToElement(documents), ServerHlc.Now());
        var (_, accepted) = await new SyncWriter(db).ApplyAsync(space, null, [op]);
        return accepted;
    }

    /// the files filed behind the last document the receipt names, up to the first place that holds none
    private static async Task<List<(string FileId, string DataUrl)>> FilesAfterAsync(AppDbContext db, RowKey key, int named, CancellationToken ct)
    {
        var files = new List<(string, string)>();
        for (var place = named; place < MostDocuments; place++)
        {
            var fileId = ImportIds.ReceiptFileId(key.EntityId, ImportIds.ReceiptDocumentSlot(place));
            var file = await db.EntityRows.AsNoTracking()
                .FirstOrDefaultAsync(r => r.SpaceId == key.SpaceId && r.Entity == ReceiptFileSplit.FileEntity && r.EntityId == fileId && !r.Deleted, ct);
            if (file is null) break;
            using var data = JsonDocument.Parse(file.DataJson);
            if (!data.RootElement.TryGetProperty(ReceiptFileSplit.DataUrlField, out var held) || held.GetString() is not { Length: > 0 } dataUrl) break;
            files.Add((fileId, dataUrl));
        }
        return files;
    }

    /// spelled as the ingest spells one; the file's own name was never kept, so the order's number names it
    private static JsonElement Entry(JsonElement receipt, int place, string fileId, string dataUrl)
    {
        var comma = dataUrl.IndexOf(',', StringComparison.Ordinal);
        var head = comma > 0 ? dataUrl[..comma] : string.Empty;
        var mime = head.StartsWith("data:", StringComparison.Ordinal) ? head["data:".Length..].Split(';')[0] : PdfType;
        var order = receipt.TryGetProperty("storeRef", out var reference) && reference.GetString() is { Length: > 0 } text
            ? text.Replace(':', '-')
            : "receipt";
        return JsonSerializer.SerializeToElement(new
        {
            kind = "invoice",
            mime,
            filename = $"{order}-invoice{(place == 0 ? string.Empty : $"-{place + 1}")}{(mime == PdfType ? ".pdf" : string.Empty)}",
            sizeBytes = Bytes(dataUrl.Length - comma - 1, dataUrl),
            fileId,
        });
    }

    private static int Bytes(int base64Length, string dataUrl)
    {
        var padding = dataUrl.EndsWith("==", StringComparison.Ordinal) ? 2 : dataUrl.EndsWith('=') ? 1 : 0;
        return Math.Max(0, (base64Length / 4 * 3) - padding);
    }

    private sealed record RowKey(string SpaceId, string EntityId);
}
