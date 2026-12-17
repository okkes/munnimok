using System.Diagnostics;
using System.Text.Json;

namespace Munni.Api.Admin;

/// <summary>one service the cockpit watches: the address a person opens and the one asked; no Check = it cannot be asked from here.
/// Agents = how many browser agents of its own the deployment runs beside it</summary>
public sealed record WatchedService(string Key, string Name, string Url, string? Check, int Agents = 0);

/// <summary>Env null = what every environment of the platform shares; Home = the environment this API belongs to</summary>
public sealed record WatchedEnvironment(string? Env, string Label, bool Home, IReadOnlyList<WatchedService> Services);

/// <summary>State: up | degraded | down | unchecked. Reason says why it is not "up", in one word the cockpit words itself</summary>
public sealed record ServiceHealth(string Key, string Name, string Url, string State, string? Reason, int? Status, long? Ms, string? Version);

public sealed record EnvironmentHealth(string? Env, string Label, bool Home, IReadOnlyList<ServiceHealth> Services);

public sealed record PlatformHealthReport(DateTimeOffset CheckedAt, IReadOnlyList<EnvironmentHealth> Environments);

// asked by the server: a browser may not read another origin's answer, so a 502 of the proxy would look like a service that runs.
// The list comes from the deployment alone, never from the caller
public sealed class PlatformHealth(IHttpClientFactory clients, IConfiguration configuration, TimeProvider time)
{
    public const string ClientName = "platform-health";
    public const string ConfigKey = "Control:Watch";
    public const int MaxAnswerBytes = 1024 * 1024;

    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web);

    public async Task<PlatformHealthReport> AskAsync(CancellationToken ct)
    {
        var environments = await Task.WhenAll(Watched().Select(async e =>
            new EnvironmentHealth(e.Env, e.Label, e.Home, await Task.WhenAll(e.Services.Select(s => AskAsync(s, ct))))));
        return new PlatformHealthReport(time.GetUtcNow(), environments);
    }

    private IReadOnlyList<WatchedEnvironment> Watched() =>
        configuration[ConfigKey] is { Length: > 0 } json ? JsonSerializer.Deserialize<List<WatchedEnvironment>>(json, Wire) ?? [] : [];

    private async Task<ServiceHealth> AskAsync(WatchedService service, CancellationToken ct)
    {
        if (service.Check is not { Length: > 0 } check) return Of(service, "unchecked", null);

        var clock = Stopwatch.StartNew();
        try
        {
            using var answer = await clients.CreateClient(ClientName).GetAsync(new Uri(check), ct);
            var body = await answer.Content.ReadAsStringAsync(ct);
            return Read(service, (int)answer.StatusCode, body) with { Ms = clock.ElapsedMilliseconds };
        }
        catch (HttpRequestException ex)
        {
            return Of(service, "down", ex.HttpRequestError switch
            {
                HttpRequestError.SecureConnectionError => "certificate",
                HttpRequestError.NameResolutionError => "address",
                _ => "no-answer",
            });
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return Of(service, "down", "timeout");
        }
    }

    private static ServiceHealth Of(WatchedService service, string state, string? reason) =>
        new(service.Key, service.Name, service.Url, state, reason, null, null, null);

    // a redirect is an answer: a console that sends you to its sign-in runs
    private static ServiceHealth Read(WatchedService service, int status, string body)
    {
        var said = Said.From(body);
        var (state, reason) = status switch
        {
            _ when said.Database is false => ("down", "database"),
            < 200 or >= 400 => ("down", "status"),
            _ when service.Agents > 0 && said.Fleet is false => ("degraded", "agents-offline"),
            _ => ("up", (string?)null),
        };
        return Of(service, state, reason) with { Status = status, Version = said.Version };
    }

    /// <summary>what munni's own services say of themselves (/health/ready, /v1/health/ready, /version.json); any other page says none of it</summary>
    private sealed record Said(string? Version, bool? Database, bool? Fleet)
    {
        private static readonly Said Nothing = new(null, null, null);

        public static Said From(string body)
        {
            try
            {
                using var document = JsonDocument.Parse(body);
                var root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Object) return Nothing;
                return new Said(Numbered(Text(root, "version")) ?? Numbered(Text(root, "build")), Flag(root, "database"), Flag(root, "fleet"));
            }
            catch (JsonException)
            {
                return Nothing;
            }
        }

        /// <summary>a service that only knows its channel ("dev", "latest") names no version</summary>
        private static string? Numbered(string? version) => version?.Any(char.IsAsciiDigit) is true ? version : null;

        private static string? Text(JsonElement root, string name) =>
            root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

        private static bool? Flag(JsonElement root, string name) =>
            root.TryGetProperty(name, out var value) && value.ValueKind is JsonValueKind.True or JsonValueKind.False ? value.GetBoolean() : null;
    }
}
