using System.Net.Http;
using System.Text.Json.Nodes;

namespace Munni.Api.Connectors;

/// what munni itself could not do, told apart from what a bank or shop refused or did not answer: a person is never sent
/// back to their bank for it, and a scheduled fetch it broke off is tried again
internal static class MunniSide
{
    public const string Code = "munni_unavailable";

    private const string AgentUnavailable = "agent_unavailable";

    // the control plane keeps the work of a connection back until this side has said that it stands
    private const string WorkHeld = "work_held";

    public static ConnectorError Error { get; } = new(Code, true, "wait", $"connect.error.{Code}", null, null);

    /// <summary>A pooled party's missing browser is munni's fleet; only a party that needs the person's own machine keeps
    /// the word that they should start it.</summary>
    public static ConnectorError ForParty(ConnectorError error, JsonObject? manifest) =>
        OurAgent(error.Code, manifest) ? Error with { DetailId = error.DetailId, RetryAfterSeconds = error.RetryAfterSeconds } : error;

    public static string? ForParty(string? code, JsonObject? manifest) => OurAgent(code, manifest) ? Code : code;

    /// <summary>The same in a view the app reads, a job's or a sign-in's.</summary>
    public static T InView<T>(T view, JsonObject? manifest) where T : JsonNode?
    {
        if (view is JsonObject seen && seen["error"] is JsonObject error && OurAgent(error.Text("code"), manifest))
        {
            error["code"] = Error.Code;
            error["userAction"] = Error.UserAction;
            error["messageKey"] = Error.MessageKey;
        }
        return view;
    }

    /// <summary>Whether a failure is munni's own. No code at all is a run the control plane no longer knows.</summary>
    public static bool IsOurs(string? code) => code is null or Code or WorkHeld or "internal";

    private static bool OurAgent(string? code, JsonObject? manifest) =>
        code == WorkHeld || (code == AgentUnavailable && manifest?["agent"]?["class"]?.GetValue<string>() != "byo");

    /// <summary>A request that found nobody at the other end: whatever it asked was not begun.</summary>
    public static bool NeverArrived(Exception ex) =>
        ex is HttpRequestException { HttpRequestError: HttpRequestError.ConnectionError or HttpRequestError.NameResolutionError };
}
