using System.Data.Common;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Auth;
using Munni.Api.Data;
using Npgsql;

namespace Munni.Api.Sync;

/// <summary>The database a restore set aside, asked for what it said about access. It is only ever read.</summary>
public interface IAccessBefore
{
    /// <summary>Throws when the database cannot be opened, or when the name is not one a restore gives.</summary>
    Task<AccessState> ReadAsync(string database, CancellationToken ct);
}

public static class LiveAccess
{
    /// <summary>What the database the app runs on says about access.</summary>
    public static async Task<AccessState> ReadAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        return new AccessState
        {
            People = await db.Users.AsNoTracking().Select(u => new { u.Id, u.Sub }).ToDictionaryAsync(u => u.Id, u => u.Sub, ct),
            Suspended = await db.Users.AsNoTracking().Where(u => u.SuspendedAt != null).Select(u => new { u.Sub, u.SuspendedBy })
                .ToDictionaryAsync(u => u.Sub, u => u.SuspendedBy ?? AccessSuspensions.BySignIn, StringComparer.Ordinal, ct),
            Spaces = (await db.Spaces.AsNoTracking().Select(s => s.Id).ToListAsync(ct)).ToHashSet(StringComparer.Ordinal),
            ErasedSpaces = (await db.ErasedSpaces.AsNoTracking().Select(s => s.SpaceId).ToListAsync(ct)).ToHashSet(StringComparer.Ordinal),
            EventScopes = (await db.EventSpaces.AsNoTracking().Select(s => s.Id).ToListAsync(ct)).ToHashSet(StringComparer.Ordinal),
            Erasures = await db.AccountErasures.AsNoTracking()
                .Select(e => new ErasureFact(e.Id, e.UserId, e.Sub, e.DeleteIdentity, e.ControlPlaneDone, e.IdentityDone, e.CreatedAt, e.FinishedAt != null)).ToListAsync(ct),
            Members = await db.SpaceMembers.AsNoTracking().Select(m => new MemberFact(m.SpaceId, m.UserId, m.Role, m.JoinedAt)).ToListAsync(ct),
            Devices = await db.UserDevices.AsNoTracking().Select(d => new DeviceFact(d.Id, d.UserId, d.RevokedAt, d.GrantId, d.SessionUid)).ToListAsync(ct),
            Grants = await db.RevokedGrants.AsNoTracking().Select(g => new GrantFact(g.GrantId, g.UserId, g.SessionUid)).ToListAsync(ct),
            Invites = await db.SpaceInvites.AsNoTracking().Select(i => new InviteFact(i.Id, i.Status, i.CreatedAt)).ToListAsync(ct),
            Friends = await db.Friendships.AsNoTracking()
                .Select(f => new FriendFact(f.Id, f.UserAId, f.UserBId, f.Status, f.SpaceId, f.CreatedAt)).ToListAsync(ct),
            Pushes = await db.PushSubscriptions.AsNoTracking().Select(p => new PushFact(p.Id, p.UserId, p.Endpoint, p.CreatedAt)).ToListAsync(ct),
            SyncDevices = await db.ConnectionSyncDevices.AsNoTracking()
                .Select(d => new SyncDeviceFact(d.Id, d.UserId, d.DeviceId, d.PublicJwk, d.CreatedAt)).ToListAsync(ct),
            Ciphers = await db.ConnectionCiphers.AsNoTracking().Select(c => new CipherFact(c.Id, c.UserId, c.ConnectionId, c.UpdatedAt)).ToListAsync(ct),
            Connections = await db.ConnectorSessions.AsNoTracking().Select(s => new ConnectionFact(s.Id, s.UserId, s.ConnectionId, s.CreatedAt)).ToListAsync(ct),
            HeldSessions = (await db.ConnectorSessions.AsNoTracking().Where(s => s.HeldAt != null).Select(s => s.Id).ToListAsync(ct)).ToHashSet(StringComparer.Ordinal),
            AccountRefs = await db.ConnectorAccountRefs.AsNoTracking().Select(r => new AccountRefFact(r.Id, r.UserId, r.ConnectionId, r.Excluded)).ToListAsync(ct),
            Feeds = await db.FeedSpaces.AsNoTracking().Select(f => new { f.Id, f.OwnerUserId }).ToDictionaryAsync(f => f.Id, f => f.OwnerUserId, StringComparer.Ordinal, ct),
            Holders = await db.FeedOwners.AsNoTracking().Select(o => new HolderFact(o.FeedSpaceId, o.UserId, o.ReadCapSeq, o.CreatedAt)).ToListAsync(ct),
            AccountLinks = await db.SpaceAccountLinks.AsNoTracking()
                .Select(l => new AccountLinkFact(l.Id, l.SpaceId, l.FeedSpaceId, l.AccountId, l.HistoryFrom, l.Archived, l.CreatedAt)).ToListAsync(ct),
            StoreLinks = await db.SpaceStoreLinks.AsNoTracking().Select(l => new StoreLinkFact(l.Id, l.SpaceId, l.FeedSpaceId, l.CreatedAt)).ToListAsync(ct),
            EventLinks = await db.SpaceEventLinks.AsNoTracking().Select(l => new EventLinkFact(l.SpaceId, l.EventSpaceId, l.CreatedAt)).ToListAsync(ct),
            SplitMembers = await db.SplitMembers.AsNoTracking().Select(m => new SplitMemberFact(m.SplitId, m.UserId, m.Role, m.State, m.JoinedAt)).ToListAsync(ct),
            SplitLinks = await db.SplitInvites.AsNoTracking().Select(i => new SplitLinkFact(i.Token, i.Uses, i.CreatedAt)).ToListAsync(ct),
            SplitRequests = await db.SplitJoinRequests.AsNoTracking().Select(r => new SplitAskFact(r.Id, r.Status, r.CreatedAt)).ToListAsync(ct),
            SplitFriendInvites = await db.SplitFriendInvites.AsNoTracking().Select(i => new SplitAskFact(i.Id, i.Status, i.CreatedAt)).ToListAsync(ct),
        };
    }
}

// the database from before stands on the app's own server under the name the restore gave it, and may be at another
// migration than this code: each kind is asked for by itself in plain SQL, and one whose table or column is not there is
// a kind that could not be read
public sealed partial class PostgresAccessBefore(string connectionString) : IAccessBefore
{
    public async Task<AccessState> ReadAsync(string database, CancellationToken ct)
    {
        if (!IsBeforeOf(new NpgsqlConnectionStringBuilder(connectionString).Database, database)) throw new InvalidOperationException("the name of the database from before is not one a restore gives");
        await using var connection = await OpenAsync(connectionString, database, ct);
        return await new Rows(connection, ct).StateAsync();
    }

    /// <summary>Opens another database of the same server, for reading alone.</summary>
    internal static async Task<NpgsqlConnection> OpenAsync(string connectionString, string database, CancellationToken ct)
    {
        var target = new NpgsqlConnectionStringBuilder(connectionString)
        {
            Database = database,
            // a pooled connection would stay behind and hold up whoever removes that database later
            Pooling = false,
            Timeout = 15,
            CommandTimeout = 60,
            Options = "-c default_transaction_read_only=on",
        };
        var connection = new NpgsqlConnection(target.ConnectionString);
        try
        {
            await connection.OpenAsync(ct);
            return connection;
        }
        catch
        {
            await connection.DisposeAsync();
            throw;
        }
    }

    /// <summary>Null for a table or column of another migration, or one that holds something else by now.</summary>
    internal static async Task<List<T>?> RowsAsync<T>(NpgsqlConnection connection, string sql, Func<DbDataReader, T> row, CancellationToken ct)
    {
        try
        {
            await using var command = new NpgsqlCommand(sql, connection);
            await using var reader = await command.ExecuteReaderAsync(ct);
            var rows = new List<T>();
            while (await reader.ReadAsync(ct)) rows.Add(row(reader));
            return rows;
        }
        catch (Exception ex) when (ex is PostgresException { SqlState: PostgresErrorCodes.UndefinedTable or PostgresErrorCodes.UndefinedColumn } or InvalidCastException)
        {
            return null;
        }
    }

    /// <summary>The name comes from a row: only this very database's own, with what a restore puts behind it, is opened.</summary>
    public static bool IsBeforeOf(string? live, string? name)
    {
        const string Mark = "__before_";
        return !string.IsNullOrEmpty(live) && name is not null
            && name.StartsWith(live + Mark, StringComparison.Ordinal)
            && RestoreId().IsMatch(name[(live.Length + Mark.Length)..]);
    }

    [GeneratedRegex(@"\A[A-Za-z0-9._-]{1,63}\z")]
    private static partial Regex RestoreId();

    private sealed class Rows(NpgsqlConnection connection, CancellationToken ct)
    {
        private readonly List<string> _unread = [];

        public async Task<AccessState> StateAsync()
        {
            var people = await ReadAsync(AccessKinds.Accounts, """select "Id", "Sub" from "Users" """, r => (Id: r.GetGuid(0), Sub: r.GetString(1)));
            var erasures = await ReadAsync(
                AccessKinds.Accounts,
                """select "Id", "UserId", "Sub", "DeleteIdentity", "ControlPlaneDone", "IdentityDone", "CreatedAt", "FinishedAt" is not null from "AccountErasures" """,
                r => new ErasureFact(r.GetGuid(0), r.GetGuid(1), r.GetString(2), r.GetBoolean(3), r.GetBoolean(4), r.GetBoolean(5), At(r, 6), r.GetBoolean(7)));
            var feeds = await ReadAsync(AccessKinds.Holders, """select "Id", "OwnerUserId" from "FeedSpaces" """, r => (Id: r.GetString(0), Owner: r.GetGuid(1)));
            return new AccessState
            {
                People = people?.ToDictionary(p => p.Id, p => p.Sub),
                // a database from before there were suspensions had none: a missing column is an answer here
                Suspended = (await ReadAsync(
                    null, """select "Sub", "SuspendedBy" from "Users" where "SuspendedAt" is not null""",
                    r => (Sub: r.GetString(0), By: Text(r, 1))))?.ToDictionary(p => p.Sub, p => p.By ?? AccessSuspensions.BySignIn, StringComparer.Ordinal),
                Erasures = erasures,
                Feeds = feeds?.ToDictionary(f => f.Id, f => f.Owner, StringComparer.Ordinal),
                Spaces = await IdsAsync(AccessKinds.Spaces, """select "Id" from "Spaces" """),
                ErasedSpaces = await IdsAsync(AccessKinds.Spaces, """select "SpaceId" from "ErasedSpaces" """),
                EventScopes = await IdsAsync(AccessKinds.EventSharing, """select "Id" from "EventSpaces" """),
                Members = await ReadAsync(
                    AccessKinds.Memberships, """select "SpaceId", "UserId", "Role", "JoinedAt" from "SpaceMembers" """,
                    r => new MemberFact(r.GetString(0), r.GetGuid(1), r.GetString(2), At(r, 3))),
                Devices = await ReadAsync(
                    AccessKinds.Devices, """select "Id", "UserId", "RevokedAt", "GrantId", "SessionUid" from "UserDevices" """,
                    r => new DeviceFact(r.GetString(0), r.GetGuid(1), r.IsDBNull(2) ? null : At(r, 2), Text(r, 3), Text(r, 4))),
                Grants = await ReadAsync(
                    AccessKinds.SignIns, """select "GrantId", "UserId", "SessionUid" from "RevokedGrants" """,
                    r => new GrantFact(r.GetString(0), r.GetGuid(1), Text(r, 2))),
                Invites = await ReadAsync(
                    AccessKinds.Invitations, """select "Id", "Status", "CreatedAt" from "SpaceInvites" """,
                    r => new InviteFact(r.GetGuid(0), r.GetString(1), At(r, 2))),
                Friends = await ReadAsync(
                    AccessKinds.Friendships, """select "Id", "UserAId", "UserBId", "Status", "SpaceId", "CreatedAt" from "Friendships" """,
                    r => new FriendFact(r.GetGuid(0), r.GetGuid(1), r.GetGuid(2), r.GetString(3), Text(r, 4), At(r, 5))),
                Pushes = await ReadAsync(
                    AccessKinds.Notifications, """select "Id", "UserId", "Endpoint", "CreatedAt" from "PushSubscriptions" """,
                    r => new PushFact(r.GetGuid(0), r.GetGuid(1), r.GetString(2), At(r, 3))),
                SyncDevices = await ReadAsync(
                    AccessKinds.SyncedSignIns, """select "Id", "UserId", "DeviceId", "PublicJwk", "CreatedAt" from "ConnectionSyncDevices" """,
                    r => new SyncDeviceFact(r.GetGuid(0), r.GetGuid(1), r.GetString(2), r.GetString(3), At(r, 4))),
                Ciphers = await ReadAsync(
                    AccessKinds.SyncedSignIns, """select "Id", "UserId", "ConnectionId", "UpdatedAt" from "ConnectionCiphers" """,
                    r => new CipherFact(r.GetGuid(0), r.GetGuid(1), r.GetString(2), At(r, 3))),
                Connections = await ReadAsync(
                    AccessKinds.Connections, """select "Id", "UserId", "ConnectionId", "CreatedAt" from "ConnectorSessions" """,
                    r => new ConnectionFact(r.GetString(0), r.GetGuid(1), r.GetString(2), At(r, 3))),
                // a database from before there were holds had none: a missing column is an answer here
                HeldSessions = await IdsAsync(null, """select "Id" from "ConnectorSessions" where "HeldAt" is not null"""),
                AccountRefs = await ReadAsync(
                    AccessKinds.Connections, """select "Id", "UserId", "ConnectionId", "Excluded" from "ConnectorAccountRefs" """,
                    r => new AccountRefFact(r.GetString(0), r.GetGuid(1), Text(r, 2), r.GetBoolean(3))),
                Holders = await ReadAsync(
                    AccessKinds.Holders, """select "FeedSpaceId", "UserId", "ReadCapSeq", "CreatedAt" from "FeedOwners" """,
                    r => new HolderFact(r.GetString(0), r.GetGuid(1), r.IsDBNull(2) ? null : r.GetInt64(2), At(r, 3))),
                AccountLinks = await ReadAsync(
                    AccessKinds.AccountSharing,
                    """select "Id", "SpaceId", "FeedSpaceId", "AccountId", "HistoryFrom", "Archived", "CreatedAt" from "SpaceAccountLinks" """,
                    r => new AccountLinkFact(r.GetGuid(0), r.GetString(1), r.GetString(2), r.GetString(3), r.GetString(4), r.GetBoolean(5), At(r, 6))),
                StoreLinks = await ReadAsync(
                    AccessKinds.ShopSharing, """select "Id", "SpaceId", "FeedSpaceId", "CreatedAt" from "SpaceStoreLinks" """,
                    r => new StoreLinkFact(r.GetGuid(0), r.GetString(1), r.GetString(2), At(r, 3))),
                EventLinks = await ReadAsync(
                    AccessKinds.EventSharing, """select "SpaceId", "EventSpaceId", "CreatedAt" from "SpaceEventLinks" """,
                    r => new EventLinkFact(r.GetString(0), r.GetString(1), At(r, 2))),
                SplitMembers = await ReadAsync(
                    AccessKinds.Splits, """select "SplitId", "UserId", "Role", "State", "JoinedAt" from "SplitMembers" """,
                    r => new SplitMemberFact(r.GetString(0), r.GetGuid(1), r.GetString(2), r.GetString(3), At(r, 4))),
                SplitLinks = await ReadAsync(
                    AccessKinds.SplitInvitations, """select "Token", "Uses", "CreatedAt" from "SplitInvites" """,
                    r => new SplitLinkFact(r.GetString(0), r.GetInt32(1), At(r, 2))),
                SplitRequests = await ReadAsync(
                    AccessKinds.SplitInvitations, """select "Id", "Status", "CreatedAt" from "SplitJoinRequests" """, Ask),
                SplitFriendInvites = await ReadAsync(
                    AccessKinds.SplitInvitations, """select "Id", "Status", "CreatedAt" from "SplitFriendInvites" """, Ask),
                Unread = [.. _unread.Distinct(StringComparer.Ordinal)],
            };
        }

        private static SplitAskFact Ask(DbDataReader row) => new(row.GetGuid(0), row.GetString(1), At(row, 2));

        private static DateTimeOffset At(DbDataReader row, int column) => row.GetFieldValue<DateTimeOffset>(column);

        private static string? Text(DbDataReader row, int column) => row.IsDBNull(column) ? null : row.GetString(column);

        private async Task<HashSet<string>?> IdsAsync(string? kind, string sql) =>
            (await ReadAsync(kind, sql, r => r.GetString(0)))?.ToHashSet(StringComparer.Ordinal);

        private async Task<List<T>?> ReadAsync<T>(string? kind, string sql, Func<DbDataReader, T> row)
        {
            var rows = await RowsAsync(connection, sql, row, ct);
            if (rows is null && kind is not null) _unread.Add(kind);
            return rows;
        }
    }
}
