using System.Threading.RateLimiting;
using Sentry.AspNetCore;
using FluentValidation;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Scalar.AspNetCore;
using Munni.Api;
using Munni.Api.Accounts;
using Munni.Api.Auth;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Admin;
using Munni.Api.ImportWatch;
using Munni.Api.Investments;
using Munni.Api.Images;
using Munni.Api.Logos;
using Munni.Api.Rates;
using Munni.Api.Push;
using Munni.Api.Shopping;
using Munni.Api.Social;
using Munni.Api.Splits;
using Munni.Api.Sync;

var builder = WebApplication.CreateBuilder(args);

// GlitchTip; an empty DSN disables the SDK
builder.WebHost.UseSentry((SentryAspNetCoreOptions options) => SentryNoise.Configure(options, builder.Configuration));

builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseNpgsql(builder.Configuration.GetConnectionString("Db")));

builder.Services.AddMemoryCache();
builder.Services.AddValidatorsFromAssemblyContaining<Program>(ServiceLifetime.Singleton);
builder.Services.AddSingleton<SpaceEventBroadcaster>();
// the account's full cleanup, party-side consents first (its optional services resolve to null where absent)
builder.Services.AddScoped<Munni.Api.Social.AccountDeletion>();

builder.Services.AddOpenApi();

var pushCaps = PushSetup.Register(builder.Services, builder.Configuration);

// the connector relay (#367): present only when this environment names
// its control plane and holds a credential for it; a setting that cannot
// be right refuses to start, a credential not written back yet is a stage
var connectors = ConnectorSetup.Register(builder.Services, builder.Configuration);
var connectorsEnabled = connectors == ConnectorPresence.Enabled;

// the service exits at once when ImportWatch:* is unconfigured
builder.Services.AddHostedService<WatchFolderService>();

// Logto Management API (account deletion, admin invitations: sign-up is invitation-only); active with Logto:M2m* config
builder.Services.AddHttpClient(LogtoManagement.ClientName, client => client.Timeout = TimeSpan.FromSeconds(10));
builder.Services.TryAddSingleton(TimeProvider.System);
builder.Services.AddSingleton<ILogtoManagement, LogtoManagement>();
// a disconnected device's sign-in: refused here at once, ended at Logto by the worker (retried until Logto answers)
builder.Services.AddSingleton<GrantClaimPolicy>();
builder.Services.AddSingleton<GrantRevocationSignal>();
builder.Services.AddSingleton<GrantRevoker>();
builder.Services.AddHostedService<GrantRevocationService>();
builder.Services.AddHttpClient("geo", client => client.Timeout = TimeSpan.FromSeconds(4));

var ocrEnabled = !string.IsNullOrEmpty(builder.Configuration["Ocr:BaseUrl"]);
if (ocrEnabled)
{
    builder.Services.AddHttpClient(OcrEndpoints.HttpClientName, client =>
    {
        client.BaseAddress = new Uri(builder.Configuration["Ocr:BaseUrl"]!);
        client.Timeout = TimeSpan.FromSeconds(30);
    });
}

builder.Services.AddHttpClient(QuoteEndpoints.YahooClientName, client =>
{
    client.BaseAddress = new Uri("https://query1.finance.yahoo.com"); // NOSONAR(S1075) vendor API base
    // Yahoo throttles default HttpClient agents
    client.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) munni/1.0");
    client.Timeout = TimeSpan.FromSeconds(8);
});
builder.Services.AddHttpClient(QuoteEndpoints.CoinGeckoClientName, client =>
{
    client.BaseAddress = new Uri("https://api.coingecko.com"); // NOSONAR(S1075) vendor API base
    client.Timeout = TimeSpan.FromSeconds(8);
});

builder.Services.AddHttpClient(RatesEndpoints.EcbClientName, client =>
{
    client.BaseAddress = new Uri("https://www.ecb.europa.eu"); // NOSONAR(S1075) vendor API base
    // the full-history file is a few MB — allow it time on slow links
    client.Timeout = TimeSpan.FromSeconds(30);
});

var logosEnabled = LogoEndpoints.Usable(builder.Configuration["Logos:SecretKey"], builder.Configuration["Logos:PublicToken"]);
if (logosEnabled)
{
    builder.Services.AddHttpClient(LogoEndpoints.HttpClientName, client =>
    {
        client.BaseAddress = new Uri("https://api.logo.dev/"); // NOSONAR(S1075) vendor API base
        client.DefaultRequestHeaders.Authorization =
            new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", builder.Configuration["Logos:SecretKey"]);
        client.Timeout = TimeSpan.FromSeconds(5);
    });
}

var receiptAiKey = builder.Configuration["ReceiptAi:ApiKey"];
var receiptAiEnabled = !string.IsNullOrEmpty(receiptAiKey);
builder.Services.AddSingleton<ReceiptReadCounts>();
if (receiptAiEnabled)
{
    builder.Services.AddSingleton<IReceiptReader>(_ => new ClaudeReceiptReader(new Anthropic.AnthropicClient { ApiKey = receiptAiKey }));
}

var imageSearchEnabled = !string.IsNullOrEmpty(builder.Configuration["ImageSearch:BraveKey"]);
builder.Services.AddSingleton<ImageSearchState>();
if (imageSearchEnabled)
{
    builder.Services.AddHttpClient(ImageSearchEndpoints.SearchClientName, client =>
    {
        client.BaseAddress = new Uri("https://api.search.brave.com/"); // NOSONAR(S1075) vendor API base
        client.DefaultRequestHeaders.Add("X-Subscription-Token", builder.Configuration["ImageSearch:BraveKey"]);
        client.DefaultRequestHeaders.Accept.ParseAdd("application/json");
        client.Timeout = TimeSpan.FromSeconds(8);
    });
    // the picked picture comes from Brave's image store and from nowhere a redirect points to
    builder.Services.AddHttpClient(ImageSearchEndpoints.StoreClientName, client => client.Timeout = TimeSpan.FromSeconds(8))
        .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
}

if (builder.Configuration.GetValue<bool>("Auth:TestMode"))
{
    builder.Services
        .AddAuthentication(TestAuthHandler.SchemeName)
        .AddScheme<AuthenticationSchemeOptions, TestAuthHandler>(TestAuthHandler.SchemeName, null);
}
else
{
    builder.Services
        .AddAuthentication("Bearer")
        .AddJwtBearer("Bearer", options =>
        {
            // keep original OIDC claim names — otherwise "sub" is renamed to
            // the legacy ClaimTypes.NameIdentifier and user resolution fails
            options.MapInboundClaims = false;
            options.Authority = builder.Configuration["Auth:Authority"];
            options.TokenValidationParameters.ValidAudience = builder.Configuration["Auth:Audience"];
            // local docker: browser sees localhost:3001 (issuer) but this
            // container must fetch metadata via the compose network
            var metadata = builder.Configuration["Auth:MetadataAddress"];
            if (!string.IsNullOrEmpty(metadata)) options.MetadataAddress = metadata;
            options.RequireHttpsMetadata = builder.Configuration.GetValue("Auth:RequireHttps", true);
            // a provider the api cannot ask is a 503 that names itself, never a 401 that logs everyone out
            options.Events = AuthOutage.Events();
        });
}
// operator routes (/admin, /control, the catalog publish): the token must carry the `admin` scope
builder.Services.AddAuthorizationBuilder()
    // signed in unless a route says AllowAnonymous: a new endpoint is never public because its author forgot a line
    .SetFallbackPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build())
    .AddPolicy(AdminScope.Policy, policy => policy
        .RequireAuthenticatedUser()
        .RequireAssertion(context => AdminScope.HasAdminScope(context.User)))
    .AddPolicy(LabReadScope.Policy, policy => policy
        .RequireAuthenticatedUser()
        .RequireAssertion(context => LabReadScope.MayRead(context.User)));

var corsOrigins = builder.Configuration.GetSection("Cors:Origins").Get<string[]>() ?? [];
builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    // x-jumbo-token: Jumbo's session token comes back in a response header; Retry-After feeds the pause copy
    // X-Live-*: the streamed frame's sequence and size ride in headers; unexposed, the app never advanced its poll
    // (429 storm) and sized the picture by a guess (taps landed above the field)
    p.WithOrigins(corsOrigins).AllowAnyHeader().AllowAnyMethod()
        .WithExposedHeaders("x-jumbo-token", "X-Live-Sequence", "X-Live-Size", "X-Live-Origin", "Retry-After")));

// abuse guard per user (per IP before auth): the global bucket, the streamed login's own, and a much harder
// social-mutations policy; tests run with TestMode and effectively unlimited defaults unless RateLimits keys are set
var unlimitedForTests = builder.Configuration.GetValue<bool>("Auth:TestMode") ? int.MaxValue : (int?)null;
var globalTokens = builder.Configuration.GetValue<int?>("RateLimits:GlobalTokens") ?? unlimitedForTests ?? 600;
var globalRefillPer10S = builder.Configuration.GetValue<int?>("RateLimits:GlobalRefillPer10s") ?? unlimitedForTests ?? 60;
var socialPerMinute = builder.Configuration.GetValue<int?>("RateLimits:SocialPerMinute") ?? unlimitedForTests ?? 30;
var liveTokens = builder.Configuration.GetValue<int?>("RateLimits:LiveTokens") ?? unlimitedForTests ?? 1500;
var liveRefillPer10S = builder.Configuration.GetValue<int?>("RateLimits:LiveRefillPer10s") ?? unlimitedForTests ?? 400;
// the pushed live view (#429) is one request per login: what is bounded is how often one opens
var liveStreamOpens = builder.Configuration.GetValue<int?>("RateLimits:LiveStreamOpens") ?? unlimitedForTests ?? 20;
var liveStreamOpensPer10S = builder.Configuration.GetValue<int?>("RateLimits:LiveStreamOpensPer10s") ?? unlimitedForTests ?? 5;
var rateBudgets = new RateLimitBudgets(globalTokens, globalRefillPer10S, liveTokens, liveRefillPer10S, liveStreamOpens, liveStreamOpensPer10S);
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.OnRejected = (ctx, _) =>
    {
        ctx.HttpContext.Response.Headers.RetryAfter = "10";
        return ValueTask.CompletedTask;
    };
    options.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(http => ApiRateLimits.PartitionFor(http, rateBudgets));
    options.AddPolicy(Munni.Api.Social.SocialEndpoints.MutationsPolicy, http =>
        RateLimitPartition.GetFixedWindowLimiter(ApiRateLimits.KeyFor(http), _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = socialPerMinute,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0,
        }));
});

var app = builder.Build();
// the policy's clock starts with the process, not with the first request: tokens issued before it may lack a grant
app.Services.GetRequiredService<GrantClaimPolicy>();

if (app.Configuration.GetValue<bool>("Db:AutoMigrate"))
{
    using var scope = app.Services.CreateScope();
    var migrated = scope.ServiceProvider.GetRequiredService<AppDbContext>();
    await DatabaseStartup.WaitForServerAsync(migrated.Database, app.Logger, TimeSpan.FromMinutes(5));
    await migrated.Database.MigrateAsync();
    // overlay repair, once per database (remembered in AppSettings)
    await TxMetaOverlayRepair.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // derived-duplicate repair: the copies a re-keyed ING id left behind, once per database
    await Munni.Api.Connectors.DerivedDuplicateRepair.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // needs-review repair: rows a prediction alone marked reviewed go back to the review, once per database
    await NeedsReviewRepair.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // reserved-row repair (#508): untracked reserved rows go to a connection that settles them, once per database
    await Munni.Api.Connectors.ReservedRowRepair.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // receipt-file repair (#630): photos and invoices leave the receipts that held them, once per database
    await ReceiptFileSplit.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #653: the catalog's groceries main — a merged sub is replaced, and what listed the old main keeps what it counted
    await CategoryMoves.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #648: receipts leave the one feed that held them all, and a space's link to a receipt stops being a copy of it
    await ReceiptFeeds.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #536: accounts fetched before the party's own type was stamped get it from the type they were seeded with
    await Munni.Api.Accounts.PartyTypeRepair.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #238: the bindings and account references a removal by an older app, or one that never reached the relay, left behind — every start
    await Munni.Api.Connectors.RemovedConnectionSweep.SweepAsync(
        migrated, app.Logger, CancellationToken.None, scope.ServiceProvider.GetService<Munni.Api.Connectors.ConnectorDisconnector>());
    // #238: a statement import's link beside the bank-fed account of the same feed and space goes, once per database
    await Munni.Api.Accounts.TwinLinkRepair.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #615: the spaces deleted before the server erased anything, and an erase a restart cut short — every start
    await SpaceErasure.SweepAsync(migrated, app.Logger, CancellationToken.None);
    // the source each holder brought to each bank account, for the holders the feeds already had, once per database
    await Munni.Api.Accounts.AccountSourceFold.RunOnceAsync(
        migrated, Munni.Api.Connectors.ConnectorRunPlaces.From(scope.ServiceProvider), app.Logger, CancellationToken.None);
    // people's connections to stand-in parties are counted for the operator, never changed — every start
    if (app.Services.GetService<Munni.Api.Connectors.ConnectorOptions>() is { } connectorOptions)
    {
        await Munni.Api.Connectors.StandInConnections.CountAsync(migrated, connectorOptions.OfferFixtures, app.Logger, CancellationToken.None);
    }
    // a feed a verified holder shares with holders nobody verified: theirs stops where the bank's began, once per database
    await Munni.Api.Accounts.FeedReadCapFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
}

app.UseSecurityHeaders();

// handled errors keep their CORS headers — unhandled exceptions wipe the
// response and the browser misreports them as CORS failures
app.UseExceptionHandler(errorApp => errorApp.Run(async http =>
{
    http.Response.StatusCode = 500;
    await http.Response.WriteAsJsonAsync(new { error = "internal error" });
}));

app.UseCors();
app.UseAuthentication();
// after authentication so the partition key is the OIDC sub, not the IP
app.UseRateLimiter();
app.UseAuthorization();
app.Use(async (http, next) =>
{
    var db = http.RequestServices.GetRequiredService<AppDbContext>();
    await UserResolution.ResolveUser(http, db, () => next(http));
});

// every deployed environment runs as Production: there the full route list would be a map for whoever asks
if (app.Environment.IsDevelopment())
{
    app.MapOpenApi().AllowAnonymous();
    app.MapScalarApiReference(options => options.WithTitle("munni API")).AllowAnonymous();
}

app.MapGet("/health", () => Results.Ok(new
{
    status = "ok",
    build = Environment.GetEnvironmentVariable("BUILD_NUMBER") ?? "dev",
    // version handshake (apps/web/src/lib/protocol.ts owns the bump discipline): native apps deploy on their own cadence,
    // so clients compare both directions before syncing and refuse a mismatch
    protocol = ApiProtocol.Version,
    minClientProtocol = ApiProtocol.MinClient,
    capabilities = new
    {
        testAuth = app.Configuration.GetValue<bool>("Auth:TestMode"),
        push = pushCaps.WebPush,
        fcm = pushCaps.Fcm,
        vapidPublicKey = app.Configuration["Push:VapidPublicKey"] ?? "",
        logos = logosEnabled,
        imageSearch = imageSearchEnabled,
        receiptAi = receiptAiEnabled,
        ocr = ocrEnabled,
        quotes = true,
        // the Connections hub's "connect a party" door (#367)
        connectors = connectorsEnabled,
        // invitation-only sign-up: the web app closes its own sign-up door and points at the invitation
        inviteOnly = app.Configuration.GetValue<bool>(AdminInvitationEndpoints.InviteOnlyKey),
    },
})).AllowAnonymous();
app.MapSync();
app.MapDevices();
app.MapSocial();
app.MapSplits();
app.MapPush();
app.MapAccountSettings();
app.MapLogos(app.Configuration);
app.MapImageSearch(imageSearchEnabled);
app.MapReceiptReading(receiptAiEnabled);
if (ocrEnabled) app.MapOcr();
app.MapQuotes();
app.MapRates();
app.MapAccounts();
app.MapStoreLinks();
app.MapAdmin();
app.MapControl();
app.MapLab();
app.MapCatalog();
app.MapConnectionSync();
ConnectorSetup.Map(app, connectors);

await app.RunAsync();
