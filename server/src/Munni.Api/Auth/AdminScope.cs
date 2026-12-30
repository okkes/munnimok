using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Munni.Api.Data;

namespace Munni.Api.Auth;

// admin iff the token's space-separated `scope` claim carries `admin`.
// the identity provider is the single source of truth (no config list, no database grants)
public static class AdminScope
{
    public const string Scope = "admin";

    public const string Policy = "admin-scope";

    /// <summary>The scope, unless a restore gave it back to somebody who had lost it (<see cref="OperatorEnds"/>).</summary>
    public static async Task<bool> MayOperateAsync(AuthorizationHandlerContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (!HasAdminScope(context.User)) return false;
        return context.Resource is HttpContext http
            && await OperatorEnds.StandsAsync(context.User, http.RequestServices.GetRequiredService<AppDbContext>(), http.RequestAborted);
    }

    public static bool HasAdminScope(HttpContext http) => HasAdminScope(http.User);

    public static bool HasAdminScope(ClaimsPrincipal user) => HasScope(user, Scope);

    /// <summary>a JSON-array `scope` arrives as several claims, a string as one — both are read</summary>
    public static bool HasScope(ClaimsPrincipal user, string scope) =>
        user.FindAll("scope")
            .SelectMany(claim => claim.Value.Split(' ', StringSplitOptions.RemoveEmptyEntries))
            .Contains(scope, StringComparer.Ordinal);
}
