using System.Text.Json;
using Munni.Api.Accounts;
using Munni.Api.Social;
using Munni.Api.Sync;
using Munni.Api.Validation;
using Xunit;

namespace Munni.Api.Tests;

public class ValidationTests
{
    [Theory]
    [InlineData("", false)]
    [InlineData("   ", false)]
    [InlineData("Okkes", true)]
    public void UpdateMe_requires_a_display_name(string name, bool valid)
    {
        var result = new UpdateMeRequestValidator().Validate(new UpdateMeRequest(name));
        Assert.Equal(valid, result.IsValid);
    }

    [Fact]
    public void UpdateMe_rejects_names_over_100_chars()
    {
        var result = new UpdateMeRequestValidator().Validate(new UpdateMeRequest(new string('x', 101)));
        Assert.False(result.IsValid);
    }

    [Fact]
    public void UpdateMe_accepts_a_small_dataurl_picture_but_caps_it()
    {
        // client downscales uploads to ≤256px JPEG (~15-25 KB) — well under the 64 KB cap
        var small = "data:image/jpeg;base64," + new string('A', 20_000);
        Assert.True(new UpdateMeRequestValidator().Validate(new UpdateMeRequest("Okkes", small)).IsValid);

        var huge = "data:image/jpeg;base64," + new string('A', 70_000);
        Assert.False(new UpdateMeRequestValidator().Validate(new UpdateMeRequest("Okkes", huge)).IsValid);
    }

    [Fact]
    public void FriendRequest_rejects_empty_guid()
    {
        Assert.False(new SendFriendRequestValidator().Validate(new SendFriendRequest(Guid.Empty)).IsValid);
        Assert.True(new SendFriendRequestValidator().Validate(new SendFriendRequest(Guid.NewGuid())).IsValid);
    }

    [Theory]
    [InlineData("contributor", true)]
    [InlineData("owner", true)]
    [InlineData("admin", false)]
    [InlineData("", false)]
    public void SpaceInvite_restricts_roles(string role, bool valid)
    {
        var result = new SendSpaceInviteValidator().Validate(new SendSpaceInvite(Guid.NewGuid(), role, "Home"));
        Assert.Equal(valid, result.IsValid);
    }

    [Theory]
    [InlineData("2026-01-01", null, true)]
    [InlineData("2026-01-01", "savings", true)]
    [InlineData("", null, false)]
    [InlineData("01-01-2026", null, false)]
    [InlineData("2024-02-29", null, true)]
    [InlineData("2026-13-45", null, false)]
    [InlineData("2026-02-29", null, false)]
    [InlineData("0000-00-00", null, false)]
    [InlineData("2026-01-01", "sock", false)]
    public void Attach_requires_a_dated_gate_and_a_known_type(string historyFrom, string? type, bool valid)
    {
        var result = new AttachAccountRequestValidator().Validate(new AttachAccountRequest("feed-1", "acct-1", historyFrom, type));
        Assert.Equal(valid, result.IsValid);
    }

    private static SyncOpDto Op(string entity = "transaction") =>
        new("op1", "space1", entity, "e1", new Dictionary<string, JsonElement>(), "0000000001-0000-dev");

    [Fact]
    public void Push_accepts_a_wellformed_request()
    {
        var result = new PushRequestValidator().Validate(new PushRequest("device-1", [Op()]));
        Assert.True(result.IsValid);
    }

    [Fact]
    public void Push_accepts_the_overlay_entities()
    {
        // a missing whitelist entry strands the owner's outbox with 400s (the feed import pushes these)
        Assert.True(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "txMeta")])).IsValid);
        Assert.True(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "accountLink")])).IsValid);
        Assert.True(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "recurring")])).IsValid);
        Assert.True(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "recurringDismiss")])).IsValid);
    }

    [Fact]
    public void Push_accepts_plans_and_composite_subject_ids()
    {
        // a missing whitelist entry or a 64-char EntityId cap poisoned real outboxes: one rejected op blocked the rest
        // #128: a mirrored plan subject id is `psub:plan:{space-uuid}:{kind}:{period}:{segment}:{uuid}`
        Assert.True(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "plan")])).IsValid);
        var subjectId = $"psub:plan:{Guid.NewGuid()}:actual:2026-07-01:recurring:{Guid.NewGuid()}";
        Assert.True(subjectId.Length > 64);
        Assert.True(new SyncOpDtoValidator().Validate(Op(entity: "planSubject") with { EntityId = subjectId }).IsValid);
        Assert.True(new SyncOpDtoValidator().Validate(Op(entity: "graph")).IsValid);
        Assert.True(new SyncOpDtoValidator().Validate(Op(entity: "linePreference")).IsValid);
        Assert.False(new SyncOpDtoValidator().Validate(Op(entity: "allocation")).IsValid);
        Assert.False(new SyncOpDtoValidator().Validate(Op() with { EntityId = new string('x', 129) }).IsValid);
    }

    [Fact]
    public void Push_accepts_the_activity_history_entity()
    {
        Assert.True(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "activity")])).IsValid);
    }

    [Fact]
    public void Push_accepts_the_receipts_v3_entities()
    {
        // a missing whitelist entry poisons the outbox (the 2.20.1 lesson)
        Assert.True(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "storeConn")])).IsValid);
        Assert.True(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "storeConnLink")])).IsValid);
        Assert.True(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "receiptLink")])).IsValid);
        // the longest v3 composite id stays inside the 128 cap
        var sclinkId = $"sclink:{Guid.NewGuid()}:{Guid.NewGuid()}";
        Assert.True(new SyncOpDtoValidator().Validate(Op(entity: "storeConnLink") with { EntityId = sclinkId }).IsValid);
    }

    [Fact]
    public void Push_rejects_unknown_entities_and_missing_ids()
    {
        Assert.False(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(entity: "user")])).IsValid);
        Assert.False(new PushRequestValidator().Validate(new PushRequest("", [Op()])).IsValid);
        Assert.False(new SyncOpDtoValidator().Validate(Op() with { OpId = "" }).IsValid);
        Assert.False(new SyncOpDtoValidator().Validate(Op() with { Hlc = "" }).IsValid);
    }

    private static SyncOpDto ReceiptFile(int dataUrlChars) => Op(entity: "receiptFile") with
    {
        Fields = new()
        {
            ["ownerId"] = JsonSerializer.SerializeToElement("receipt-1"),
            ["dataUrl"] = JsonSerializer.SerializeToElement("data:application/pdf;base64," + new string('A', dataUrlChars)),
        },
    };

    private static Dictionary<string, JsonElement> Named(IEnumerable<string> names) =>
        names.ToDictionary(name => name, _ => JsonSerializer.SerializeToElement("x"));

    [Fact]
    public void Push_takes_a_receipt_file_far_larger_than_any_the_app_makes()
    {
        // a 2048 px receipt photo is a few MB as a data URL; an invoice of 9 MB is rare
        Assert.True(new SyncOpDtoValidator().Validate(ReceiptFile(12_000_000)).IsValid);
        var widest = Named(Enumerable.Range(0, SyncOpDtoValidator.MaxFields).Select(i => $"field{i}"));
        Assert.True(new SyncOpDtoValidator().Validate(Op() with { Fields = widest }).IsValid);
    }

    [Fact]
    public void Push_refuses_a_change_too_heavy_or_too_wide_to_keep()
    {
        Assert.False(new SyncOpDtoValidator().Validate(ReceiptFile(SyncOpDtoValidator.MaxFieldBytes)).IsValid);
        var wide = Named(Enumerable.Range(0, SyncOpDtoValidator.MaxFields + 1).Select(i => $"field{i}"));
        Assert.False(new SyncOpDtoValidator().Validate(Op() with { Fields = wide }).IsValid);
        var longName = Named([new string('k', SyncOpDtoValidator.MaxFieldNameLength + 1)]);
        Assert.False(new SyncOpDtoValidator().Validate(Op() with { Fields = longName }).IsValid);
        Assert.False(new PushRequestValidator().Validate(new PushRequest("device-1", [Op(), Op() with { Fields = wide }])).IsValid);
    }

    [Fact]
    public void Push_caps_the_batch_size()
    {
        var ops = Enumerable.Range(0, 1001).Select(_ => Op()).ToList();
        Assert.False(new PushRequestValidator().Validate(new PushRequest("device-1", ops)).IsValid);
    }

}
