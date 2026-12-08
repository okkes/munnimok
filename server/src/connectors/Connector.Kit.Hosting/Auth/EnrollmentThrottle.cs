using Connector.Kit.Errors;
using Microsoft.Extensions.Options;

namespace Connector.Kit.Hosting.Auth;

/// one budget for everybody, since behind the proxy every caller has the same address; a fixed window, so a right code
/// is refused for at most one window whatever anybody else guessed
public sealed class EnrollmentThrottle(IOptions<ConnectorOptions> options, TimeProvider time)
{
    private readonly Lock _gate = new();
    private DateTimeOffset _windowEnds = DateTimeOffset.MinValue;
    private int _spent;

    /// an attempt spends its share before the code is checked and a redeemed code gives it back: counting only after
    /// the check would let a burst of parallel guesses all pass before the first of them had failed
    public async Task<T> RedeemAsync<T>(Func<Task<T>> redeem)
    {
        ArgumentNullException.ThrowIfNull(redeem);

        var window = Spend();
        try
        {
            var redeemed = await redeem();
            GiveBack(window);
            return redeemed;
        }
        catch (Exception ex) when (ex is not ConnectorException)
        {
            // cancelled or a database that did not answer: no verdict on the code, so no guess either
            GiveBack(window);
            throw;
        }
    }

    private DateTimeOffset Spend()
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            if (now >= _windowEnds)
            {
                _windowEnds = now.AddSeconds(options.Value.Timeouts.EnrollmentFailureWindowSeconds);
                _spent = 0;
            }

            if (_spent >= options.Value.EnrollmentFailuresPerWindow)
            {
                throw new ConnectorException(ErrorCode.RateLimited, "too many wrong enrollment codes in this window")
                {
                    RetryAfterSeconds = Math.Max(1, (int)Math.Ceiling((_windowEnds - now).TotalSeconds)),
                };
            }

            _spent++;
            return _windowEnds;
        }
    }

    private void GiveBack(DateTimeOffset window)
    {
        lock (_gate)
        {
            // a window that has ended took its count with it
            if (window == _windowEnds && _spent > 0) _spent--;
        }
    }
}
