using Munni.Api.Data;

namespace Munni.Api.Shopping;

/// a reader model the operator chose by name keeps answering under that name after its successor is out, so the choice
/// is moved to the successor. Once per database: the older model chosen again afterwards is the operator's own choice.
/// No choice at all follows the reader's default by itself
public static class ReaderModelFold
{
    public const string SettingKey = "fold:reader-model:5-6";

    private static readonly Dictionary<string, string> Successors = new(StringComparer.Ordinal)
    {
        ["claude-opus-5-5"] = "claude-opus-5-6",
        ["claude-sonnet-5-5"] = "claude-sonnet-5-6",
    };

    /// <summary>Whether a stored choice was moved.</summary>
    public static async Task<bool> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return false;
        var chosen = await db.AppSettings.FindAsync([ReceiptReadEndpoints.ModelKey], ct);
        var successor = chosen is null ? null : Successors.GetValueOrDefault(chosen.Value);
        if (successor is not null) chosen!.Value = successor;
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{(successor is null ? "nothing to move" : "moved")} at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (successor is not null && logger.IsEnabled(LogLevel.Information)) logger.LogInformation("reader model: the chosen model moved to {Model}", successor);
        return successor is not null;
    }
}
