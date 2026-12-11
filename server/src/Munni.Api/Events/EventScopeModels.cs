namespace Munni.Api.Events;

/// an event's own sync space: its Spaces row holds the log, this row says it is an event's and whose. It never has a
/// SpaceMembers row: who reads and writes it follows from the spaces that link it (EventScopes.RoleAsync)
public class EventSpace
{
    public required string Id { get; set; }

    public required string EventId { get; set; }

    /// <summary>Whoever pushed it first: reads and writes it until a space links it; null once that person is gone.</summary>
    public Guid? CreatedBy { get; set; }

    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}

/// "the event is in this space": the registry the server keeps of the live eventSpace rows of a scope
public class SpaceEventLink
{
    public required string SpaceId { get; set; }

    public required string EventSpaceId { get; set; }

    public Guid? AttachedBy { get; set; }

    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}
