namespace Munni.Api;

// set here rather than by UseHsts: TLS ends at the proxy, so every request arrives as plain http and UseHsts would skip it
public static class SecurityHeaders
{
    public const string StrictTransport = "max-age=31536000; includeSubDomains";

    public static IApplicationBuilder UseSecurityHeaders(this IApplicationBuilder app) =>
        app.Use((http, next) =>
        {
            // at the start of the answer, so a route that caches on purpose (the brand logos) has named its own by then
            http.Response.OnStarting(() =>
            {
                var headers = http.Response.Headers;
                headers.StrictTransportSecurity = StrictTransport;
                headers.XContentTypeOptions = "nosniff";
                if (string.IsNullOrEmpty(headers.CacheControl)) headers.CacheControl = "no-store";
                return Task.CompletedTask;
            });
            return next(http);
        });
}
