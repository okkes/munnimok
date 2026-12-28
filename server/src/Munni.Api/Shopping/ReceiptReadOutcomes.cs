using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Shopping;

/// what one read of a receipt's lines came to, under the id the device gave that read: a device whose answer was lost
/// on the way asks again under the same id and gets this, not a second read. No text of the receipt is in it
public class ReceiptReadOutcome
{
    public Guid UserId { get; set; }
    public required string ReadId { get; set; }

    /// <summary>What was asked, as a mark: an id that comes back with another question is refused.</summary>
    public required string Asked { get; set; }
    public required string ReplyJson { get; set; }
    public DateTimeOffset At { get; set; }
}

public static class ReceiptReadOutcomes
{
    public const int MaxReadId = 64;
    public const int MaxAsked = 16;

    /// as long as a device may stay away in the middle of a run; the device forgets its unanswered ids after as long
    public static readonly TimeSpan Kept = TimeSpan.FromDays(30);

    public static bool IsReadId(string value) => value.Length is > 0 and <= MaxReadId && value.All(c => char.IsAsciiLetterOrDigit(c) || c == '-');

    public static string AskedMark(string spaceId, string receiptId, IReadOnlyList<int>? lines) =>
        ReceiptLineCats.Hash($"{spaceId}\u0001{receiptId}\u0001{(lines is null ? "all" : string.Join(',', lines))}");

    /// <summary>Added to the caller's unit of work, so that it is saved together with the count of the read it stands for.</summary>
    public static void Keep(AppDbContext db, Guid user, string readId, string asked, ReceiptLinesReply reply, DateTimeOffset now) =>
        db.ReceiptReadOutcomes.Add(new ReceiptReadOutcome { UserId = user, ReadId = readId, Asked = asked, ReplyJson = JsonSerializer.Serialize(reply), At = now });

    public static ReceiptLinesReply? ReplyOf(ReceiptReadOutcome kept) => JsonSerializer.Deserialize<ReceiptLinesReply>(kept.ReplyJson);

    public static async Task ForgetOldAsync(AppDbContext db, DateTimeOffset now, CancellationToken ct)
    {
        var before = now - Kept;
        var old = db.ReceiptReadOutcomes.Where(o => o.At < before);
        if (db.Database.IsRelational())
        {
            // one statement: two requests that clear the same rows must not meet in a failed save
            await old.ExecuteDeleteAsync(ct);
            return;
        }
        db.ReceiptReadOutcomes.RemoveRange(await old.ToListAsync(ct));
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Everything kept for a person who deletes their account; the caller saves.</summary>
    public static async Task ForgetPersonAsync(AppDbContext db, Guid user, CancellationToken ct) =>
        db.ReceiptReadOutcomes.RemoveRange(await db.ReceiptReadOutcomes.Where(o => o.UserId == user).ToListAsync(ct));
}
