using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Requests;

/// what one request of a person came to, under the key their app made for that one intent: an app whose answer was lost
/// asks again under the same key and gets this, and nothing happens a second time. Ids and flags only, never a text
public class RequestOutcome
{
    public Guid UserId { get; set; }
    public required string RequestKey { get; set; }

    /// <summary>What was asked, as a mark: a key that comes back with another question is refused.</summary>
    public required string Asked { get; set; }

    /// <summary>Null while the answer is not known: saved with the request's own change, before there was one to keep.</summary>
    public int? Status { get; set; }
    public string? BodyJson { get; set; }
    public DateTimeOffset At { get; set; }
}

public static class RequestOutcomes
{
    public const int MaxKey = 64;
    public const int MaxAsked = 16;

    /// longer than an app is left open on a change it could not confirm
    public static readonly TimeSpan Kept = TimeSpan.FromDays(7);

    public static bool IsKey(string value) => value.Length is > 0 and <= MaxKey && value.All(c => char.IsAsciiLetterOrDigit(c) || c == '-');

    public static string AskedMark(string method, string target, string body) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{method}\u0001{target}\u0001{body}")))[..MaxAsked];

    public static async Task ForgetOldAsync(AppDbContext db, DateTimeOffset now, CancellationToken ct)
    {
        var before = now - Kept;
        var old = db.RequestOutcomes.Where(o => o.At < before);
        if (db.Database.IsRelational())
        {
            // one statement: two requests that clear the same rows must not meet in a failed save
            await old.ExecuteDeleteAsync(ct);
            return;
        }
        db.RequestOutcomes.RemoveRange(await old.ToListAsync(ct));
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Everything kept for a person who deletes their account; the caller saves.</summary>
    public static async Task ForgetPersonAsync(AppDbContext db, Guid user, CancellationToken ct) =>
        db.RequestOutcomes.RemoveRange(await db.RequestOutcomes.Where(o => o.UserId == user).ToListAsync(ct));
}
