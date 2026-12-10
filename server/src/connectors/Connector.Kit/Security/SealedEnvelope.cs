using System.Buffers.Text;
using System.Security.Cryptography;
using Connector.Kit.Errors;

namespace Connector.Kit.Security;

// the one AES-256-GCM envelope every sealed value of the kit is written in: {prefix}.{kid}.{nonce}.{ciphertext}.{tag},
// base64url; the prefix says what kind of value it is, so one kind is never read as another
internal static class SealedEnvelope
{
    private const int NonceBytes = 12;
    private const int TagBytes = 16;

    public static string Seal(string prefix, string kid, byte[] key, byte[] plaintext, byte[] associatedData)
    {
        var nonce = RandomNumberGenerator.GetBytes(NonceBytes);
        var ciphertext = new byte[plaintext.Length];
        var tag = new byte[TagBytes];

        using var gcm = new AesGcm(key, TagBytes);
        gcm.Encrypt(nonce, plaintext, ciphertext, tag, associatedData);

        return string.Join('.', prefix, kid, B64(nonce), B64(ciphertext), B64(tag));
    }

    // every refusal is SessionExpired: a caller probing with altered values learns nothing from which check failed
    public static byte[] Open(string value, string prefix, Func<string, byte[]?> keyFor, byte[] associatedData, string what)
    {
        if (string.IsNullOrWhiteSpace(value)) throw ConnectorException.SessionExpired($"empty {what}");

        var parts = value.Split('.');
        if (parts.Length != 5 || parts[0] != prefix) throw ConnectorException.SessionExpired($"malformed {what}");

        var key = keyFor(parts[1]) ?? throw ConnectorException.SessionExpired("unknown key id");

        byte[] nonce, ciphertext, tag;
        try
        {
            nonce = UnB64(parts[2]);
            ciphertext = UnB64(parts[3]);
            tag = UnB64(parts[4]);
        }
        catch (FormatException)
        {
            throw ConnectorException.SessionExpired($"malformed {what} encoding");
        }

        if (nonce.Length != NonceBytes || tag.Length != TagBytes)
        {
            throw ConnectorException.SessionExpired($"malformed {what} envelope");
        }

        var plaintext = new byte[ciphertext.Length];
        try
        {
            using var gcm = new AesGcm(key, TagBytes);
            gcm.Decrypt(nonce, ciphertext, tag, plaintext, associatedData);
        }
        catch (CryptographicException)
        {
            throw ConnectorException.SessionExpired($"{what} failed authentication");
        }

        return plaintext;
    }

    private static string B64(ReadOnlySpan<byte> bytes) => Base64Url.EncodeToString(bytes);

    private static byte[] UnB64(string value) => Base64Url.DecodeFromChars(value);
}
