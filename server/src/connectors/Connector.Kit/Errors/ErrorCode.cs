using System.Text.Json.Serialization;

namespace Connector.Kit.Errors;

[JsonConverter(typeof(JsonStringEnumConverter<ErrorCode>))]
public enum ErrorCode
{
    /// <summary>The provider rejected the credentials. NEVER retried. See <see cref="ErrorCatalog"/>.</summary>
    InvalidCredentials,

    SessionExpired,

    MfaFailed,

    MfaTimeout,

    ChallengeExpired,

    /// <summary>The provider is deliberately refusing us. We stop; we do not escalate.</summary>
    BlockedByProvider,

    /// <summary>The provider's shape moved. Pages an operator and degrades the provider.</summary>
    ProviderChanged,

    ProviderUnavailable,

    RateLimited,

    AgentUnavailable,

    // not AgentUnavailable: revocation replaces the token hash, so a started agent is answered 401, stops and wipes its
    // profiles; "start your agent" would loop with no exit, hence UserAction.Reconnect
    AgentRevoked,

    UnsupportedResource,

    InvalidRequest,

    ConsentExpired,

    ReconciliationFailed,

    // munni's own server keeps the connection's work back: it is on hold there, or this database was put back and which
    // connections stand is not settled yet. Neither the provider nor the person did anything
    WorkHeld,

    Internal,
}

[JsonConverter(typeof(JsonStringEnumConverter<UserAction>))]
public enum UserAction
{
    None,

    Retry,

    Reauth,

    Reconnect,

    Wait,

    StartYourAgent,
}
