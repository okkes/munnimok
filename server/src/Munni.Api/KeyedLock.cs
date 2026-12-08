namespace Munni.Api;

/// <summary>One holder at a time per key, inside this process. The API runs as one instance per environment and the
/// tests' database has no row locks, so a check-then-write that must not interleave takes this, not a database lock.</summary>
public static class KeyedLock
{
    private sealed class Entry
    {
        public readonly SemaphoreSlim Gate = new(1, 1);
        public int Waiting;
    }

    private static readonly Dictionary<string, Entry> Entries = new(StringComparer.Ordinal);

    public static async Task<IDisposable> AcquireAsync(string key, CancellationToken ct = default)
    {
        Entry entry;
        lock (Entries)
        {
            if (!Entries.TryGetValue(key, out entry!)) Entries[key] = entry = new Entry();
            entry.Waiting++;
        }
        try
        {
            await entry.Gate.WaitAsync(ct);
        }
        catch
        {
            Leave(key, entry);
            throw;
        }
        return new Holder(key, entry);
    }

    private static void Leave(string key, Entry entry)
    {
        lock (Entries)
        {
            if (--entry.Waiting == 0) Entries.Remove(key);
        }
    }

    private sealed class Holder(string key, Entry entry) : IDisposable
    {
        private int _released;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _released, 1) == 1) return;
            entry.Gate.Release();
            Leave(key, entry);
        }
    }
}
