using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Connector.Kit.Errors;

namespace Connector.Kit.Security;

// wire form sb_v1.{kid}.{nonce}.{ciphertext}.{tag}, base64url AES-256-GCM; the AAD binds provider, subject and manifest
// version: a stolen blob cannot be replayed for another user, and one from before a breaking adapter change is rejected
public sealed class SealedBundleCodec
{
    private const string Prefix = "sb_v1";

    // cb_v1 keeps credential and session bundles apart: same key, algorithm and AAD, so a mixed-up one would decrypt and
    // then fail deserialising; Open checks the prefix first and refuses the wrong kind as malformed
    private const string CredentialPrefix = "cb_v1";

    private readonly IBundleKeyRing _keys;
    private readonly TimeProvider _time;

    public SealedBundleCodec(IBundleKeyRing keys, TimeProvider? time = null)
    {
        _keys = keys;
        _time = time ?? TimeProvider.System;
    }

    public string Seal(BundlePayload payload, BundleBinding binding) =>
        Seal(payload, binding, Prefix);

    public string SealCredentials(CredentialPayload payload, BundleBinding binding) =>
        Seal(payload, binding, CredentialPrefix);

    public CredentialPayload OpenCredentials(string bundle, BundleBinding binding) =>
        Open<CredentialPayload>(bundle, binding, CredentialPrefix);

    private string Seal<T>(T payload, BundleBinding binding, string prefix)
        where T : ISealedPayload
    {
        ArgumentNullException.ThrowIfNull(payload);

        var (kid, key) = _keys.Current;
        var plaintext = JsonSerializer.SerializeToUtf8Bytes(payload, BundleJson.Options);
        var sealedBundle = SealedEnvelope.Seal(prefix, kid, key, plaintext, AssociatedData(binding));
        CryptographicOperations.ZeroMemory(plaintext);

        return sealedBundle;
    }

    // every rejection (unknown kid, malformed, AAD mismatch, expiry) is SessionExpired so a probing caller learns nothing
    public BundlePayload Open(string bundle, BundleBinding binding) =>
        Open<BundlePayload>(bundle, binding, Prefix);

    private T Open<T>(string bundle, BundleBinding binding, string prefix)
        where T : ISealedPayload
    {
        var plaintext = SealedEnvelope.Open(
            bundle, prefix, kid => _keys.TryGet(kid, out var key) ? key : null, AssociatedData(binding), "bundle");

        T payload;
        try
        {
            payload = JsonSerializer.Deserialize<T>(plaintext, BundleJson.Options)
                      ?? throw ConnectorException.SessionExpired("empty bundle payload");
        }
        catch (JsonException)
        {
            // authenticated but not this route's shape: minted by something other than this codec
            throw ConnectorException.SessionExpired("bundle payload is not readable");
        }

        CryptographicOperations.ZeroMemory(plaintext);

        if (payload.ExpiresAt <= _time.GetUtcNow()) throw ConnectorException.SessionExpired("bundle expired");

        return payload;
    }

    private static byte[] AssociatedData(BundleBinding b) =>
        Encoding.UTF8.GetBytes($"{b.ProviderId}|{b.Subject}|{b.ManifestVersion}");
}

/// <summary>Who a bundle is for. Every field is authenticated, none is secret.</summary>
public readonly record struct BundleBinding(string ProviderId, string Subject, int ManifestVersion);

// checked after the AEAD, so an expired blob is refused rather than read
public interface ISealedPayload
{
    DateTimeOffset ExpiresAt { get; }
}

// for a provider whose session cannot be refreshed and would need a daily login; the connector keeps no copy.
// Shorter-lived than a session bundle: a password never rotates and cannot be revoked from here
public sealed record CredentialPayload : ISealedPayload
{
    public int V { get; init; } = 1;

    [JsonPropertyName("session_id")]
    public required string SessionId { get; init; }

    public required string Provider { get; init; }

    [JsonPropertyName("issued_at")]
    public required DateTimeOffset IssuedAt { get; init; }

    [JsonPropertyName("expires_at")]
    public required DateTimeOffset ExpiresAt { get; init; }

    // exactly what was posted, revalidated through the manifest's input validator on redemption: no smuggled undeclared key
    public required IReadOnlyDictionary<string, string> Inputs { get; init; }
}

// plaintext of a bundle; for an agent-custody provider it carries no secret, only a pointer to the agent and profile
public sealed record BundlePayload : ISealedPayload
{
    public int V { get; init; } = 1;

    [JsonPropertyName("session_id")]
    public required string SessionId { get; init; }

    // the session's sign-ins are counted, so of two the newer is told without a clock; 0 on one sealed before they were
    public int Number { get; init; }

    public required string Provider { get; init; }

    [JsonPropertyName("issued_at")]
    public required DateTimeOffset IssuedAt { get; init; }

    [JsonPropertyName("expires_at")]
    public required DateTimeOffset ExpiresAt { get; init; }

    // tokens for T1/T2, a browser storage state for T2/T3, an agent pointer only for T4
    public required SessionMaterial Material { get; init; }

    // non-secret provider settings (country, language) so a later fetch need not resend them
    public IReadOnlyDictionary<string, string> Config { get; init; } =
        new Dictionary<string, string>(StringComparer.Ordinal);

    public IReadOnlyList<ReachableAccount> Accounts { get; init; } = [];
}

public sealed record ReachableAccount
{
    [JsonPropertyName("external_id")]
    public required string ExternalId { get; init; }

    public required string Type { get; init; }

    [JsonPropertyName("display_name")]
    public string? DisplayName { get; init; }
}

internal static class BundleJson
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
}
