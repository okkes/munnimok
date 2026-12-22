using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BankConnector.Adapters.OpenBanking;
using BankConnector.Adapters.Tests.Support;
using Connector.Kit.Adapters;
using Connector.Kit.Challenges;
using Connector.Kit.Errors;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Security;
using Xunit;

namespace BankConnector.Adapters.Tests;

public sealed class EnableBankingAdapterTests
{
    private static readonly DateTimeOffset Now = new(2026, 9, 30, 12, 0, 0, TimeSpan.Zero);
    private const string ReturnUrl = "https://app.test/gc-callback";

    private static readonly RSA Key = RSA.Create(2048);

    private static EnableBankingOptions Options => new()
    {
        ApplicationId = "app-1234",
        // the env file's one-line form: literal \n between the lines
        PrivateKeyPem = Key.ExportPkcs8PrivateKeyPem().Replace("\n", "\\n", StringComparison.Ordinal),
        BaseUrl = "https://eb.test",
    };

    private static EnableBankingAdapter Adapter(TimeProvider? time = null) => new(Options, time ?? new FixedTime(Now));

    private static StubHttpHandler Wire(Func<RecordedRequest, HttpResponseMessage?>? override_ = null) => new((req, _) =>
    {
        if (override_?.Invoke(req) is { } answer) return answer;
        var path = req.Path;
        return path switch
        {
            "/aspsps" => Stub.Json("""{"aspsps":[{"name":"ASN Bank","country":"NL","logo":"https://cdn.test/asn.png","transaction_total_days":90,"maximum_consent_validity":15552000},{"name":"PayPal","country":"NL","logo":null,"transaction_total_days":30}]}"""),
            "/auth" => Stub.Json("""{"url":"https://eb.test/consent/xyz"}"""),
            "/sessions" => Stub.Json("""{"session_id":"ses1","accounts":[{"uid":"u1"},{"uid":null}]}"""),
            "/sessions/ses1" when req.Method == HttpMethod.Delete => Stub.Status(HttpStatusCode.OK),
            "/accounts/u1/details" => Stub.Json("""{"account_id":{"iban":"NL02ASNB0000000002"},"name":"Betalen","currency":"EUR","identification_hash":"hash-u1"}"""),
            "/accounts/u1/balances" => Stub.Json("""{"balances":[{"balance_amount":{"amount":"250.10","currency":"EUR"},"balance_type":"CLBD","reference_date":"2026-09-29"}]}"""),
            "/accounts/u1/transactions" when !req.Query.Contains("continuation_key", StringComparison.Ordinal) && req.Query.Contains("date_from", StringComparison.Ordinal) =>
                Stub.Json("""
                {"transactions":[
                   {"entry_reference":"ref-1","transaction_amount":{"amount":"20.00","currency":"EUR"},"credit_debit_indicator":"DBIT","status":"BOOK","booking_date":"2026-09-20","creditor":{"name":"Jumbo"},"remittance_information":["Boodschappen","week 38"]},
                   {"entry_reference":null,"transaction_amount":{"amount":"5.00","currency":"EUR"},"credit_debit_indicator":"CRDT","status":"PDNG","transaction_date":"2026-09-30","debtor":{"name":"Someone"}}
                 ],"continuation_key":"page2"}
                """),
            "/accounts/u1/transactions" when req.Query.Contains("continuation_key=page2", StringComparison.Ordinal) =>
                Stub.Json("""{"transactions":[{"entry_reference":"ref-3","transaction_amount":{"amount":"1.00","currency":"EUR"},"credit_debit_indicator":"CRDT","status":"BOOK","booking_date":"2026-09-19"}],"continuation_key":null}"""),
            _ => Stub.Status(HttpStatusCode.NotFound, $"unscripted {req.Method} {path}{req.Query}"),
        };
    });

    private static FakeJobContext Login(StubHttpHandler wire, Func<Challenge, string>? answer = null) => new(wire)
    {
        Inputs = new Dictionary<string, string>(StringComparer.Ordinal) { ["country"] = "NL", ["institution"] = "ASN Bank|NL" },
        Config = new Dictionary<string, string>(StringComparer.Ordinal) { ["return_url"] = ReturnUrl },
        Answer = answer ?? (challenge => $"{ReturnUrl}?state={challenge.Code}&code=abc123"),
    };

    private static SessionMaterial Consent() => new ConsentMaterial
    {
        ConsentId = "ses1",
        InstitutionId = "ASN Bank|NL",
        InstitutionName = "ASN Bank",
        Accounts = [new ConsentAccount { Id = "u1", Iban = "NL02ASNB0000000002", Name = "Betalen", Currency = "EUR", Detailed = true, Identity = "hash-u1", IdentityRead = true }],
    }.ToMaterial();

    [Fact]
    public void The_manifest_validates_and_names_institutions_by_name_and_country()
    {
        var m = Adapter().Describe();
        ManifestValidator.Validate(m);
        Assert.Equal("enablebanking", m.Id);
        Assert.Equal(ProviderRuntime.Http, m.Runtime);
        Assert.Equal(SecretCustody.Server, m.SecretCustody);
        Assert.Equal(AuthFlow.OauthRedirect, m.Auth.Flow);
        Assert.True(m.UnattendedFetch);
    }

    [Fact]
    public async Task Every_call_carries_a_signed_token_the_application_key_verifies_and_reuses()
    {
        var wire = Wire();
        var adapter = Adapter();
        using var http = new HttpClient(wire);
        var options = await adapter.LookupAsync(http, "institution", new LookupQuery { Context = new Dictionary<string, string> { ["country"] = "NL" } }, CancellationToken.None);
        Assert.Equal(["ASN Bank|NL", "PayPal|NL"], options.Select(o => o.Value));
        Assert.Equal([true, false], options.Select(o => o.HasLogo));

        var bearer = wire.Requests[0].Header("Authorization")!;
        Assert.StartsWith("Bearer ", bearer);
        var parts = bearer["Bearer ".Length..].Split('.');
        Assert.Equal(3, parts.Length);
        using var header = JsonDocument.Parse(Base64Url(parts[0]));
        Assert.Equal("RS256", header.RootElement.GetProperty("alg").GetString());
        Assert.Equal("app-1234", header.RootElement.GetProperty("kid").GetString());
        using var payload = JsonDocument.Parse(Base64Url(parts[1]));
        Assert.Equal("enablebanking.com", payload.RootElement.GetProperty("iss").GetString());
        Assert.Equal("api.enablebanking.com", payload.RootElement.GetProperty("aud").GetString());
        Assert.Equal(Now.ToUnixTimeSeconds(), payload.RootElement.GetProperty("iat").GetInt64());
        Assert.Equal(Now.AddHours(1).ToUnixTimeSeconds(), payload.RootElement.GetProperty("exp").GetInt64());
        Assert.True(Key.VerifyData(Encoding.ASCII.GetBytes($"{parts[0]}.{parts[1]}"), Base64Url(parts[2]), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1));

        await adapter.LookupAsync(http, "institution", new LookupQuery { Text = "pay", Context = new Dictionary<string, string> { ["country"] = "DE" } }, CancellationToken.None);
        Assert.Equal(bearer, wire.Requests[1].Header("Authorization"));
    }

    [Fact]
    public async Task The_consent_is_born_from_the_code_the_bank_returns_with()
    {
        var wire = Wire();
        using var ctx = Login(wire);
        var result = await Adapter().LoginAsync(ctx, CancellationToken.None);

        using var auth = JsonDocument.Parse(wire.Requests.Single(r => r.Path == "/auth").Body!);
        Assert.Equal("ASN Bank", auth.RootElement.GetProperty("aspsp").GetProperty("name").GetString());
        Assert.Equal("NL", auth.RootElement.GetProperty("aspsp").GetProperty("country").GetString());
        Assert.Equal(ReturnUrl, auth.RootElement.GetProperty("redirect_url").GetString());
        Assert.Equal("personal", auth.RootElement.GetProperty("psu_type").GetString());
        Assert.StartsWith("ebr_", auth.RootElement.GetProperty("state").GetString());
        // the bank grants half a year (#491) and the party refuses anything past its own now + that maximum:
        // the ask stays under it with room for a host clock that runs ahead, and the session ends when the consent does
        var validUntil = auth.RootElement.GetProperty("access").GetProperty("valid_until").GetDateTimeOffset();
        Assert.InRange(validUntil, Now.AddDays(179), Now.AddSeconds(15_552_000) - TimeSpan.FromMinutes(1));
        Assert.Equal(validUntil, result.ExpiresAt);

        var challenge = Assert.Single(ctx.Asked);
        Assert.Equal("https://eb.test/consent/xyz", challenge.Url);
        Assert.Equal(auth.RootElement.GetProperty("state").GetString(), challenge.Code);

        using var session = JsonDocument.Parse(wire.Requests.Single(r => r.Path == "/sessions").Body!);
        Assert.Equal("abc123", session.RootElement.GetProperty("code").GetString());
        Assert.Equal("ses1", result.Material.Extra["consent_id"]);
        Assert.Equal("ASN Bank", result.Account?.DisplayName);
        Assert.Equal("u1", Assert.Single(result.Reachable).ExternalId);   // a uid-less entry is not an account
        Assert.Contains("NL02ASNB0000000002", result.Material.Extra["accounts"]);
        Assert.Contains("hash-u1", result.Material.Extra["accounts"]);

        var noCode = await Assert.ThrowsAsync<ConnectorException>(() => Adapter().LoginAsync(Login(Wire(), _ => $"{ReturnUrl}?state=x"), CancellationToken.None));
        Assert.Equal(ErrorCode.InvalidRequest, noCode.Code);   // the state names another consent

        // a code that comes back without the state naming this consent is never exchanged
        var stateless = Wire();
        var unnamed = await Assert.ThrowsAsync<ConnectorException>(() => Adapter().LoginAsync(Login(stateless, _ => $"{ReturnUrl}?code=abc123"), CancellationToken.None));
        Assert.Equal(ErrorCode.InvalidRequest, unnamed.Code);
        Assert.DoesNotContain(stateless.Requests, r => r.Path == "/sessions");

        var spent = Wire(req => req.Path == "/sessions" ? Stub.Status(HttpStatusCode.BadRequest, """{"error":"ALREADY_AUTHORIZED"}""") : null);
        var used = await Assert.ThrowsAsync<ConnectorException>(() => Adapter().LoginAsync(Login(spent), CancellationToken.None));
        Assert.Equal(ErrorCode.ChallengeExpired, used.Code);
    }

    [Fact]
    public async Task A_fetch_pages_flips_debits_derives_a_reference_where_the_bank_gives_none_and_maps_balances()
    {
        var wire = Wire();
        using var ctx = new FakeJobContext(wire) { Material = Consent() };
        var adapter = Adapter();

        var accounts = await adapter.FetchAsync(ctx, new ResourceRequest { ResourceId = "accounts" }, CancellationToken.None);
        var account = Assert.Single(accounts.Accounts);
        Assert.Equal(25_010, account.Balance?.Amount.Value);
        Assert.Equal(new DateTimeOffset(2026, 9, 29, 0, 0, 0, TimeSpan.Zero), account.Balance?.AsOf);
        Assert.Equal("hash-u1", account.Identity);
        Assert.Equal(0, wire.Count("GET", "/accounts/u1/details"));   // the login already learned them

        var transactions = await adapter.FetchAsync(ctx, new ResourceRequest { ResourceId = "transactions", Since = new DateOnly(2026, 9, 10) }, CancellationToken.None);
        Assert.Equal(2, wire.Count("GET", "/accounts/u1/transactions"));
        var ids = transactions.Transactions.Select(t => t.ExternalId).ToList();
        Assert.Contains("ref-1", ids);
        Assert.Contains("ref-3", ids);
        var pending = Assert.Single(transactions.Transactions, t => t.ExternalId.StartsWith("pending:eb:", StringComparison.Ordinal));
        Assert.Equal("pending:eb:".Length + 24, pending.ExternalId.Length);   // 24 hex characters, the api's derivation
        Assert.Equal(500, pending.Amount.Value);
        Assert.Equal(new DateOnly(2026, 9, 30), pending.BookedAt);   // transaction_date stands in for a booking day
        var debit = transactions.Transactions.Single(t => t.ExternalId == "ref-1");
        Assert.Equal(-2000, debit.Amount.Value);
        Assert.Equal("Jumbo", debit.Counterparty?.Name);
        Assert.Equal("Boodschappen week 38", debit.Description);
        Assert.Empty(ctx.Quotas);   // this aggregator publishes no budget
    }

    // two same-day coffees with nothing to tell them apart, one per page: hashed facts alone gave both one reference
    [Fact]
    public async Task Identical_rows_without_a_bank_reference_stay_apart_across_pages_and_say_their_reference_is_derived()
    {
        const string coffee = """{"entry_reference":null,"transaction_amount":{"amount":"3.50","currency":"EUR"},"credit_debit_indicator":"DBIT","status":"BOOK","booking_date":"2026-09-20","creditor":{"name":"Cafe"},"remittance_information":["koffie"]}""";
        const string stated = """{"entry_reference":"ref-9","transaction_amount":{"amount":"3.50","currency":"EUR"},"credit_debit_indicator":"DBIT","status":"BOOK","booking_date":"2026-09-20","creditor":{"name":"Cafe"},"remittance_information":["koffie"]}""";
        var wire = Wire(req => req.Path != "/accounts/u1/transactions"
            ? null
            : req.Query.Contains("continuation_key", StringComparison.Ordinal)
                ? Stub.Json($$"""{"transactions":[{{coffee}}],"continuation_key":null}""")
                : Stub.Json($$"""{"transactions":[{{coffee}},{{stated}}],"continuation_key":"p2"}"""));
        using var ctx = new FakeJobContext(wire) { Material = Consent() };

        var rows = (await Adapter().FetchAsync(ctx, new ResourceRequest { ResourceId = "transactions", Since = new DateOnly(2026, 9, 10) }, CancellationToken.None)).Transactions;

        Assert.Equal(3, rows.Count);
        var derived = rows.Where(t => t.ExternalId != "ref-9").ToList();
        Assert.Equal(2, derived.Select(t => t.ExternalId).Distinct(StringComparer.Ordinal).Count());
        Assert.All(derived, t => Assert.True(t.IdIsDerived));
        Assert.False(rows.Single(t => t.ExternalId == "ref-9").IdIsDerived);
        // the first keeps the reference it was stored under, so rows already imported do not move
        Assert.Equal("eb:fe78bf9733c46706ade3e45e", derived[0].ExternalId);
        Assert.StartsWith(derived[0].ExternalId, derived[1].ExternalId, StringComparison.Ordinal);
    }

    // a pending row listed first must not push a booked row of the same facts off the reference it is stored under
    [Fact]
    public async Task A_pending_row_does_not_renumber_a_booked_row_with_the_same_facts()
    {
        const string facts = """ "transaction_amount":{"amount":"3.50","currency":"EUR"},"credit_debit_indicator":"DBIT","booking_date":"2026-09-20","creditor":{"name":"Cafe"},"remittance_information":["koffie"]""";
        var wire = Wire(req => req.Path != "/accounts/u1/transactions"
            ? null
            : Stub.Json($$"""{"transactions":[{"status":"PDNG",{{facts}}},{"status":"BOOK",{{facts}}}],"continuation_key":null}"""));
        using var ctx = new FakeJobContext(wire) { Material = Consent() };

        var rows = (await Adapter().FetchAsync(ctx, new ResourceRequest { ResourceId = "transactions", Since = new DateOnly(2026, 9, 10) }, CancellationToken.None)).Transactions;

        Assert.Equal(["pending:eb:fe78bf9733c46706ade3e45e", "eb:fe78bf9733c46706ade3e45e"], rows.Select(t => t.ExternalId).Order(StringComparer.Ordinal).Reverse());
    }

    [Fact]
    public async Task A_consent_read_before_identities_reads_its_details_once_more_and_keeps_what_it_learned()
    {
        var wire = Wire();
        var before = new ConsentMaterial
        {
            ConsentId = "ses1",
            InstitutionId = "PayPal|NL",
            InstitutionName = "PayPal",
            Accounts = [new ConsentAccount { Id = "u1", Name = "PayPal", Currency = "EUR", Detailed = true }],
        }.ToMaterial();
        using var ctx = new FakeJobContext(wire) { Material = before };

        var fetched = await Adapter().FetchAsync(ctx, new ResourceRequest { ResourceId = "accounts" }, CancellationToken.None);

        Assert.Equal(1, wire.Count("GET", "/accounts/u1/details"));
        Assert.Equal("hash-u1", Assert.Single(fetched.Accounts).Identity);
        // handed back, so the next fetch spends nothing on it
        Assert.NotNull(fetched.RefreshedMaterial);
        using var again = new FakeJobContext(wire) { Material = fetched.RefreshedMaterial };
        await Adapter().FetchAsync(again, new ResourceRequest { ResourceId = "accounts" }, CancellationToken.None);
        Assert.Equal(1, wire.Count("GET", "/accounts/u1/details"));
    }

    [Theory]
    [InlineData(15_552_000L, 180)]   // the bank grants the PSD2 half year
    [InlineData(31_536_000L, 180)]   // more than PSD2 allows is never asked
    [InlineData(7_776_000L, 90)]     // a bank that grants less is asked for what it grants
    [InlineData(null, 90)]           // the party does not say: the old 90 days
    public void A_consent_is_asked_for_as_long_as_the_bank_grants_it(long? seconds, int days) =>
        Assert.Equal(days, OpenBankingAdapter.ConsentDaysFor(new Institution("X|NL", "X", null, null, EnableBankingAdapter.ConsentDaysOf(seconds))));

    [Fact]
    public async Task An_out_of_range_window_answered_empty_is_retried_on_the_bank_s_own_window()
    {
        var calls = 0;
        var wire = Wire(req =>
        {
            if (req.Path != "/accounts/u1/transactions") return null;
            calls++;
            return req.Query.Contains("date_from", StringComparison.Ordinal)
                ? Stub.Json("""{"transactions":[],"continuation_key":null}""")
                : Stub.Json("""{"transactions":[{"entry_reference":"only","transaction_amount":{"amount":"2.00","currency":"EUR"},"credit_debit_indicator":"CRDT","status":"BOOK","booking_date":"2026-09-29"}],"continuation_key":null}""");
        });
        using var ctx = new FakeJobContext(wire) { Material = Consent() };
        var result = await Adapter().FetchAsync(ctx, new ResourceRequest { ResourceId = "transactions", Since = new DateOnly(2026, 9, 1) }, CancellationToken.None);
        Assert.Equal(2, calls);
        Assert.Equal("only", Assert.Single(result.Transactions).ExternalId);
    }

    /// #460: an older pass names its end as date_to; a walk the page cap stopped is partial, not the whole history.
    [Fact]
    public async Task A_backfill_pass_names_its_end_and_a_walk_the_cap_stopped_is_partial()
    {
        var queries = new List<string>();
        var wire = Wire(req =>
        {
            if (req.Path != "/accounts/u1/transactions") return null;
            queries.Add(req.Query);
            return Stub.Json($$"""{"transactions":[{"entry_reference":"r{{queries.Count}}","transaction_amount":{"amount":"1.00","currency":"EUR"},"credit_debit_indicator":"CRDT","status":"BOOK","booking_date":"2026-08-{{10 + queries.Count:00}}"}],"continuation_key":"more"}""");
        });
        using var ctx = new FakeJobContext(wire) { Material = Consent() };
        var request = new ResourceRequest { ResourceId = "transactions", Since = new DateOnly(2026, 8, 1), Until = new DateOnly(2026, 9, 1) };

        var result = await Adapter().FetchAsync(ctx, request, CancellationToken.None);

        Assert.All(queries, q => Assert.Contains("date_to=2026-09-01", q, StringComparison.Ordinal));
        Assert.False(result.Complete);
        Assert.NotEmpty(result.Transactions);

        // a regular pass names no end: today is the party's own
        var regular = new List<string>();
        var plain = Wire(req =>
        {
            if (req.Path == "/accounts/u1/transactions") regular.Add(req.Query);
            return null;
        });
        using var ctx2 = new FakeJobContext(plain) { Material = Consent() };
        var whole = await Adapter().FetchAsync(ctx2, new ResourceRequest { ResourceId = "transactions", Since = new DateOnly(2026, 9, 10) }, CancellationToken.None);
        Assert.DoesNotContain(regular, q => q.Contains("date_to", StringComparison.Ordinal));
        Assert.True(whole.Complete);
    }

    /// <summary>
    /// An account with no rows in an older window is the ordinary end of a backfill, and Enable Banking
    /// refuses an end without a start (DATE_TO_WITHOUT_DATE_FROM): the empty-window retry has no place there.
    /// </summary>
    [Fact]
    public async Task An_older_pass_that_finds_nothing_ends_there_and_never_asks_an_end_without_a_start()
    {
        var queries = new List<string>();
        var wire = Wire(req =>
        {
            if (req.Path != "/accounts/u1/transactions") return null;
            queries.Add(req.Query);
            return req.Query.Contains("date_from", StringComparison.Ordinal)
                ? Stub.Json("""{"transactions":[],"continuation_key":null}""")
                : Stub.Status(HttpStatusCode.UnprocessableEntity, """{"error":"DATE_TO_WITHOUT_DATE_FROM"}""");
        });
        using var ctx = new FakeJobContext(wire) { Material = Consent() };
        var request = new ResourceRequest { ResourceId = "transactions", Since = new DateOnly(2026, 8, 1), Until = new DateOnly(2026, 9, 1) };

        var result = await Adapter().FetchAsync(ctx, request, CancellationToken.None);

        Assert.Contains("date_from=", Assert.Single(queries), StringComparison.Ordinal);
        Assert.Empty(result.Transactions);
        Assert.True(result.Complete);
    }

    /// <summary>
    /// A bank allows a handful of reads per account per day and counts each endpoint: a pass reads the balance
    /// once, with the accounts, and the transactions (a regular pass's or an older one's) leave it out.
    /// </summary>
    [Fact]
    public async Task A_pass_reads_the_balance_once_with_the_accounts()
    {
        var wire = Wire();
        var adapter = Adapter();

        using var ctx = new FakeJobContext(wire) { Material = Consent() };
        var accounts = await adapter.FetchAsync(ctx, new ResourceRequest { ResourceId = "accounts" }, CancellationToken.None);
        Assert.Equal(25_010, Assert.Single(accounts.Accounts).Balance?.Amount.Value);

        using var regular = new FakeJobContext(wire) { Material = Consent() };
        var current = await adapter.FetchAsync(regular, new ResourceRequest { ResourceId = "transactions", Since = new DateOnly(2026, 9, 10) }, CancellationToken.None);
        Assert.Null(Assert.Single(current.Accounts).Balance);

        using var older = new FakeJobContext(wire) { Material = Consent() };
        var request = new ResourceRequest { ResourceId = "transactions", Since = new DateOnly(2026, 9, 1), Until = new DateOnly(2026, 9, 25) };
        var backfill = await adapter.FetchAsync(older, request, CancellationToken.None);
        Assert.Null(Assert.Single(backfill.Accounts).Balance);
        Assert.NotEmpty(backfill.Transactions);

        Assert.Equal(1, wire.Count("GET", "/accounts/u1/balances"));
    }

    [Fact]
    public async Task Logout_deletes_the_session_and_an_ended_session_reads_as_an_ended_consent()
    {
        var wire = Wire();
        using var ctx = new FakeJobContext(wire) { Material = Consent() };
        await Adapter().LogoutAsync(ctx, CancellationToken.None);
        Assert.Equal(1, wire.Count("DELETE", "/sessions/ses1"));

        var ended = Wire(req => req.Path == "/accounts/u1/balances" ? Stub.Status(HttpStatusCode.Forbidden, """{"error":"session expired"}""") : null);
        using var ctx2 = new FakeJobContext(ended) { Material = Consent() };
        var expired = await Assert.ThrowsAsync<ConnectorException>(() => Adapter().FetchAsync(ctx2, new ResourceRequest { ResourceId = "accounts" }, CancellationToken.None));
        Assert.Equal(ErrorCode.ConsentExpired, expired.Code);
        Assert.Contains("session expired", expired.Detail);
    }

    [Theory]
    [InlineData("transactions", """{"continuation_key":null}""")]
    [InlineData("transactions", """{"transactions":[{"entry_reference":"r1","credit_debit_indicator":"CRDT","booking_date":"2026-09-20"}]}""")]
    [InlineData("transactions", """{"transactions":[{"entry_reference":"r1","transaction_amount":{"amount":"1.00"},"booking_date":"2026-09-20"}]}""")]
    [InlineData("transactions", "<html><body>Please wait</body></html>")]
    [InlineData("accounts", """{"balances":null}""")]
    [InlineData("accounts", """{"balances":[{"balance_type":"CLBD"}]}""")]
    [InlineData("accounts", "<html><body>Please wait</body></html>")]
    public async Task An_answer_in_another_shape_is_a_change_at_the_party_not_a_failure_to_retry(string resource, string body)
    {
        var path = resource == "transactions" ? "/accounts/u1/transactions" : "/accounts/u1/balances";
        var changed = Wire(req => req.Path == path ? Stub.Json(body) : null);
        using var ctx = new FakeJobContext(changed) { Material = Consent() };

        var error = await Assert.ThrowsAsync<ConnectorException>(() =>
            Adapter().FetchAsync(ctx, new ResourceRequest { ResourceId = resource, Since = new DateOnly(2026, 9, 10) }, CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    // the operator's key, not the party: nothing was sent, and no answer from the party can mend it
    [Fact]
    public async Task An_application_key_that_cannot_be_read_says_so_before_anything_is_sent()
    {
        var wire = Wire();
        var adapter = new EnableBankingAdapter(Options with { PrivateKeyPem = "-----BEGIN PRIVATE KEY-----\\nnot-a-key\\n-----END PRIVATE KEY-----" }, new FixedTime(Now));
        using var ctx = new FakeJobContext(wire) { Material = Consent() };

        var error = await Assert.ThrowsAsync<ConnectorException>(() =>
            adapter.FetchAsync(ctx, new ResourceRequest { ResourceId = "accounts" }, CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderUnavailable, error.Code);
        Assert.Empty(wire.Requests);
    }

    private static byte[] Base64Url(string text)
    {
        var padded = text.Replace('-', '+').Replace('_', '/');
        padded += (padded.Length % 4) switch { 2 => "==", 3 => "=", _ => string.Empty };
        return Convert.FromBase64String(padded);
    }
}
