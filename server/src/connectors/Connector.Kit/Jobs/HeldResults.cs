namespace Connector.Kit.Jobs;

/// <summary>What the control plane made of a result it was offered.</summary>
public enum HandOver
{
    Taken,

    /// <summary>No answer, or "not now".</summary>
    Later,

    /// <summary>It does not take this result from this agent now: the job went back to the queue, or is over.</summary>
    Refused,
}

public sealed record HeldResultLimits
{
    /// <summary>The control plane's stalls last minutes, and a lost result has the whole run done again at the bank or shop.</summary>
    public TimeSpan KeptFor { get; init; } = TimeSpan.FromMinutes(30);

    /// <summary>Long enough for a job that went back to the queue to come round to this agent again.</summary>
    public TimeSpan KeptRefused { get; init; } = TimeSpan.FromMinutes(10);

    public TimeSpan FirstPause { get; init; } = TimeSpan.FromSeconds(1);

    public TimeSpan LongestPause { get; init; } = TimeSpan.FromSeconds(30);

    public int MaxHeld { get; init; } = 8;

    public long MaxBytes { get; init; } = 32L * 1024 * 1024;
}

/// <summary>How a result is offered, and what its run is told: exactly one of <paramref name="Landed"/> and <paramref name="LetGo"/> is called.</summary>
public sealed record HeldOffer(Func<byte[], CancellationToken, Task<HandOver>> Hand, Action Landed, Func<Task> LetGo);

/// <summary>A line for the log about a kept result: its job and what happened, never what it holds.</summary>
public sealed record HeldNews(string JobId, string What, bool Lost = false);

// a finished run's result stays with the agent until the control plane has said it has it. In memory only and never
// logged: it holds a person's records and the material of their session
public sealed class HeldResults(TimeProvider time, Action<HeldNews> tell, HeldResultLimits? limits = null) : IDisposable
{
    private readonly HeldResultLimits _limits = limits ?? new HeldResultLimits();
    private readonly Dictionary<string, Held> _held = new(StringComparer.Ordinal);
    private readonly Lock _gate = new();
    private readonly CancellationTokenSource _closing = new();

    private sealed class Held(string jobId, byte[] payload, HeldOffer offer, DateTimeOffset since)
    {
        public string JobId { get; } = jobId;
        public byte[] Payload { get; } = payload;
        public HeldOffer Offer { get; } = offer;
        public DateTimeOffset Since { get; } = since;
        public bool Refused { get; set; }
        public SemaphoreSlim Wake { get; } = new(0);

        // the next try's answer, for whoever asked for one
        public TaskCompletionSource<HandOver> Next { get; set; } = NewNext();

        public static TaskCompletionSource<HandOver> NewNext() => new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    public int Count
    {
        get { lock (_gate) return _held.Count; }
    }

    /// <summary>Offers a result once. False: it was not taken, is kept, and goes on being offered with nobody waiting.</summary>
    public async Task<bool> OfferAsync(string jobId, byte[] payload, HeldOffer offer)
    {
        ArgumentNullException.ThrowIfNull(payload);
        ArgumentNullException.ThrowIfNull(offer);

        var held = new Held(jobId, payload, offer, time.GetUtcNow());
        var answer = await HandAsync(held).ConfigureAwait(false);
        if (answer == HandOver.Taken)
        {
            offer.Landed();
            return true;
        }

        held.Refused = answer == HandOver.Refused;
        tell(new HeldNews(jobId, $"its result was not taken ({answer}); it is kept and offered again"));
        await KeepAsync(held).ConfigureAwait(false);
        return false;
    }

    /// <summary>The job came round to this agent again. True: its result was here and is dealt with, so it is not run a second time.</summary>
    public async Task<bool> OfferAgainAsync(string jobId)
    {
        Held? held;
        Task<HandOver> next;
        lock (_gate)
        {
            if (!_held.TryGetValue(jobId, out held)) return false;
            next = held.Next.Task;
        }

        held.Wake.Release();
        if (await next.ConfigureAwait(false) != HandOver.Refused) return true;

        // refused with the lease in hand: it is not wanted, and the job is run as any other
        Remove(held);
        return false;
    }

    /// <summary>One more offer of everything held, for an agent that is about to stop.</summary>
    public async Task FlushAsync(TimeSpan within)
    {
        List<Held> all;
        lock (_gate) all = [.. _held.Values];
        if (all.Count == 0) return;

        var tries = all.ConvertAll(h => h.Next.Task);
        foreach (var held in all) held.Wake.Release();
        await Task.WhenAny(Task.WhenAll(tries), Task.Delay(within, time)).ConfigureAwait(false);
    }

    /// <summary>The control plane is not ours to hand anything to any more.</summary>
    public void Clear()
    {
        lock (_gate) _held.Clear();
        _closing.Cancel();
    }

    public void Dispose() => _closing.Dispose();

    private async Task KeepAsync(Held held)
    {
        List<Held> pushedOut = [];
        lock (_gate)
        {
            _held[held.JobId] = held;
            // the oldest make room; the newest stays whatever its size
            while (_held.Count > 1 && (_held.Count > _limits.MaxHeld || _held.Values.Sum(h => h.Payload.LongLength) > _limits.MaxBytes))
            {
                var oldest = _held.Values.OrderBy(h => h.Since).First(h => h != held);
                _held.Remove(oldest.JobId);
                pushedOut.Add(oldest);
            }
        }

        _ = Task.Run(() => OfferUntilTakenAsync(held));
        foreach (var gone in pushedOut) await LetGoAsync(gone, "newer results needed its room").ConfigureAwait(false);
    }

    private async Task OfferUntilTakenAsync(Held held)
    {
        var pause = _limits.FirstPause;
        while (Holds(held))
        {
            var left = Left(held);
            if (left <= TimeSpan.Zero)
            {
                if (Remove(held)) await LetGoAsync(held, "nobody took it in time").ConfigureAwait(false);
                return;
            }

            var asked = await WokenAsync(held, WaitOf(held, pause, left)).ConfigureAwait(false);
            if (!Holds(held)) return;
            if (held.Refused && !asked) continue;

            if (await TryAsync(held).ConfigureAwait(false)) return;
            pause = Longer(pause);
        }
    }

    private TimeSpan Left(Held held) => held.Since + (held.Refused ? _limits.KeptRefused : _limits.KeptFor) - time.GetUtcNow();

    // a refused result waits for its job to come round again: offering it over and over changes nothing
    private static TimeSpan WaitOf(Held held, TimeSpan pause, TimeSpan left) => held.Refused || pause > left ? left : pause;

    private TimeSpan Longer(TimeSpan pause) => pause * 2 > _limits.LongestPause ? _limits.LongestPause : pause * 2;

    private async Task<bool> TryAsync(Held held)
    {
        var answer = await HandAsync(held).ConfigureAwait(false);
        var taken = answer == HandOver.Taken && Remove(held);
        if (taken)
        {
            tell(new HeldNews(held.JobId, $"its kept result was taken after {(int)(time.GetUtcNow() - held.Since).TotalSeconds}s"));
            held.Offer.Landed();
        }
        held.Refused = answer == HandOver.Refused;

        TaskCompletionSource<HandOver> told;
        lock (_gate)
        {
            told = held.Next;
            held.Next = Held.NewNext();
        }
        told.TrySetResult(answer);
        return taken;
    }

    private async Task<HandOver> HandAsync(Held held)
    {
        try
        {
            return await held.Offer.Hand(held.Payload, _closing.Token).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            // the kind alone: a message may quote what was sent
            tell(new HeldNews(held.JobId, $"offering its result failed ({ex.GetType().Name})"));
            return HandOver.Later;
        }
    }

    private async Task<bool> WokenAsync(Held held, TimeSpan within)
    {
        using var asked = CancellationTokenSource.CreateLinkedTokenSource(_closing.Token);
        var wake = held.Wake.WaitAsync(asked.Token);
        await Task.WhenAny(wake, Task.Delay(within, time, asked.Token)).ConfigureAwait(false);
        var woken = wake.IsCompletedSuccessfully;
        await asked.CancelAsync().ConfigureAwait(false);
        return woken;
    }

    private async Task LetGoAsync(Held held, string why)
    {
        tell(new HeldNews(held.JobId, $"its result is let go, {why}; the run counts as broken off on munni's side", Lost: true));
        try
        {
            await held.Offer.LetGo().ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            tell(new HeldNews(held.JobId, $"the control plane could not be told that its result is gone ({ex.GetType().Name})"));
        }
    }

    private bool Holds(Held held)
    {
        lock (_gate) return _held.TryGetValue(held.JobId, out var now) && ReferenceEquals(now, held);
    }

    private bool Remove(Held held)
    {
        lock (_gate) return _held.TryGetValue(held.JobId, out var now) && ReferenceEquals(now, held) && _held.Remove(held.JobId);
    }
}
