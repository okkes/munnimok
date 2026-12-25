using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Options;

namespace Munni.Api.Auth;

/// header identities are for a stack that holds nobody's data. Every hosted api is given a sign-in audience, so the two
/// together mean a test setting reached a real environment: the api then does not start
public static class TestAuthMode
{
    public static bool Enabled(IConfiguration config)
    {
        ArgumentNullException.ThrowIfNull(config);
        if (!config.GetValue<bool>("Auth:TestMode")) return false;
        if (!string.IsNullOrWhiteSpace(config["Auth:Audience"]))
        {
            throw new InvalidOperationException(
                "Auth:TestMode takes every identity from request headers and cannot run beside Auth:Audience: remove one of the two");
        }

        return true;
    }
}

// CI/e2e only (Auth:TestMode): X-User-Sub is the subject, X-User-Scope the `scope` claim ("admin" for operator routes),
// X-User-Client the `client_id` claim (equal to the subject for a machine), X-User-Grant / X-User-Session / X-User-Issued
// the sign-in grant, its session and `iat`. never enabled in production
public sealed class TestAuthHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string SchemeName = "TestAuth";

    private static readonly (string Header, string Claim)[] HeaderClaims =
    [
        ("X-User-Scope", "scope"),
        ("X-User-Client", "client_id"),
        ("X-User-Grant", DeviceGrants.GrantClaim),
        ("X-User-Session", DeviceGrants.SessionClaim),
        ("X-User-Issued", "iat"),
    ];

    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var sub = Request.Headers["X-User-Sub"].FirstOrDefault();
        if (string.IsNullOrWhiteSpace(sub))
            return Task.FromResult(AuthenticateResult.Fail("missing X-User-Sub"));

        var claims = new List<Claim> { new("sub", sub) };
        foreach (var (header, claim) in HeaderClaims)
        {
            var value = Request.Headers[header].FirstOrDefault();
            if (!string.IsNullOrWhiteSpace(value)) claims.Add(new Claim(claim, value));
        }

        var identity = new ClaimsIdentity(claims, SchemeName);
        var ticket = new AuthenticationTicket(new ClaimsPrincipal(identity), SchemeName);
        return Task.FromResult(AuthenticateResult.Success(ticket));
    }
}
