namespace Munni.Api.Owed;

/// <summary>One thing another service still has to be told. It is written in the save that makes it true here and goes
/// once that service confirmed it, so neither a restart nor a service that is away loses it.</summary>
public sealed class OwedStep
{
    public const int MaxKind = 32;
    public const int MaxKey = 128;

    /// <summary>Who does it: <see cref="IOwedStepHandler.Kind"/>.</summary>
    public required string Kind { get; set; }

    /// <summary>What it is about, one step each: a connector session, a person at the sign-in service.</summary>
    public required string Key { get; set; }

    public Guid? UserId { get; set; }

    /// <summary>What the handler needs to do it once the row it came from is gone. Never a secret.</summary>
    public string? DetailJson { get; set; }

    public int Attempts { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset NextAttemptAt { get; set; }
}

public enum StepEnd
{
    /// <summary>Confirmed, or there is nothing left to do there.</summary>
    Done,

    /// <summary>It answered, and did not do it.</summary>
    Refused,

    /// <summary>Nobody answered: the other steps of this kind would find the same.</summary>
    Away,
}

/// <param name="End">how the try ended</param>
/// <param name="Code">the service's own word for it, where it gave one</param>
public sealed record StepAnswer(StepEnd End, string? Code = null);

public interface IOwedStepHandler
{
    string Kind { get; }

    /// <summary>Asks once. Asked again for the same step it must change nothing. Throws only when <paramref name="ct"/> ends it.</summary>
    Task<StepAnswer> TryAsync(OwedStep step, CancellationToken ct);
}
