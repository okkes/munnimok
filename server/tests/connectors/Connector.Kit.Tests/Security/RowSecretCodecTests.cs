using System.Security.Cryptography;
using System.Text;
using Connector.Kit.Errors;
using Connector.Kit.Security;
using Xunit;

namespace Connector.Kit.Tests;

// what a person typed rests in the control plane's database only sealed: under the environment's key, bound to its row
public sealed class RowSecretCodecTests
{
    private const string Typed = """{"username":"someone@example.test","password":"hunter2-made-up"}""";

    private static readonly RowSecretBinding Inputs = new("jobs", "inputs", "job_one", "ses_one");

    private static byte[] KeyFor(string kid) => SHA256.HashData(Encoding.UTF8.GetBytes("connector.kit.tests:" + kid));

    private static BundleKeyRing Ring(string currentKid, params string[] kids) =>
        new(currentKid, kids.ToDictionary(k => k, KeyFor, StringComparer.Ordinal));

    private static RowSecretCodec Codec(string currentKid = "k1", params string[] kids) =>
        new(Ring(currentKid, kids.Length == 0 ? [currentKid] : kids));

    [Fact]
    public void A_sealed_value_hides_what_was_typed_and_opens_to_it_for_its_own_row()
    {
        var codec = Codec();

        var stored = codec.Seal(Typed, Inputs);

        Assert.StartsWith("rs_v1.k1.", stored, StringComparison.Ordinal);
        Assert.True(RowSecretCodec.IsSealed(stored));
        Assert.DoesNotContain("hunter2-made-up", stored, StringComparison.Ordinal);
        Assert.DoesNotContain("someone@example.test", stored, StringComparison.Ordinal);
        Assert.Equal(Typed, codec.Open(stored, Inputs));

        // a fresh nonce each time: two rows holding the same password do not hold the same text
        Assert.NotEqual(stored, codec.Seal(Typed, Inputs));
    }

    [Theory]
    [InlineData("jobs", "inputs", "job_two", "ses_one")]
    [InlineData("jobs", "inputs", "job_one", "ses_two")]
    [InlineData("jobs", "material", "job_one", "ses_one")]
    [InlineData("challenges", "answer", "job_one", "ses_one")]
    public void A_value_moved_to_another_row_or_column_does_not_open(string table, string column, string rowId, string parentId)
    {
        var codec = Codec();
        var stored = codec.Seal(Typed, Inputs);

        var refused = Assert.Throws<ConnectorException>(() => codec.Open(stored, new RowSecretBinding(table, column, rowId, parentId)));

        Assert.Equal(ErrorCode.SessionExpired, refused.Code);
    }

    [Fact]
    public void A_value_is_not_a_bundle_and_a_bundle_is_not_a_value_under_the_same_ring()
    {
        var ring = Ring("k1", "k1");
        var codec = new RowSecretCodec(ring);
        var bundles = new SealedBundleCodec(ring, TestTime.AtAnchor());
        var binding = new BundleBinding("jumbo", "u_someone", 1);

        var stored = codec.Seal(Typed, Inputs);
        var asBundle = "sb_v1" + stored[RowSecretCodec.Prefix.Length..];
        Assert.Equal(ErrorCode.SessionExpired, Assert.Throws<ConnectorException>(() => bundles.Open(asBundle, binding)).Code);

        var bundle = bundles.Seal(
            new BundlePayload
            {
                SessionId = "ses_one",
                Provider = "jumbo",
                IssuedAt = TestTime.Anchor,
                ExpiresAt = TestTime.Anchor.AddDays(1),
                Material = SessionMaterial.ForAgent("agt_1", "prf_1"),
            },
            binding);
        var asValue = RowSecretCodec.Prefix + bundle["sb_v1".Length..];

        // the key is derived for row values alone: the bundle key itself never opens one
        Assert.Equal(ErrorCode.SessionExpired, Assert.Throws<ConnectorException>(() => codec.Open(asValue, Inputs)).Code);
    }

    [Theory]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(4)]
    public void An_altered_value_does_not_open(int segment)
    {
        var codec = Codec();
        var parts = codec.Seal(Typed, Inputs).Split('.');
        var bytes = System.Buffers.Text.Base64Url.DecodeFromChars(parts[segment]);
        bytes[0] ^= 0x01;
        parts[segment] = System.Buffers.Text.Base64Url.EncodeToString(bytes);

        Assert.Equal(ErrorCode.SessionExpired, Assert.Throws<ConnectorException>(() => codec.Open(string.Join('.', parts), Inputs)).Code);
    }

    [Theory]
    [InlineData("")]
    [InlineData("""{"password":"typed-before-sealing"}""")]
    [InlineData("rs_v1.k1.aaa.bbb")]
    [InlineData("rs_v1.k1.!!!.bbb.ccc")]
    public void What_was_never_sealed_does_not_open(string value)
    {
        Assert.Equal(ErrorCode.SessionExpired, Assert.Throws<ConnectorException>(() => Codec().Open(value, Inputs)).Code);
    }

    [Fact]
    public void A_rotated_ring_seals_with_its_new_key_and_opens_what_the_old_one_sealed_until_that_key_is_retired()
    {
        var stored = Codec("k1", "k1").Seal(Typed, Inputs);

        var rotated = Codec("k2", "k1", "k2");
        Assert.StartsWith("rs_v1.k2.", rotated.Seal(Typed, Inputs), StringComparison.Ordinal);
        Assert.Equal(Typed, rotated.Open(stored, Inputs));

        Assert.Equal(ErrorCode.SessionExpired, Assert.Throws<ConnectorException>(() => Codec("k2", "k2").Open(stored, Inputs)).Code);
    }
}
