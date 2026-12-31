using System.Globalization;
using System.Net.Mail;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using FluentValidation;
using Munni.Api.Accounts;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Validation;

/// the relay's connection id (#367) is opaque: only its shape is policed, by ONE rule,
/// since bodies and route segments must agree
public static partial class ConnectionIds
{
    public const int MaxLength = 64;
    public const string Pattern = "^[A-Za-z0-9._:-]+$";

    public static bool IsValid(string id) => id.Length is > 0 and <= MaxLength && Shape().IsMatch(id);

    [GeneratedRegex(Pattern)]
    private static partial Regex Shape();
}

public sealed class RegisterFeedRequestValidator : AbstractValidator<RegisterFeedRequest>
{
    public RegisterFeedRequestValidator()
    {
        RuleFor(r => r.FeedSpaceId).MaximumLength(64)
            .Must(id => FeedAccess.IsFeedShaped(id!)).WithMessage("feed ids are deterministic uuidv5 values")
            .When(r => r.FeedSpaceId is not null);
        RuleFor(r => r.AccountRef).NotEmpty().MaximumLength(64);
    }
}

public sealed class AttachStoreRequestValidator : AbstractValidator<AttachStoreRequest>
{
    public AttachStoreRequestValidator()
    {
        RuleFor(r => r.FeedSpaceId).NotEmpty().MaximumLength(64)
            .Must(FeedAccess.IsFeedShaped).WithMessage("feed ids are deterministic uuidv5 values");
    }
}

public sealed class AttachAccountRequestValidator : AbstractValidator<AttachAccountRequest>
{
    public AttachAccountRequestValidator()
    {
        RuleFor(r => r.FeedSpaceId).NotEmpty().MaximumLength(64);
        RuleFor(r => r.AccountId).NotEmpty().MaximumLength(64);
        // every attachment carries its history gate — never silently unlimited
        // a day that does not exist would still compare as text against every transaction date
        RuleFor(r => r.HistoryFrom).NotEmpty().Matches(@"^\d{4}-\d{2}-\d{2}$").WithMessage("historyFrom must be yyyy-mm-dd")
            .Must(day => DateOnly.TryParseExact(day, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
            .WithMessage("historyFrom must be a real day");
        // the space's pick for the account; absent = the account row's own type
        RuleFor(r => r.Type).Must(t => AccountTypes.All.Contains(t!)).When(r => r.Type is not null)
            .WithMessage("type must be one of " + string.Join(", ", AccountTypes.All));
    }
}

public sealed partial class UpdateMeRequestValidator : AbstractValidator<UpdateMeRequest>
{
    private static readonly string[] AppImages = ["data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,"];

    public UpdateMeRequestValidator()
    {
        RuleFor(r => r.DisplayName).NotEmpty().MaximumLength(100);
        // the picture rides in every member list and friend row: the client fits its data URL under this cap
        RuleFor(r => r.Picture).MaximumLength(65_536);
        // other people's apps draw it: only what the app makes (a photo it shrank, a preset), never an address they would fetch
        RuleFor(r => r.Picture).Must(picture => picture is null || AppImages.Any(prefix => picture.StartsWith(prefix, StringComparison.Ordinal)) || Preset().IsMatch(picture))
            .WithMessage("picture must be a photo the app made or a preset");
        RuleFor(r => r.Country).Matches("^[A-Za-z]{2}$").When(r => !string.IsNullOrEmpty(r.Country));
        // '' is the explicit "clear back to as-recorded" sentinel
        RuleFor(r => r.DisplayCurrency).Matches("^[A-Za-z]{3}$").When(r => !string.IsNullOrEmpty(r.DisplayCurrency));
    }

    /// "icon|#rrggbb": the colour lands in a style, where anything looser could name an outside url
    [GeneratedRegex(@"^[a-z0-9-]{1,64}\|#[0-9A-Fa-f]{6}$")]
    private static partial Regex Preset();
}

public sealed class SendFriendRequestValidator : AbstractValidator<SendFriendRequest>
{
    public SendFriendRequestValidator()
    {
        RuleFor(r => r.ToUserId).NotEmpty();
        // #169: ownership of the piggybacked space is checked in the handler
        RuleFor(r => r.SpaceId).MaximumLength(64);
        RuleFor(r => r.Role).Must(role => SpaceRoles.Assignable.Contains(role!)).When(r => !string.IsNullOrEmpty(r.Role))
            .WithMessage("role must be owner, contributor or reader");
        RuleFor(r => r.SpaceName).MaximumLength(200);
    }
}

public sealed class SendSpaceInviteValidator : AbstractValidator<SendSpaceInvite>
{
    public SendSpaceInviteValidator()
    {
        RuleFor(r => r.ToUserId).NotEmpty();
        RuleFor(r => r.Role).NotEmpty().Must(SpaceRoles.Assignable.Contains).WithMessage("role must be owner, contributor or reader");
        RuleFor(r => r.SpaceName).MaximumLength(200);
    }
}

public sealed class ChangeRoleRequestValidator : AbstractValidator<ChangeRoleRequest>
{
    public ChangeRoleRequestValidator()
    {
        RuleFor(r => r.Role).NotEmpty().Must(SpaceRoles.Assignable.Contains).WithMessage("role must be owner, contributor or reader");
        // #172: the client sends the space's name along for the push text
        RuleFor(r => r.SpaceName).MaximumLength(200);
    }
}

public sealed class SyncOpDtoValidator : AbstractValidator<SyncOpDto>
{
    /// <summary>Fields one change may carry: the widest row the app keeps has under fifty.</summary>
    public const int MaxFields = 200;

    public const int MaxFieldNameLength = 128;

    /// <summary>
    /// What one change's values may weigh, in UTF-8 bytes. The largest the app sends is a receipt file's data URL: a photo
    /// scaled to 2048 px is at most a few MB, a shop's invoice rarely more: well over both.
    /// </summary>
    public const int MaxFieldBytes = 16 * 1024 * 1024;

    private static readonly string[] Entities = ["space", "account", "category", "transaction", "txMeta", "accountLink", "recurring", "recurringDismiss", "budget", "event", "goal", "goalContribution", "debt", "receipt", "receiptLink", "receiptFile", "storeMarker", "storeConn", "storeConnLink", "holding", "lot", "insightDismiss", "plan", "planSubject", "activity", "txSeen", "graph", "linePreference", .. Events.EventScopes.ScopeEntities];

    public SyncOpDtoValidator()
    {
        RuleFor(o => o.OpId).NotEmpty().MaximumLength(64);
        RuleFor(o => o.SpaceId).NotEmpty().MaximumLength(64);
        RuleFor(o => o.Entity).NotEmpty().Must(Entities.Contains).WithMessage("unknown entity");
        // 128, not 64: composite ids are legitimate (`plan:{space-uuid}:{kind}:{period}`, a mirrored `psub:…` on top); too tight
        // a limit 400s the push and POISONS the outbox: everything queued after the op never syncs again
        RuleFor(o => o.EntityId).NotEmpty().MaximumLength(128);
        RuleFor(o => o.Hlc).NotEmpty().MaximumLength(64);
        RuleFor(o => o.Fields).NotNull();
        // refused, not cut: the app parks a refused change and offers it again once a session
        RuleFor(o => o.Fields.Count).LessThanOrEqualTo(MaxFields).When(o => o.Fields is not null)
            .WithMessage($"a change carries at most {MaxFields} fields")
            .WithState(o => new LimitState(Sync.SyncLimits.CodeChangeFields, MaxFields, o.Fields.Count));
        RuleFor(o => o.Fields).Must(fields => LongestName(fields) <= MaxFieldNameLength).When(o => o.Fields is not null)
            .WithMessage($"a field name is at most {MaxFieldNameLength} characters")
            .WithState(o => new LimitState(Sync.SyncLimits.CodeChangeFieldName, MaxFieldNameLength, LongestName(o.Fields)));
        RuleFor(o => o.Fields).Must(fields => Weight(fields) <= MaxFieldBytes).When(o => o.Fields is not null)
            .WithMessage($"a change's values weigh at most {MaxFieldBytes / (1024 * 1024)} MB")
            .WithState(o => new LimitState(Sync.SyncLimits.CodeChangeBytes, MaxFieldBytes, Weight(o.Fields)));
    }

    private static int LongestName(Dictionary<string, JsonElement> fields) => fields.Keys.Select(name => name.Length).DefaultIfEmpty(0).Max();

    // counting stops just past the limit: a refused change is not weighed to its end
    private static long Weight(Dictionary<string, JsonElement> fields)
    {
        long bytes = 0;
        foreach (var value in fields.Values)
        {
            if (value.ValueKind != JsonValueKind.Undefined) bytes += JsonMarshal.GetRawUtf8Value(value).Length;
            if (bytes > MaxFieldBytes) break;
        }
        return bytes;
    }
}

public sealed class PushRequestValidator : AbstractValidator<PushRequest>
{
    public PushRequestValidator()
    {
        RuleFor(r => r.ClientId).NotEmpty().MaximumLength(64);
        RuleFor(r => r.Ops).NotNull();
        RuleFor(r => r.Ops.Count).LessThanOrEqualTo(1000).WithMessage("push at most 1000 ops per request");
        RuleForEach(r => r.Ops).SetValidator(new SyncOpDtoValidator());
    }
}

public sealed class RenameDeviceRequestValidator : AbstractValidator<Munni.Api.Auth.RenameDeviceRequest>
{
    public RenameDeviceRequestValidator()
    {
        RuleFor(r => r.Name).NotEmpty().MaximumLength(60);
    }
}

public sealed class DeviceStandingRequestValidator : AbstractValidator<Munni.Api.Auth.DeviceStandingRequest>
{
    public DeviceStandingRequestValidator()
    {
        RuleFor(r => r.Sub).NotEmpty().MaximumLength(128);
        RuleFor(r => r.DeviceId).NotEmpty().MaximumLength(64);
    }
}

public sealed class SubscribeRequestValidator : AbstractValidator<Munni.Api.Push.SubscribeRequest>
{
    public SubscribeRequestValidator()
    {
        RuleFor(r => r.Kind).Must(k => k is "webpush" or "fcm").WithMessage("kind must be webpush or fcm");
        RuleFor(r => r.Lang).Must(l => l is null or "en" or "nl" or "tr").WithMessage("lang must be en, nl or tr");
        RuleFor(r => r.Endpoint).NotEmpty().MaximumLength(4096);
        When(r => r.Kind == "webpush", () =>
        {
            RuleFor(r => r.Endpoint)
                .MaximumLength(2048)
                .Must(Munni.Api.Push.WebPushServices.IsKnown)
                .WithMessage("endpoint must be a browser push service's https URL");
            RuleFor(r => r.P256dh).NotEmpty().MaximumLength(256);
            RuleFor(r => r.Auth).NotEmpty().MaximumLength(128);
        });
    }
}

/// bundles are sealed material a browser profile can make large, so their cap is generous; input VALUES are never
/// inspected beyond their length: what a user typed into a provider's form is the provider's business
public sealed class ConnectorLoginRequestValidator : AbstractValidator<Connectors.ConnectorLoginRequest>
{
    public ConnectorLoginRequestValidator()
    {
        RuleFor(r => r.ConnectionId).NotEmpty().MaximumLength(ConnectionIds.MaxLength).Matches(ConnectionIds.Pattern);
        RuleFor(r => r.Label).MaximumLength(80);
        RuleFor(r => r.CredentialBundle).MaximumLength(Connectors.ConnectorLoginRequest.BundleMaximumLength);
        RuleFor(r => r.PreferAgent).MaximumLength(64);
        RuleFor(r => r.IdempotencyKey).MaximumLength(128);
        RuleFor(r => r.Inputs).Must(SmallMap).When(r => r.Inputs is not null).WithMessage("inputs: at most 32 keys of 64 chars, values of 4096");
        RuleFor(r => r.Config).Must(SmallMap).When(r => r.Config is not null).WithMessage("config: at most 32 keys of 64 chars, values of 4096");
    }

    private static bool SmallMap(Dictionary<string, string>? map) =>
        map is null || (map.Count <= 32 && map.All(p => p.Key.Length is > 0 and <= 64 && p.Value.Length <= 4096));
}

public sealed class ConnectorAnswerRequestValidator : AbstractValidator<Connectors.ConnectorAnswerRequest>
{
    public ConnectorAnswerRequestValidator()
    {
        RuleFor(r => r.ChallengeId).NotEmpty().MaximumLength(64);
        RuleFor(r => r.Value).MaximumLength(4096);
    }
}

public sealed class ConnectorSyncRequestValidator : AbstractValidator<Connectors.ConnectorSyncRequest>
{
    public ConnectorSyncRequestValidator()
    {
        RuleFor(r => r.ConnectionId).NotEmpty().MaximumLength(ConnectionIds.MaxLength).Matches(ConnectionIds.Pattern);
        RuleFor(r => r.Bundle).NotEmpty().MaximumLength(Connectors.ConnectorLoginRequest.BundleMaximumLength);
        RuleFor(r => r.Since).Matches(@"^\d{4}-\d{2}-\d{2}$").When(r => r.Since is not null).WithMessage("since must be yyyy-mm-dd");
        RuleFor(r => r.Until).Matches(@"^\d{4}-\d{2}-\d{2}$").When(r => r.Until is not null).WithMessage("until must be yyyy-mm-dd");
    }
}

public sealed class ConnectorCollectRequestValidator : AbstractValidator<Connectors.ConnectorCollectRequest>
{
    public ConnectorCollectRequestValidator()
    {
        RuleFor(r => r.Bundle).NotEmpty().MaximumLength(Connectors.ConnectorLoginRequest.BundleMaximumLength);
        RuleFor(r => r.Since).Matches(@"^\d{4}-\d{2}-\d{2}$").When(r => r.Since is not null).WithMessage("since must be yyyy-mm-dd");
        RuleFor(r => r.Until).Matches(@"^\d{4}-\d{2}-\d{2}$").When(r => r.Until is not null).WithMessage("until must be yyyy-mm-dd");
    }
}

public sealed class ConnectorCustodyRequestValidator : AbstractValidator<Connectors.ConnectorCustodyRequest>
{
    public ConnectorCustodyRequestValidator()
    {
        RuleFor(r => r.ConnectionId).NotEmpty().MaximumLength(ConnectionIds.MaxLength).Matches(ConnectionIds.Pattern);
        RuleFor(r => r.Bundle).NotEmpty().MaximumLength(Connectors.ConnectorLoginRequest.BundleMaximumLength);
    }
}

public sealed class ConnectorStoredRequestValidator : AbstractValidator<Connectors.ConnectorStoredRequest>
{
    public ConnectorStoredRequestValidator()
    {
        RuleFor(r => r.Number).GreaterThanOrEqualTo(0);
    }
}

public sealed class ConnectorDisconnectRequestValidator : AbstractValidator<Connectors.ConnectorDisconnectRequest>
{
    public ConnectorDisconnectRequestValidator()
    {
        RuleFor(r => r.Bundle).MaximumLength(Connectors.ConnectorLoginRequest.BundleMaximumLength);
        RuleFor(r => r.ConnectionId).MaximumLength(ConnectionIds.MaxLength).Matches(ConnectionIds.Pattern).When(r => r.ConnectionId is not null);
    }
}

public sealed class ConnectorProviderStatusRequestValidator : AbstractValidator<Connectors.ConnectorProviderStatusRequest>
{
    public ConnectorProviderStatusRequestValidator()
    {
        RuleFor(r => r.State).Must(Connectors.ConnectorLabEndpoints.IsState).WithMessage("state must be healthy, degraded, paused or retired");
        RuleFor(r => r.ReasonKey).MaximumLength(120);
    }
}

public sealed class ConnectorEnrollmentRequestValidator : AbstractValidator<Connectors.ConnectorEnrollmentRequest>
{
    public ConnectorEnrollmentRequestValidator()
    {
        RuleFor(r => r.Name).NotEmpty().MaximumLength(80);
    }
}

public sealed class RegisterDeviceRequestValidator : AbstractValidator<Connectors.RegisterDeviceRequest>
{
    public RegisterDeviceRequestValidator()
    {
        RuleFor(r => r.DeviceId).NotEmpty().MaximumLength(64);
        RuleFor(r => r.PublicJwk).NotEmpty().MaximumLength(2048);
        RuleFor(r => r.Name).NotEmpty().MaximumLength(80);
    }
}

public sealed class WrapRequestValidator : AbstractValidator<Connectors.WrapRequest>
{
    public WrapRequestValidator()
    {
        RuleFor(r => r.WrappedCsk).NotEmpty().MaximumLength(4096);
    }
}

public sealed class ConnectionCipherRequestValidator : AbstractValidator<Connectors.ConnectionCipherRequest>
{
    public ConnectionCipherRequestValidator()
    {
        RuleFor(r => r.Cipher).NotEmpty().MaximumLength(16384);
    }
}

/// invitation-only sign-up: one real address, no display-name form, no whitespace, 254 chars at most (RFC 5321 path limit);
/// the handler trims and lower-cases it, Logto keys the magic link on the exact string
public sealed class InvitationRequestValidator : AbstractValidator<Auth.InvitationRequest>
{
    public InvitationRequestValidator()
    {
        RuleFor(r => r.Token).NotEmpty().MaximumLength(256);
        RuleFor(r => r.Email).NotEmpty().MaximumLength(254)
            .Must(CreateInvitationRequestValidator.BeOneAddress).WithMessage("email must be a single valid address");
    }
}

public sealed class CreateInvitationRequestValidator : AbstractValidator<Admin.CreateInvitationRequest>
{
    public CreateInvitationRequestValidator()
    {
        RuleFor(r => r.Email).NotEmpty().MaximumLength(254)
            .Must(BeOneAddress).WithMessage("email must be a single valid address");
    }

    /// <summary>MailAddress parses display-name forms too ("Ann &lt;ann@x.y&gt;"): the parsed address has to be the whole trimmed input</summary>
    internal static bool BeOneAddress(string? email)
    {
        var address = email?.Trim();
        return address is { Length: > 0 }
               && !address.Any(char.IsWhiteSpace)
               && MailAddress.TryCreate(address, out var parsed)
               && string.Equals(parsed.Address, address, StringComparison.OrdinalIgnoreCase);
    }
}
