using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Shopping;

/// what one read of a receipt's photo came to, under the id the device gave that read. TEMPORARY, only to finish a read
/// whose answer was lost: it goes when the device says it has the reading, and after a day in any case. The pictures are
/// never in it, only their mark; a picture a person keeps is a receiptFile row of the receipt's space, which nothing here
/// touches
public class PhotoRead
{
    public required string ReadId { get; set; }
    public Guid UserId { get; set; }

    /// <summary>Which pictures were sent, as a mark: an id that comes back with others is refused.</summary>
    public required string Pictures { get; set; }

    /// <summary>Empty once the device has the reading: the id stays known, so a try still on its way is not read again.</summary>
    public required string ReplyJson { get; set; }
    public DateTimeOffset At { get; set; }
}

public static class PhotoReads
{
    public const int MaxMark = 64;

    /// the app forgets a read it got no answer for after as long
    public static readonly TimeSpan Kept = TimeSpan.FromHours(24);

    public static string MarkOf(IReadOnlyList<ReceiptPhoto> photos)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (var photo in photos)
        {
            // the length first: two pictures never read as one of both together
            hash.AppendData(Encoding.ASCII.GetBytes($"{photo.MediaType}:{photo.Bytes.Length}:"));
            hash.AppendData(photo.Bytes);
        }
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    /// <summary>Added to the caller's unit of work, so that it is saved together with the count of the read it stands for.</summary>
    public static void Keep(AppDbContext db, Guid user, string readId, string pictures, ReceiptReadReply reply, DateTimeOffset now) =>
        db.PhotoReads.Add(new PhotoRead { ReadId = readId, UserId = user, Pictures = pictures, ReplyJson = JsonSerializer.Serialize(reply), At = now });

    /// <summary>The answer to an id that is known; null: it names no read (any more).</summary>
    public static async Task<IResult?> KnownAsync(AppDbContext db, Guid user, string readId, string pictures, DateTimeOffset now, CancellationToken ct)
    {
        await ForgetOldAsync(db, now, ct);
        var kept = await db.PhotoReads.AsNoTracking().FirstOrDefaultAsync(r => r.ReadId == readId, ct);
        if (kept is null) return null;
        if (kept.UserId != user) return Results.NotFound();
        if (kept.Pictures != pictures) return Results.BadRequest();
        return kept.ReplyJson.Length == 0 ? Results.StatusCode(StatusCodes.Status410Gone) : Results.Ok(JsonSerializer.Deserialize<ReceiptReadReply>(kept.ReplyJson));
    }

    /// <summary>The device has the reading on its receipt. The same answer whatever the id names, so asking tells nothing.</summary>
    public static async Task TakenAsync(AppDbContext db, Guid user, string readId, CancellationToken ct)
    {
        var kept = await db.PhotoReads.FirstOrDefaultAsync(r => r.ReadId == readId && r.UserId == user, ct);
        if (kept is null || kept.ReplyJson.Length == 0) return;
        kept.ReplyJson = string.Empty;
        await db.SaveChangesAsync(ct);
    }

    public static async Task ForgetOldAsync(AppDbContext db, DateTimeOffset now, CancellationToken ct)
    {
        var before = now - Kept;
        var old = db.PhotoReads.Where(r => r.At < before);
        if (db.Database.IsRelational())
        {
            // one statement: two requests that clear the same rows must not meet in a failed save
            await old.ExecuteDeleteAsync(ct);
            return;
        }
        db.PhotoReads.RemoveRange(await old.ToListAsync(ct));
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Everything kept for a person who deletes their account; the caller saves.</summary>
    public static async Task ForgetPersonAsync(AppDbContext db, Guid user, CancellationToken ct) =>
        db.PhotoReads.RemoveRange(await db.PhotoReads.Where(r => r.UserId == user).ToListAsync(ct));
}
