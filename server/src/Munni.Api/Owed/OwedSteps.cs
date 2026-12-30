using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Owed;

public sealed class OwedSteps(AppDbContext db, IEnumerable<IOwedStepHandler> handlers, TimeProvider time)
{
    /// <summary>Written down with the caller's next save; one that is there already stays as it is.</summary>
    public static async Task OweAsync(AppDbContext db, OwedStep step, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(step);
        if (await db.OwedSteps.FindAsync([step.Kind, step.Key], ct) is not null) return;
        step.CreatedAt = now;
        step.NextAttemptAt = now;
        db.OwedSteps.Add(step);
    }

    public static Task<bool> StandsAsync(AppDbContext db, string kind, string key, CancellationToken ct) =>
        db.OwedSteps.AsNoTracking().AnyAsync(s => s.Kind == kind && s.Key == key, ct);

    /// <summary>Asks for one step now. A step that is no longer there was done by somebody else meanwhile.</summary>
    public async Task<StepAnswer> SettleAsync(string kind, string key, CancellationToken ct)
    {
        if (handlers.FirstOrDefault(h => h.Kind == kind) is not { } handler) return new StepAnswer(StepEnd.Away);
        return await SettleAsync(kind, key, handler.TryAsync, ct);
    }

    /// <param name="kind">the step's kind</param>
    /// <param name="key">the step's key</param>
    /// <param name="attempt">the try itself, for a caller that has more to tell the service than what may be stored</param>
    /// <param name="ct">ends the try; the step stays</param>
    public async Task<StepAnswer> SettleAsync(string kind, string key, Func<OwedStep, CancellationToken, Task<StepAnswer>> attempt, CancellationToken ct)
    {
        // the person's own ask and the background one can meet: the second finds it done
        using var held = await KeyedLock.AcquireAsync($"owed-step:{kind}:{key}", ct);
        var step = await db.OwedSteps.AsNoTracking().FirstOrDefaultAsync(s => s.Kind == kind && s.Key == key, ct);
        if (step is null)
        {
            Forget(kind, key);
            return new StepAnswer(StepEnd.Done);
        }
        var answer = await attempt(step, ct);
        await NoteAsync(step, answer);
        return answer;
    }

    /// <summary>Not asked: the service was found away a moment ago.</summary>
    public async Task PostponeAsync(string kind, string key, CancellationToken ct)
    {
        using var held = await KeyedLock.AcquireAsync($"owed-step:{kind}:{key}", ct);
        var step = await db.OwedSteps.AsNoTracking().FirstOrDefaultAsync(s => s.Kind == kind && s.Key == key, ct);
        if (step is not null) await NoteAsync(step, new StepAnswer(StepEnd.Away));
    }

    // what the service did is written down whoever hung up meanwhile
    private async Task NoteAsync(OwedStep step, StepAnswer answer)
    {
        Forget(step.Kind, step.Key);
        if (answer.End == StepEnd.Done)
        {
            db.OwedSteps.Remove(step);
        }
        else
        {
            step.Attempts++;
            step.NextAttemptAt = RetryPace.Next(step.Attempts, time.GetUtcNow());
            db.OwedSteps.Update(step);
        }
        await db.SaveChangesAsync(CancellationToken.None);
    }

    // the copy this context wrote down is older than what the lock let us read
    private void Forget(string kind, string key)
    {
        if (db.OwedSteps.Local.FirstOrDefault(s => s.Kind == kind && s.Key == key) is { } known) db.Entry(known).State = EntityState.Detached;
    }
}
