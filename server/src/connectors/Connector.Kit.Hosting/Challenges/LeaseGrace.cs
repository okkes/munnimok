namespace Connector.Kit.Hosting.Challenges;

/// a lease that lapsed while this control plane stood still says nothing about its agent, which could not renew it and
/// may hold a finished result: leases are taken back only once agents have had a lease's length to come back
internal sealed class LeaseGrace(TimeProvider time, TimeSpan lease)
{
    private DateTimeOffset? _since;
    private DateTimeOffset _last;

    /// <summary>A round is about to run; false while the agents still have time.</summary>
    public bool MayTakeBack()
    {
        var now = time.GetUtcNow();
        // no round for so long although none failed: the machine itself stood still
        if (_since is null || now - _last > lease) _since = now;
        _last = now;
        return now - _since >= lease;
    }

    public void Failed() => _since = null;
}
