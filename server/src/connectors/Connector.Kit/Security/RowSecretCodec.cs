using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;

namespace Connector.Kit.Security;

// the key is the bundle ring's (never in the database) derived for this one use, so a stored value never opens as a bundle;
// the AAD names table, column, row and parent, so a value copied into another row or column fails authentication
public sealed class RowSecretCodec(IBundleKeyRing keys)
{
    public const string Prefix = "rs_v1";

    private static readonly byte[] Purpose = "munni connector row secret v1"u8.ToArray();

    private readonly ConcurrentDictionary<string, byte[]> _derived = new(StringComparer.Ordinal);

    public static bool IsSealed(string? value) =>
        value is not null && value.StartsWith(Prefix + ".", StringComparison.Ordinal);

    public string Seal(string plaintext, RowSecretBinding binding)
    {
        ArgumentNullException.ThrowIfNull(plaintext);

        var (kid, ringKey) = keys.Current;
        var clear = Encoding.UTF8.GetBytes(plaintext);
        var sealedValue = SealedEnvelope.Seal(Prefix, kid, Derived(kid, ringKey), clear, binding.AssociatedData());
        CryptographicOperations.ZeroMemory(clear);

        return sealedValue;
    }

    // a refusal is SessionExpired, as for a bundle: the run cannot go on and the person signs in again
    public string Open(string sealedValue, RowSecretBinding binding)
    {
        var clear = SealedEnvelope.Open(
            sealedValue,
            Prefix,
            kid => keys.TryGet(kid, out var ringKey) ? Derived(kid, ringKey) : null,
            binding.AssociatedData(),
            "stored secret");

        var plaintext = Encoding.UTF8.GetString(clear);
        CryptographicOperations.ZeroMemory(clear);
        return plaintext;
    }

    private byte[] Derived(string kid, byte[] ringKey) =>
        _derived.GetOrAdd(kid, _ => HKDF.DeriveKey(HashAlgorithmName.SHA256, ringKey, 32, salt: [], info: Purpose));
}

/// <summary>Where a sealed value belongs. Every part is authenticated, none is secret.</summary>
public readonly record struct RowSecretBinding(string Table, string Column, string RowId, string ParentId)
{
    internal byte[] AssociatedData() => Encoding.UTF8.GetBytes($"{Table}|{Column}|{RowId}|{ParentId}");
}
