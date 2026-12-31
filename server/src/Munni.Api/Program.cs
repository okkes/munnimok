using Sentry.AspNetCore;
using FluentValidation;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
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
using Munni.Api.Owed;
using Munni.Api.Rates;
using Munni.Api.Push;
using Munni.Api.Shopping;
using Munni.Api.Social;
using Munni.Api.Splits;
using Munni.Api.Sync;
using Munni.Network;

var builder = WebApplication.CreateBuilder(args);

// GlitchTip; an empty DSN disables the SDK
builder.WebHost.UseSentry((SentryAspNetCoreOptions options) => SentryNoise.Configure(options, builder.Configuration));

builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseNpgsql(builder.Configuration.GetConnectionString("Db")));

builder.Services.AddDatabaseOutage("munni-api", sp => sp.GetRequiredService<DatabaseReadiness>().Answers);

builder.Services.AddMemoryCache();
builder.Services.AddValidatorsFromAssemblyContaining<Program>(ServiceLifetime.Singleton);
builder.Services.AddSingleton<SpaceEventBroadcaster>();
// what one person may put on the sync server, and the day's count of it (Sync/SyncLimits.cs)
builder.Services.AddSingleton(SyncLimits.From(builder.Configuration));
builder.Services.AddSingleton<SyncUsage>();
// the account's full cleanup, party-side consents first (its optional services resolve to null where absent)
builder.Services.AddScoped<Munni.Api.Social.AccountDeletion>();
builder.Services.AddHostedService<Munni.Api.Social.AccountErasureService>();
// what another service still has to be told, offered again until it confirms
builder.Services.AddOwedSteps();
// nobody is let in on a restored database before it is settled
builder.Services.AddRestoreGate();
builder.Services.AddAccessSuspensions();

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
// an invitation's link ends with the first sign-in of the person it was for (#779)
builder.Services.AddSingleton<FirstSignIns>();
builder.Services.AddHostedService<InvitationCloser>();
builder.Services.AddHttpClient("geo", client => client.Timeout = TimeSpan.FromSeconds(4));
// the cockpit's health page; a redirect is read as it is, never followed
builder.Services.AddSingleton<PlatformHealth>();
builder.Services.AddSingleton<DatabaseReadiness>();
builder.Services.AddHttpClient(PlatformHealth.ClientName, client =>
    {
        client.Timeout = TimeSpan.FromSeconds(6);
        client.MaxResponseContentBufferSize = PlatformHealth.MaxAnswerBytes;
    })
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false });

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

builder.Services.AddRates(builder.Configuration);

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
builder.Services.AddSingleton<ReaderCatalogSource>();
builder.Services.AddSingleton<ReaderUsage>();
builder.Services.AddHostedService<ReceiptReadCleaner>();
if (receiptAiEnabled)
{
    builder.Services.AddSingleton<IReceiptReader>(services => new ClaudeReceiptReader(
        new Anthropic.AnthropicClient { ApiKey = receiptAiKey }, services.GetRequiredService<ILogger<ClaudeReceiptReader>>(), services.GetRequiredService<ReaderUsage>()));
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

var headerIdentities = TestAuthMode.Enabled(builder.Configuration);
if (headerIdentities)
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
        .RequireAssertion(AdminScope.MayOperateAsync))
    .AddPolicy(LabReadScope.Policy, policy => policy
        .RequireAuthenticatedUser()
        .RequireAssertion(LabReadScope.MayReadAsync));

var corsOrigins = builder.Configuration.GetSection("Cors:Origins").Get<string[]>() ?? [];
builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    // x-jumbo-token: Jumbo's session token comes back in a response header; Retry-After feeds the pause copy
    // X-Live-*: the streamed frame's sequence and size ride in headers; unexposed, the app never advanced its poll
    // (429 storm) and sized the picture by a guess (taps landed above the field)
    // the generation: unexposed, a device never learns that the database was put back from a backup
    p.WithOrigins(corsOrigins).AllowAnyHeader().AllowAnyMethod()
        .WithExposedHeaders(
            "x-jumbo-token", "X-Live-Sequence", "X-Live-Size", "X-Live-Origin", "Retry-After", Munni.Api.Sync.RestoreGenerations.Header)));

// budgets per caller (ApiRateLimits), with a harder social-mutations policy; test hosts run unthrottled unless a test
// sets RateLimits keys
builder.Services.AddApiRateLimits(builder.Configuration);

var app = builder.Build();
if (headerIdentities) app.Logger.LogWarning("Auth:TestMode is on: every identity comes from request headers and no rate limit applies");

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
    // registry debts written above zero are turned below it, where the app reads a debt; once per database
    await Munni.Api.Connectors.RegistryDebtSignRepair.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // a hand-kept account's balance becomes an opening plus its own rows, written as every device writes it; once per
    // database, before any client of this protocol can add a row to such an account
    await ManualOpeningFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    await MinorUnitFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #820: a counter entry two spaces hold under one id becomes an entry of each; after the folds above, which read
    // the rows as every app of that protocol held them
    await SharedMintFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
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
    // every event leaves the space it was a row of for a scope of its own that the space links, once per database
    await Munni.Api.Events.EventScopeFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // the reader's answers leave a receipt's lines and its line names for one answer per line, once per database
    await ReceiptLineCatsFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #841: the graphs of Trends leave the space row for rows of their own, once per database; after the category moves
    // above, which read them on the space row
    await GraphRowsFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #865: a space's other picks leave their whole lists for a tick per member, once per database; after the category
    // moves above, which read the switched-off mains as a list
    await TickSetsFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #874: the other lists of independent answers leave their one field for a field per member, once per database; after
    // the folds above that make or move such rows with the list still whole (event scopes, receipt feeds)
    await MemberListsFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #734: invoices that came after their receipt were filed, but the receipt never named them, once per database
    await ReceiptInvoiceRepair.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // a reader model chosen by name moves to its successor, once per database
    await ReaderModelFold.RunOnceAsync(migrated, app.Logger, CancellationToken.None);
    // #829: who lost access since a backup was made stays without it once the backup is put back; once per restore, last,
    // when every row has the shape its own paths know, and before anybody is answered
    await RestoreAccessCarry.RunAsync(scope.ServiceProvider, app.Logger, again: false, CancellationToken.None);
    // #878: the same for what only the sign-in service knows: roles, suspended sign-ins, sign-up invitations
    await RestoreSignInCarry.RunAsync(scope.ServiceProvider, app.Logger, again: false, CancellationToken.None);
}

// the caller's address, from the environment's own proxy only (TrustedProxies), before anything reads it
app.UseTrustedProxies(app.Configuration, app.Logger);

app.UseSecurityHeaders();

// handled errors keep their CORS headers — unhandled exceptions wipe the
// response and the browser misreports them as CORS failures
app.UseExceptionHandler(errorApp => errorApp.Run(async http =>
{
    http.Response.StatusCode = 500;
    await http.Response.WriteAsJsonAsync(new { error = "internal error" });
}));

app.UseCors();
app.UseDatabaseOutageAnswer();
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

app.MapGet("/health", async (DatabaseReadiness database, ReaderCatalogSource readerCatalogs, CancellationToken ct) =>
{
    // asked side by side and left behind after a moment: the app's start gives this answer three seconds, and a database
    // that says nothing would hold it for as long as a statement may run
    var day = database.SaidAsync(db => RatesEndpoints.NewestDayTextAsync(db, CancellationToken.None), null, DatabaseReadiness.HealthPatience, ct);
    var catalog = database.SaidAsync(
        db => readerCatalogs.VersionAsync(receiptAiEnabled, db, CancellationToken.None), null, DatabaseReadiness.HealthPatience, ct);
    return Results.Ok(new
    {
        status = "ok",
        build = Environment.GetEnvironmentVariable("BUILD_NUMBER") ?? "dev",
        // version handshake (apps/web/src/lib/protocol.ts owns the bump discipline): native apps deploy on their own cadence,
        // so clients compare both directions before syncing and refuse a mismatch
        protocol = ApiProtocol.Version,
        minClientProtocol = ApiProtocol.MinClient,
        // the newest day the rates table holds: a fill that stopped shows from outside
        ratesDay = await day,
        capabilities = new
        {
            testAuth = app.Configuration.GetValue<bool>("Auth:TestMode"),
            push = pushCaps.WebPush,
            fcm = pushCaps.Fcm,
            vapidPublicKey = app.Configuration["Push:VapidPublicKey"] ?? "",
            logos = logosEnabled,
            imageSearch = imageSearchEnabled,
            receiptAi = receiptAiEnabled,
            // the reader's list the answers are given against: an answer said under another version may be asked again
            receiptAiCatalog = await catalog,
            ocr = ocrEnabled,
            quotes = true,
            // the Connections hub's "connect a party" door (#367)
            connectors = connectorsEnabled,
            // invitation-only sign-up: the web app closes its own sign-up door and points at the invitation
            inviteOnly = app.Configuration.GetValue<bool>(AdminInvitationEndpoints.InviteOnlyKey),
        },
    });
}).AllowAnonymous();
app.MapReadiness();
app.MapSync();
app.MapDevices();
app.MapInvitations();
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
app.MapPrimaryConnections();
app.MapStoreLinks();
app.MapAdmin();
app.MapControl();
app.MapLab();
app.MapCatalog();
app.MapConnectionSync();
ConnectorSetup.Map(app, connectors);

await app.RunAsync();
