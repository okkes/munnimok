using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Auth;
using Munni.Api.Connectors;
using Munni.Api.Push;
using Munni.Api.Social;

namespace Munni.Api.Data;

public class AppDbContext(DbContextOptions<AppDbContext> options) : DbContext(options)
{
    public DbSet<User> Users => Set<User>();
    public DbSet<Social.AccountErasure> AccountErasures => Set<Social.AccountErasure>();
    public DbSet<Space> Spaces => Set<Space>();
    public DbSet<SpaceMember> SpaceMembers => Set<SpaceMember>();
    public DbSet<SyncOpRow> SyncOps => Set<SyncOpRow>();
    public DbSet<EntityRow> EntityRows => Set<EntityRow>();
    public DbSet<ErasedSpace> ErasedSpaces => Set<ErasedSpace>();
    public DbSet<Friendship> Friendships => Set<Friendship>();
    public DbSet<SpaceInvite> SpaceInvites => Set<SpaceInvite>();
    public DbSet<PushSubscriptionRow> PushSubscriptions => Set<PushSubscriptionRow>();
    public DbSet<FeedSpace> FeedSpaces => Set<FeedSpace>();
    public DbSet<FeedOwner> FeedOwners => Set<FeedOwner>();
    public DbSet<AccountSource> AccountSources => Set<AccountSource>();
    public DbSet<SpaceAccountLink> SpaceAccountLinks => Set<SpaceAccountLink>();
    public DbSet<SpaceStoreLink> SpaceStoreLinks => Set<SpaceStoreLink>();
    public DbSet<Events.EventSpace> EventSpaces => Set<Events.EventSpace>();
    public DbSet<Events.SpaceEventLink> SpaceEventLinks => Set<Events.SpaceEventLink>();
    public DbSet<AppSetting> AppSettings => Set<AppSetting>();
    public DbSet<ConnectionSyncDevice> ConnectionSyncDevices => Set<ConnectionSyncDevice>();
    public DbSet<UserDevice> UserDevices => Set<UserDevice>();
    public DbSet<RevokedGrant> RevokedGrants => Set<RevokedGrant>();
    public DbSet<ConnectionCipher> ConnectionCiphers => Set<ConnectionCipher>();
    public DbSet<Split> Splits => Set<Split>();
    public DbSet<SplitMember> SplitMembers => Set<SplitMember>();
    public DbSet<SplitEntry> SplitEntries => Set<SplitEntry>();
    public DbSet<SplitInvite> SplitInvites => Set<SplitInvite>();
    public DbSet<SplitJoinRequest> SplitJoinRequests => Set<SplitJoinRequest>();
    public DbSet<SplitFriendInvite> SplitFriendInvites => Set<SplitFriendInvite>();
    public DbSet<SplitPayment> SplitPayments => Set<SplitPayment>();
    public DbSet<SplitReceipt> SplitReceipts => Set<SplitReceipt>();
    public DbSet<ConnectorSession> ConnectorSessions => Set<ConnectorSession>();
    public DbSet<ConnectorAccountRef> ConnectorAccountRefs => Set<ConnectorAccountRef>();
    public DbSet<ConnectorPendingTx> ConnectorPendingTxs => Set<ConnectorPendingTx>();
    public DbSet<BankFetchDay> BankFetchDays => Set<BankFetchDay>();
    public DbSet<Munni.Api.Lab.LabSession> LabSessions => Set<Munni.Api.Lab.LabSession>();

    public DbSet<Munni.Api.Lab.LabRetentionRun> LabRetentionRuns => Set<Munni.Api.Lab.LabRetentionRun>();
    public DbSet<Shopping.CachedProductCategory> ProductCategoryCache => Set<Shopping.CachedProductCategory>();
    public DbSet<Shopping.ReceiptProvenance> ReceiptProvenances => Set<Shopping.ReceiptProvenance>();
    public DbSet<Shopping.ReceiptReadOutcome> ReceiptReadOutcomes => Set<Shopping.ReceiptReadOutcome>();
    public DbSet<Shopping.PhotoRead> PhotoReads => Set<Shopping.PhotoRead>();
    public DbSet<Rates.ExchangeRate> ExchangeRates => Set<Rates.ExchangeRate>();
    public DbSet<Requests.RequestOutcome> RequestOutcomes => Set<Requests.RequestOutcome>();
    public DbSet<HistoryRunCount> HistoryRunCounts => Set<HistoryRunCount>();
    public DbSet<Owed.OwedStep> OwedSteps => Set<Owed.OwedStep>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.HasDbFunction(typeof(DbText).GetMethod(nameof(DbText.OctetLength), [typeof(string)])!).HasName("octet_length").IsBuiltIn();

        modelBuilder.Entity<ConnectorSession>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.UserId);
            // one row per connection: a re-login replaces the session
            e.HasIndex(x => new { x.UserId, x.Provider, x.ConnectionId }).IsUnique();
        });
        modelBuilder.Entity<ConnectorAccountRef>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.UserId);
        });
        modelBuilder.Entity<Munni.Api.Lab.LabSession>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.UserId);
        });
        modelBuilder.Entity<Munni.Api.Lab.LabRetentionRun>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.UserId);
            e.HasIndex(x => x.AgentId);
        });
        modelBuilder.Entity<ConnectorPendingTx>(e => e.HasKey(x => new { x.AccountRefId, x.EntityId }));
        modelBuilder.Entity<BankFetchDay>(e =>
        {
            e.HasKey(x => new { x.Provider, x.AccountRef, x.Day });
            // the scheduler prunes past days
            e.HasIndex(x => x.Day);
        });
        modelBuilder.Entity<User>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.Sub).IsUnique();
            e.Property(x => x.SuspendedBy).HasMaxLength(AccessSuspensions.MaxBy);
        });
        modelBuilder.Entity<Space>(e => e.HasKey(x => x.Id));
        modelBuilder.Entity<SpaceMember>(e =>
        {
            e.HasKey(x => new { x.SpaceId, x.UserId });
            e.HasIndex(x => x.UserId);
        });
        modelBuilder.Entity<SyncOpRow>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => new { x.SpaceId, x.Seq }).IsUnique();
            e.HasIndex(x => new { x.SpaceId, x.OpId }).IsUnique();
        });
        modelBuilder.Entity<EntityRow>(e => e.HasKey(x => new { x.SpaceId, x.Entity, x.EntityId }));
        modelBuilder.Entity<ErasedSpace>(e => e.HasKey(x => x.SpaceId));
        modelBuilder.Entity<UserDevice>(e =>
        {
            // the same physical device can serve several accounts
            e.HasKey(x => new { x.UserId, x.Id });
            e.Property(x => x.GrantId).HasMaxLength(DeviceGrants.MaxIdLength);
            e.Property(x => x.SessionUid).HasMaxLength(DeviceGrants.MaxIdLength);
        });
        modelBuilder.Entity<RevokedGrant>(e =>
        {
            e.HasKey(x => x.GrantId);
            e.Property(x => x.GrantId).HasMaxLength(DeviceGrants.MaxIdLength);
            e.Property(x => x.SessionUid).HasMaxLength(DeviceGrants.MaxIdLength);
            e.HasIndex(x => x.EndedAt);
        });
        modelBuilder.Entity<Friendship>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => new { x.UserAId, x.UserBId }).IsUnique();
        });
        modelBuilder.Entity<SpaceInvite>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.ToUserId);
        });
        modelBuilder.Entity<PushSubscriptionRow>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.Endpoint).IsUnique();
            e.HasIndex(x => x.UserId);
        });
        modelBuilder.Entity<FeedSpace>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.OwnerUserId);
        });
        modelBuilder.Entity<FeedOwner>(e =>
        {
            e.HasKey(x => new { x.FeedSpaceId, x.UserId });
            e.HasIndex(x => x.UserId);
        });
        modelBuilder.Entity<AccountSource>(e =>
        {
            e.HasKey(x => x.Id);
            // a file source has no connection: two of them for one holder and account are one source
            e.HasIndex(x => new { x.FeedSpaceId, x.AccountEntityId, x.UserId, x.Provider, x.ConnectionId }).IsUnique().AreNullsDistinct(false);
            e.HasIndex(x => x.UserId);
        });
        modelBuilder.Entity<SpaceAccountLink>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => new { x.SpaceId, x.FeedSpaceId, x.AccountId }).IsUnique();
            e.HasIndex(x => x.FeedSpaceId);
        });
        modelBuilder.Entity<SpaceStoreLink>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => new { x.SpaceId, x.FeedSpaceId }).IsUnique();
            e.HasIndex(x => x.FeedSpaceId);
        });
        modelBuilder.Entity<Events.EventSpace>(e =>
        {
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).HasMaxLength(64);
            e.Property(x => x.EventId).HasMaxLength(128);
        });
        modelBuilder.Entity<Events.SpaceEventLink>(e =>
        {
            e.HasKey(x => new { x.SpaceId, x.EventSpaceId });
            e.Property(x => x.SpaceId).HasMaxLength(64);
            e.Property(x => x.EventSpaceId).HasMaxLength(64);
            e.HasIndex(x => x.EventSpaceId);
        });
        modelBuilder.Entity<AppSetting>(e => e.HasKey(x => x.Key));
        modelBuilder.Entity<Rates.ExchangeRate>(e =>
        {
            e.HasKey(x => new { x.Source, x.Day, x.Currency });
            e.Property(x => x.Source).HasMaxLength(8);
            e.Property(x => x.Currency).HasMaxLength(3).IsFixedLength();
            // ten decimals hold every figure the ECB publishes; a double would not keep its digits
            e.Property(x => x.PerEur).HasPrecision(20, 10);
            e.HasIndex(x => new { x.Currency, x.Day }).IsDescending(false, true);
        });
        modelBuilder.Entity<ConnectionSyncDevice>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => new { x.UserId, x.DeviceId }).IsUnique();
        });
        modelBuilder.Entity<ConnectionCipher>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => new { x.UserId, x.ConnectionId }).IsUnique();
        });
        modelBuilder.Entity<Split>(e => e.HasKey(x => x.Id));
        modelBuilder.Entity<SplitMember>(e =>
        {
            e.HasKey(x => new { x.SplitId, x.UserId });
            e.HasIndex(x => x.UserId);
        });
        modelBuilder.Entity<SplitEntry>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.SplitId);
        });
        modelBuilder.Entity<SplitInvite>(e =>
        {
            e.HasKey(x => x.Token);
            e.HasIndex(x => x.SplitId);
        });
        modelBuilder.Entity<SplitJoinRequest>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => new { x.SplitId, x.UserId });
        });
        modelBuilder.Entity<SplitFriendInvite>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.SplitId);
            e.HasIndex(x => x.ToUserId);
        });
        modelBuilder.Entity<SplitPayment>(e =>
        {
            e.HasKey(x => x.Id);
            e.HasIndex(x => x.SplitId);
        });
        modelBuilder.Entity<SplitReceipt>(e =>
        {
            e.HasKey(x => x.EntryId);
            e.HasIndex(x => x.SplitId);
        });
        modelBuilder.Entity<Shopping.CachedProductCategory>(e =>
        {
            e.ToTable("ProductCategoryCache");
            e.HasKey(x => new { x.Provider, x.ProductKey, x.NameMark });
            e.Property(x => x.Provider).HasMaxLength(Shopping.ProductCategoryCache.MaxProvider);
            e.Property(x => x.ProductKey).HasMaxLength(Shopping.ProductCategoryCache.MaxProductKey);
            e.Property(x => x.NameMark).HasMaxLength(Shopping.ProductCategoryCache.MaxNameMark);
            e.Property(x => x.Outcome).HasMaxLength(Shopping.ProductCategoryCache.MaxOutcome);
            e.Property(x => x.CategoryKey).HasMaxLength(Shopping.ProductCategoryCache.MaxCategoryKey);
            e.Property(x => x.CatalogVersion).HasMaxLength(Shopping.ProductCategoryCache.MaxVersion);
            e.Property(x => x.Model).HasMaxLength(Shopping.ProductCategoryCache.MaxModel);
        });
        modelBuilder.Entity<Shopping.ReceiptProvenance>(e =>
        {
            e.ToTable("ReceiptProvenance");
            e.HasKey(x => new { x.SpaceId, x.ReceiptId });
            e.Property(x => x.SpaceId).HasMaxLength(Shopping.ReceiptProvenances.MaxSpaceId);
            e.Property(x => x.ReceiptId).HasMaxLength(Shopping.ReceiptProvenances.MaxReceiptId);
            e.Property(x => x.ItemsStamp).HasMaxLength(Shopping.ReceiptProvenances.MaxStamp);
            e.Property(x => x.RanOn).HasMaxLength(Shopping.ReceiptProvenances.MaxRanOn);
        });
        modelBuilder.Entity<Shopping.ReceiptReadOutcome>(e =>
        {
            e.HasKey(x => new { x.UserId, x.ReadId });
            e.HasIndex(x => x.At);
            e.Property(x => x.ReadId).HasMaxLength(Shopping.ReceiptReadOutcomes.MaxReadId);
            e.Property(x => x.Asked).HasMaxLength(Shopping.ReceiptReadOutcomes.MaxAsked);
        });
        modelBuilder.Entity<Shopping.PhotoRead>(e =>
        {
            e.HasKey(x => x.ReadId);
            e.HasIndex(x => x.UserId);
            e.HasIndex(x => x.At);
            e.Property(x => x.ReadId).HasMaxLength(Shopping.ReceiptReadOutcomes.MaxReadId);
            e.Property(x => x.Pictures).HasMaxLength(Shopping.PhotoReads.MaxMark);
        });
        modelBuilder.Entity<Requests.RequestOutcome>(e =>
        {
            e.HasKey(x => new { x.UserId, x.RequestKey });
            e.HasIndex(x => x.At);
            e.Property(x => x.RequestKey).HasMaxLength(Requests.RequestOutcomes.MaxKey);
            e.Property(x => x.Asked).HasMaxLength(Requests.RequestOutcomes.MaxAsked);
        });
        modelBuilder.Entity<Owed.OwedStep>(e =>
        {
            e.HasKey(x => new { x.Kind, x.Key });
            e.Property(x => x.Kind).HasMaxLength(Owed.OwedStep.MaxKind);
            e.Property(x => x.Key).HasMaxLength(Owed.OwedStep.MaxKey);
        });
        modelBuilder.Entity<HistoryRunCount>(e =>
        {
            e.HasKey(x => new { x.Provider, x.Month, x.Outcome });
            e.Property(x => x.Provider).HasMaxLength(64);
            e.Property(x => x.Month).HasMaxLength(7);
            e.Property(x => x.Outcome).HasMaxLength(24);
        });
    }
}

// Splitwise-style group ledger, membership independent of spaces; server-resident and online-only:
// guests must never touch space scopes
public class Split
{
    public required string Id { get; set; }
    public required string Name { get; set; }
    // fixed at creation
    public required string Currency { get; set; }
    /// <summary>open: running · settled: the plan of payments stands and is being paid · archived: closed for good</summary>
    public string Status { get; set; } = "open";
    public Guid CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    // #538: one of the app's own (a path) or an uploaded one (a downscaled data URL)
    public string? Picture { get; set; }
    /// <summary>yyyy-mm-dd, both optional: an event that has not started is planned, one that ended is over</summary>
    public string? StartDate { get; set; }
    public string? EndDate { get; set; }
    public DateTimeOffset? SettledAt { get; set; }
    public DateTimeOffset? ArchivedAt { get; set; }
    /// <summary>a deletion counting down: the event is gone once this passes, unless an owner stops it</summary>
    public DateTimeOffset? DeleteAt { get; set; }
    public Guid? DeleteBy { get; set; }
}

public class SplitMember
{
    public required string SplitId { get; set; }
    public Guid UserId { get; set; }
    public required string Role { get; set; } // owner | contributor
    // someone who went stays in the arithmetic of what they took part in, and reads nothing of the event any more
    public string State { get; set; } = "active";
    public DateTimeOffset? LeftAt { get; set; }
    // the member's OWN space; personal, only ever shown to them
    public string? AttachedSpaceId { get; set; }
    // the member's OWN event in their attached space; personal, never shown to other members
    public string? AttachedEventId { get; set; }
    public DateTimeOffset JoinedAt { get; set; } = DateTimeOffset.UtcNow;
}

public class SplitEntry
{
    public required string Id { get; set; }
    public required string SplitId { get; set; }
    public string Kind { get; set; } = "expense"; // expense | settlement
    public Guid PaidByUserId { get; set; }
    public required string Description { get; set; }
    /// <summary>positive cents in the split's currency</summary>
    public long AmountCents { get; set; }
    public required string Date { get; set; }
    // JSON [{userId,cents}], always materialized at entry creation so later joins never rewrite history
    public required string SharesJson { get; set; }
    // backlink to the adder's space transaction; only ever shown to the adder
    public string? SourceTxId { get; set; }
    // #538: the space that transaction lives in; shown to nobody else
    public string? SourceSpaceId { get; set; }
    /// <summary>how the shares were given: equal | exact | percent — the cents are stored either way</summary>
    public string ShareMode { get; set; } = "equal";
    /// <summary>what was paid in another currency than the event's; AmountCents is what it came to in the event's</summary>
    public string? OriginalCurrency { get; set; }
    public long? OriginalCents { get; set; }
    /// <summary>a photo of the receipt exists — it lives in its own table, so reading entries never drags pictures along</summary>
    public bool HasReceipt { get; set; }
    public Guid CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}

// any member can mint one; the link joins anyone, no friendship or space access needed; a new link retires the previous one
public class SplitInvite
{
    public required string Token { get; set; }
    public required string SplitId { get; set; }
    public Guid CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    /// <summary>Null: the link does not run out (links from before 5.21 keep their seven days).</summary>
    public DateTimeOffset? ExpiresAt { get; set; }
    /// <summary>#538: how many people the link lets in — 0 = any number; used up, it is as good as gone</summary>
    public int MaxUses { get; set; }
    public int Uses { get; set; }
    public bool NeedsApproval { get; set; }
}

// #538: kept apart from the entry
public class SplitReceipt
{
    public required string EntryId { get; set; }
    public required string SplitId { get; set; }
    public required string Image { get; set; }
}

public class SplitJoinRequest
{
    public Guid Id { get; set; }
    public required string SplitId { get; set; }
    public Guid UserId { get; set; }
    public string Status { get; set; } = "pending"; // pending | approved | refused
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? AnsweredAt { get; set; }
}

public class SplitFriendInvite
{
    public Guid Id { get; set; }
    public required string SplitId { get; set; }
    public Guid FromUserId { get; set; }
    public Guid ToUserId { get; set; }
    public string Status { get; set; } = "pending"; // pending | accepted | declined | cancelled
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? AnsweredAt { get; set; }
}

public class SplitPayment
{
    public Guid Id { get; set; }
    public required string SplitId { get; set; }
    public Guid FromUserId { get; set; }
    public Guid ToUserId { get; set; }
    public long AmountCents { get; set; }
    public DateTimeOffset? PaidAt { get; set; }
}

public class AppSetting
{
    public required string Key { get; set; }
    public required string Value { get; set; }
}

// a revoked device's next request answers 410 and the client wipes itself
public class UserDevice
{
    /// <summary>the client's stable device id (the HLC node id)</summary>
    public required string Id { get; set; }
    public Guid UserId { get; set; }
    /// <summary>web | android | ios (client-declared)</summary>
    public string? Platform { get; set; }
    /// <summary>auto-derived, user-editable (user ruling)</summary>
    public string? Name { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset LastSeenAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    /// <summary>the sign-in service's grant the device last called with (the token's munni_grant claim)</summary>
    public string? GrantId { get; set; }
    /// <summary>the sign-in service's session that authorised that grant (the token's munni_session claim)</summary>
    public string? SessionUid { get; set; }
}

// a disconnected device's grant: refused at the api at once, ended at the sign-in service when it answers
public class RevokedGrant
{
    public required string GrantId { get; set; }
    public Guid UserId { get; set; }
    public string? SessionUid { get; set; }
    public DateTimeOffset RevokedAt { get; set; }
    /// <summary>when the sign-in service confirmed the grant and its session are gone; null = still to be retried</summary>
    public DateTimeOffset? EndedAt { get; set; }
    public int Attempts { get; set; }
    public DateTimeOffset? RetryAt { get; set; }
}

// public key plus the Connection Sync Key wrapped to it (null until another device approves)
public class ConnectionSyncDevice
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public required string DeviceId { get; set; }
    public required string PublicJwk { get; set; }
    public required string Name { get; set; }
    public string? WrappedCsk { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

// AES-GCM ciphertext, opaque to the server by design
public class ConnectionCipher
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    /// <summary>the relay's stable connection id</summary>
    public required string ConnectionId { get; set; }
    public required string Cipher { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

public class User
{
    public Guid Id { get; set; }
    /// <summary>OIDC subject (Logto) or test-mode identifier.</summary>
    public required string Sub { get; set; }
    public string? Email { get; set; }
    public string? DisplayName { get; set; }
    /// <summary>avatar preset id ("icon|color"), chosen on the profile screen</summary>
    public string? Picture { get; set; }
    /// <summary>ISO 3166-1 alpha-2 country of use — feeds category prediction</summary>
    public string? Country { get; set; }
    /// <summary>ISO 4217 display currency (currency plan CD3) — null = "as recorded", no conversion</summary>
    public string? DisplayCurrency { get; set; }
    /// <summary>#580: the in-app notifications up to this moment were cleared on one of the person's devices — the others follow</summary>
    public DateTimeOffset? NotificationsClearedAt { get; set; }
    /// <summary>#614: the same per part of the list the bell shows — a JSON map from "general" or a space id to its moment</summary>
    public string? NotificationsClearedScopes { get; set; }
    /// <summary>#700: the settings the person carries from device to device — a JSON map from a setting's name to its value and the moment it was chosen</summary>
    public string? Settings { get; set; }
    /// <summary>#878: since when this person's remote access is suspended; null: it is not. Every request reads it here</summary>
    public DateTimeOffset? SuspendedAt { get; set; }
    /// <summary>where it was put on: <see cref="AccessSuspensions.ByMunni"/> or <see cref="AccessSuspensions.BySignIn"/></summary>
    public string? SuspendedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}

public class Space
{
    public required string Id { get; set; }
    /// <summary>Monotonic per-space sequence used purely as a pull cursor.</summary>
    public long LastSeq { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}

public class SpaceMember
{
    public required string SpaceId { get; set; }
    public Guid UserId { get; set; }
    public required string Role { get; set; } // owner | contributor | reader (SpaceRoles)
    public DateTimeOffset JoinedAt { get; set; } = DateTimeOffset.UtcNow;
    /// <summary>#549: whether this member gets the space's notifications — personal, never shown to the others</summary>
    public bool Notify { get; set; } = true;
}

public class SyncOpRow
{
    public long Id { get; set; }
    public required string SpaceId { get; set; }
    public long Seq { get; set; }
    public required string OpId { get; set; }
    public Guid? UserId { get; set; }
    public required string Entity { get; set; }
    public required string EntityId { get; set; }
    public required string Hlc { get; set; }
    public required string PayloadJson { get; set; }
    public bool Deleted { get; set; }
    public DateTimeOffset ReceivedAt { get; set; } = DateTimeOffset.UtcNow;
}

// #615: keeps a device that still holds the deleted space from giving birth to an empty one of the same id on its next push
public class ErasedSpace
{
    public required string SpaceId { get; set; }
    public DateTimeOffset ErasedAt { get; set; } = DateTimeOffset.UtcNow;
}

// the server never interprets the app's entities, it only merges and relays them
public class EntityRow
{
    public required string SpaceId { get; set; }
    public required string Entity { get; set; }
    public required string EntityId { get; set; }
    public bool Deleted { get; set; }
    public required string DataJson { get; set; }
    public required string FieldVersionsJson { get; set; }
}
