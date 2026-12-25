using System.Net;
using Connector.Kit.Errors;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Munni.Network;

namespace Connector.Kit.Hosting.Auth;

/// per caller (the address the environment's proxy saw), so one guesser pauses nobody else; every caller together is only
/// watched: a shared ceiling would let anyone's guessing refuse every agent's right code. Fixed windows
public sealed class EnrollmentThrottle(IOptions<ConnectorOptions> options, TimeProvider time, ILogger<EnrollmentThrottle> logger)
{
    private const string Everyone = "*";

    // past this many callers, windows that ended are dropped: a sweep of addresses must not grow the table for ever
    private const int RememberedCallers = 4096;

    private readonly Lock _gate = new();
    private readonly Dictionary<string, Window> _windows = new(StringComparer.Ordinal);

    /// an attempt spends its share before the code is checked and a redeemed code gives it back: counting only after
    /// the check would let a burst of parallel guesses all pass before the first of them had failed
    public async Task<T> RedeemAsync<T>(IPAddress? caller, Func<Task<T>> redeem)
    {
        ArgumentNullException.ThrowIfNull(redeem);

        var spent = Spend(TrustedProxies.BudgetKeyOf(caller));
        try
        {
            var redeemed = await redeem();
            GiveBack(spent);
            return redeemed;
        }
        catch (ConnectorException)
        {
            ReportIfEveryoneIsPast(spent[^1]);
            throw;
        }
        catch (Exception)
        {
            // cancelled or a database that did not answer: no verdict on the code, so no guess either
            GiveBack(spent);
            throw;
        }
    }

    private Window[] Spend(string caller)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            Forget(now);
            var own = Current(caller, now, options.Value.EnrollmentFailuresPerWindow);
            if (own.Spent >= own.Limit)
            {
                throw new ConnectorException(ErrorCode.RateLimited, "too many wrong enrollment codes in this window")
                {
                    RetryAfterSeconds = Math.Max(1, (int)Math.Ceiling((own.Ends - now).TotalSeconds)),
                };
            }

            Window[] windows = [own, Current(Everyone, now, options.Value.EnrollmentFailuresPerWindowEveryone)];
            foreach (var window in windows) window.Spent++;
            return windows;
        }
    }

    private Window Current(string key, DateTimeOffset now, int limit)
    {
        if (_windows.TryGetValue(key, out var window) && now < window.Ends) return window;

        window = new Window(now.AddSeconds(options.Value.Timeouts.EnrollmentFailureWindowSeconds), limit);
        _windows[key] = window;
        return window;
    }

    private void Forget(DateTimeOffset now)
    {
        if (_windows.Count < RememberedCallers) return;
        foreach (var key in _windows.Where(w => w.Value.Ends <= now).Select(w => w.Key).ToList()) _windows.Remove(key);
    }

    // once per window: the operator needs to know guessing is going on, not how often
    private void ReportIfEveryoneIsPast(Window everyone)
    {
        lock (_gate)
        {
            if (everyone.Reported || everyone.Spent < everyone.Limit) return;
            everyone.Reported = true;
        }

        logger.LogWarning("{Count} wrong enrollment codes from every caller together in one window", everyone.Spent);
    }

    // a window that has ended is no longer in the table, so giving back to it changes nothing
    private void GiveBack(Window[] windows)
    {
        lock (_gate)
        {
            foreach (var window in windows.Where(w => w.Spent > 0)) window.Spent--;
        }
    }

    private sealed class Window(DateTimeOffset ends, int limit)
    {
        public DateTimeOffset Ends { get; } = ends;

        public int Limit { get; } = limit;

        public int Spent { get; set; }

        public bool Reported { get; set; }
    }
}
