namespace Munni.Api.Data;

// a request that cannot reach the database is told "later", as one whose sign-in service is away is (AuthOutage): a 500
// read as a fault of the app and filed a report for every caller of the same few seconds
public static class DatabaseOutageAnswer
{
    public static IApplicationBuilder UseDatabaseOutageAnswer(this IApplicationBuilder app) => app.Use(async (http, next) =>
    {
        var outage = http.RequestServices.GetRequiredService<DatabaseOutage>();
        try
        {
            await next(http);
        }
        catch (Exception ex) when (outage.Note(ex, DatabaseOutage.WorkOf(http)))
        {
            // a stream that already speaks can only be cut off
            if (http.Response.HasStarted)
            {
                http.Abort();
                return;
            }
            http.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            http.Response.Headers.RetryAfter = DatabaseOutage.RetryAfterSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture);
            await http.Response.WriteAsJsonAsync(new { error = DatabaseOutage.ErrorCode });
        }
    });
}
