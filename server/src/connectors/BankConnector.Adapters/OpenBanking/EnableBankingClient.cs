using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Connector.Kit.Adapters;
using Connector.Kit.Errors;

namespace BankConnector.Adapters.OpenBanking;

// RS256 JWT signed by the operator's application key, minted for an hour and reused 55 minutes
// one RSA instance for the client's life: a transient client once disposed the key under a process-wide cache
// and every later request signed with a dead key
internal sealed class EnableBankingClient(EnableBankingOptions options, TimeProvider time)
{
    private const string ProviderId = EnableBankingAdapter.ProviderId;
    private const int MaxPages = 10;

    private readonly Uri _base = new(options.BaseUrl.EndsWith('/') ? options.BaseUrl : options.BaseUrl + "/", UriKind.Absolute);
    private readonly Lock _jwtGate = new();
    private RSA? _key;
    private string? _jwt;
    private DateTimeOffset _jwtExpires = DateTimeOffset.MinValue;

    public sealed record Aspsp(
        [property: JsonPropertyName("name")] string Name,
        [property: JsonPropertyName("country")] string Country,
        [property: JsonPropertyName("logo")] string? Logo,
        [property: JsonPropertyName("transaction_total_days")] int? TransactionTotalDays,
        [property: JsonPropertyName("maximum_consent_validity")] long? MaximumConsentValidity = null);

    private sealed record AspspList([property: JsonPropertyName("aspsps")] List<Aspsp> Aspsps);

    private sealed record AuthResponse([property: JsonPropertyName("url")] string Url);

    private sealed record SessionAccount([property: JsonPropertyName("uid")] string? Uid);

    private sealed record SessionResponse(
        [property: JsonPropertyName("session_id")] string? SessionId,
        [property: JsonPropertyName("accounts")] List<SessionAccount>? Accounts);

    private sealed record EbAccountId([property: JsonPropertyName("iban")] string? Iban);

    private sealed record EbDetails(
        [property: JsonPropertyName("account_id")] EbAccountId? AccountId,
        [property: JsonPropertyName("name")] string? Name,
        [property: JsonPropertyName("currency")] string? Currency,
        [property: JsonPropertyName("owner_name")] string? OwnerName,
        [property: JsonPropertyName("identification_hash")] string? IdentificationHash = null);

    private sealed record EbAmount(
        [property: JsonPropertyName("amount")] string? Amount,
        [property: JsonPropertyName("currency")] string? Currency);

    private sealed record EbBalance(
        [property: JsonPropertyName("balance_amount")] EbAmount? BalanceAmount,
        [property: JsonPropertyName("balance_type")] string? BalanceType,
        [property: JsonPropertyName("reference_date")] string? ReferenceDate);

    private sealed record EbBalances([property: JsonPropertyName("balances")] List<EbBalance>? Balances);

    private sealed record EbParty([property: JsonPropertyName("name")] string? Name);

    private sealed record EbTransaction(
        [property: JsonPropertyName("entry_reference")] string? EntryReference,
        [property: JsonPropertyName("transaction_amount")] EbAmount? TransactionAmount,
        [property: JsonPropertyName("credit_debit_indicator")] string? CreditDebitIndicator,
        [property: JsonPropertyName("status")] string? Status,
        [property: JsonPropertyName("booking_date")] string? BookingDate,
        [property: JsonPropertyName("value_date")] string? ValueDate,
        [property: JsonPropertyName("transaction_date")] string? TransactionDate,
        [property: JsonPropertyName("remittance_information")] List<string>? RemittanceInformation,
        [property: JsonPropertyName("creditor")] EbParty? Creditor,
        [property: JsonPropertyName("debtor")] EbParty? Debtor,
        [property: JsonPropertyName("creditor_account")] EbAccountId? CreditorAccount,
        [property: JsonPropertyName("debtor_account")] EbAccountId? DebtorAccount);

    private sealed record EbTransactions(
        [property: JsonPropertyName("transactions")] List<EbTransaction>? Transactions,
        [property: JsonPropertyName("continuation_key")] string? ContinuationKey);

    public async Task<IReadOnlyList<Aspsp>> AspspsAsync(HttpClient http, string country, CancellationToken ct) =>
        (await SendAsync<AspspList>(http, HttpMethod.Get, $"aspsps?country={Uri.EscapeDataString(country)}", null, "institutions", false, ct).ConfigureAwait(false)).Aspsps;

    /// <summary>A consent until <paramref name="validUntil"/>; the aggregator has no id for it until the bank has come back.</summary>
    public async Task<string> AuthUrlAsync(HttpClient http, string name, string country, string state, string redirectUrl, DateTimeOffset validUntil, CancellationToken ct)
    {
        var auth = await SendAsync<AuthResponse>(http, HttpMethod.Post, "auth", new
        {
            access = new { valid_until = validUntil.ToString("o") },
            aspsp = new { name, country },
            state,
            redirect_url = redirectUrl,
            psu_type = "personal",
        }, "consent", false, ct).ConfigureAwait(false);
        return auth.Url;
    }

    /// <summary>The single-use code from the bank's return becomes the session; a code already spent is the person's cue to connect again.</summary>
    public async Task<(string SessionId, IReadOnlyList<string> AccountIds)> SessionAsync(HttpClient http, string code, CancellationToken ct)
    {
        using var response = await SendAsync(http, HttpMethod.Post, "sessions", new { code }, ct).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
        {
            var body = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            if (body.Contains("ALREADY_AUTHORIZED", StringComparison.Ordinal))
            {
                throw new ConnectorException(ErrorCode.ChallengeExpired, $"{ProviderId}: the bank's code was already used - consent again");
            }
            throw Failure(response.StatusCode, "session", body, consentScoped: false);
        }
        var session = await OpenBankingJson.ReadAsync<SessionResponse>(response, ProviderId, "the session", ct).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(session.SessionId))
        {
            throw ConnectorException.ProviderChanged($"{ProviderId}: the session carries no id");
        }
        return (session.SessionId, [.. (session.Accounts ?? []).Where(a => !string.IsNullOrWhiteSpace(a.Uid)).Select(a => a.Uid!)]);
    }

    public async Task DeleteSessionAsync(HttpClient http, string sessionId, CancellationToken ct)
    {
        using var response = await SendAsync(http, HttpMethod.Delete, $"sessions/{Uri.EscapeDataString(sessionId)}", null, ct).ConfigureAwait(false);
        if (response.StatusCode == HttpStatusCode.NotFound) return;   // already gone is the goal state
        await EnsureAsync(response, "revoke", consentScoped: true, ct).ConfigureAwait(false);
    }

    /// <summary>The account's facts; its identification hash names it across sessions, as its uid does not.</summary>
    public async Task<(string? Iban, string? Name, string? Currency, string? Identity)> DetailsAsync(HttpClient http, string accountId, CancellationToken ct)
    {
        var details = await SendAsync<EbDetails>(http, HttpMethod.Get, $"accounts/{Uri.EscapeDataString(accountId)}/details", null, "account details", true, ct).ConfigureAwait(false);
        var identity = string.IsNullOrWhiteSpace(details.IdentificationHash) ? null : details.IdentificationHash;
        return (details.AccountId?.Iban, details.Name ?? details.OwnerName, details.Currency, identity);
    }

    public async Task<IReadOnlyList<(string Type, string Amount, string Currency, string? Date)>> BalancesAsync(HttpClient http, string accountId, CancellationToken ct)
    {
        var result = await SendAsync<EbBalances>(http, HttpMethod.Get, $"accounts/{Uri.EscapeDataString(accountId)}/balances", null, "balances", true, ct).ConfigureAwait(false);
        return [.. OpenBankingJson.Present(result.Balances, ProviderId, "the balance list").Select(Balance)];
    }

    private static (string Type, string Amount, string Currency, string? Date) Balance(EbBalance balance)
    {
        var amount = balance.BalanceAmount;
        OpenBankingJson.RequireAmount(amount?.Amount, amount?.Currency, ProviderId, "a balance");
        return (MapBalanceType(balance.BalanceType), amount.Amount, amount.Currency, balance.ReferenceDate);
    }

    // continuation-key pagination, capped; not Complete when the cap stopped the walk with a page still offered
    // an out-of-range date_from some banks answer with an empty list (a wallet's window is short): retried once without
    // date_to only when the caller named an end (a backfill pass, #460)
    public async Task<(IReadOnlyList<AggregatorTransaction> Rows, bool Complete)> TransactionsAsync(
        HttpClient http, string accountId, DateOnly? from, DateOnly? to, CancellationToken ct)
    {
        var walk = await PagesAsync(http, accountId, from, to, ct).ConfigureAwait(false);
        // not with an end named: the party refuses date_to without date_from, and an empty older window is simply the end of the history
        if (from is not null && to is null && walk.Rows.Count == 0) walk = await PagesAsync(http, accountId, null, null, ct).ConfigureAwait(false);
        return walk;
    }

    private async Task<(IReadOnlyList<AggregatorTransaction> Rows, bool Complete)> PagesAsync(
        HttpClient http, string accountId, DateOnly? from, DateOnly? to, CancellationToken ct)
    {
        var rows = new List<AggregatorTransaction>();
        // one count for the whole walk, not per page: an identical pair split by a page still gets two references
        var occurrences = new Dictionary<string, int>(StringComparer.Ordinal);
        string? continuation = null;
        for (var page = 0; page < MaxPages; page++)
        {
            var query = new List<string>();
            if (from is { } f) query.Add($"date_from={f:yyyy-MM-dd}");
            if (to is { } t) query.Add($"date_to={t:yyyy-MM-dd}");
            if (continuation is not null) query.Add($"continuation_key={Uri.EscapeDataString(continuation)}");
            var path = $"accounts/{Uri.EscapeDataString(accountId)}/transactions{(query.Count > 0 ? "?" + string.Join('&', query) : string.Empty)}";
            var result = await SendAsync<EbTransactions>(http, HttpMethod.Get, path, null, "transactions", true, ct).ConfigureAwait(false);
            rows.AddRange(OpenBankingJson.Present(result.Transactions, ProviderId, "the transaction list").Select(tx => Row(tx, occurrences)));
            continuation = result.ContinuationKey;
            if (continuation is null) break;
        }
        return (rows, continuation is null);
    }

    internal static string MapBalanceType(string? type) => type?.ToUpperInvariant() switch
    {
        "CLBD" => "closingBooked",
        "ITBD" => "interimBooked",
        "XPCD" => "expected",
        "ITAV" => "interimAvailable",
        "CLAV" => "closingAvailable",
        "OPBD" => "openingBooked",
        "OPAV" => "openingAvailable",
        "PRCD" => "previouslyClosedBooked",
        "FWAV" => "forwardAvailable",
        var other => other ?? string.Empty,
    };

    // amounts come unsigned with a direction; the bank's entry_reference first, and only for banks that omit it
    // (wallets) a reference derived from the row's facts, marked so the ingest can follow it when those facts move
    private static AggregatorTransaction Row(EbTransaction tx, Dictionary<string, int> occurrences)
    {
        var stated = tx.TransactionAmount;
        OpenBankingJson.RequireAmount(stated?.Amount, stated?.Currency, ProviderId, "a transaction");
        var debit = string.Equals(tx.CreditDebitIndicator, "DBIT", StringComparison.OrdinalIgnoreCase);
        var amount = debit && !stated.Amount.StartsWith('-') ? "-" + stated.Amount : stated.Amount;
        var bookingDate = tx.BookingDate ?? tx.ValueDate ?? tx.TransactionDate;
        var remittance = tx.RemittanceInformation is { Count: > 0 } lines ? string.Join(' ', lines) : null;
        var pending = string.Equals(tx.Status, "PDNG", StringComparison.OrdinalIgnoreCase);
        var derived = string.IsNullOrWhiteSpace(tx.EntryReference);
        var reference = derived
            ? SyntheticReference(bookingDate, amount, stated.Currency, tx, remittance, pending, occurrences)
            : tx.EntryReference;
        return new AggregatorTransaction
        {
            Reference = reference,
            ReferenceIsDerived = derived,
            BookingDate = bookingDate,
            ValueDate = tx.ValueDate,
            Amount = amount,
            Currency = stated.Currency,
            CreditorName = tx.Creditor?.Name,
            DebtorName = tx.Debtor?.Name,
            CreditorIban = tx.CreditorAccount?.Iban,
            DebtorIban = tx.DebtorAccount?.Iban,
            Remittance = remittance,
            Pending = pending,
        };
    }

    // the first of a kind keeps the bare hash rows were already stored under, so they do not move; a twin in the same
    // walk is numbered behind it. Pending and booked count apart: their ids differ, so one never renumbers the other
    private static string SyntheticReference(
        string? date, string amount, string currency, EbTransaction tx, string? remittance, bool pending, Dictionary<string, int> occurrences)
    {
        var seed = string.Join('|', date, amount, currency,
            tx.Creditor?.Name, tx.Debtor?.Name, tx.CreditorAccount?.Iban, tx.DebtorAccount?.Iban, remittance);
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(seed));
        var reference = "eb:" + Convert.ToHexString(hash)[..24].ToLowerInvariant();
        var counted = (pending ? "pending:" : string.Empty) + reference;
        occurrences.TryGetValue(counted, out var occurrence);
        occurrences[counted] = occurrence + 1;
        return occurrence == 0 ? reference : $"{reference}#{occurrence.ToString(System.Globalization.CultureInfo.InvariantCulture)}";
    }

    private string Jwt()
    {
        lock (_jwtGate)
        {
            var now = time.GetUtcNow();
            if (_jwt is not null && now < _jwtExpires) return _jwt;
            _key ??= ApplicationKey();
            var header = Base64Url(JsonSerializer.SerializeToUtf8Bytes(new { alg = "RS256", typ = "JWT", kid = options.ApplicationId }));
            var payload = Base64Url(JsonSerializer.SerializeToUtf8Bytes(new
            {
                iss = "enablebanking.com",
                aud = "api.enablebanking.com",
                iat = now.ToUnixTimeSeconds(),
                exp = now.AddHours(1).ToUnixTimeSeconds(),
            }));
            var signature = _key.SignData(Encoding.ASCII.GetBytes($"{header}.{payload}"), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            _jwt = $"{header}.{payload}.{Base64Url(signature)}";
            _jwtExpires = now.AddMinutes(55);
            return _jwt;
        }
    }

    // the operator's key, not a person's consent: unavailable at this party until the key is mended, and nothing is sent
    private RSA ApplicationKey()
    {
        var rsa = RSA.Create();
        try
        {
            // environment files carry the PEM as one line with \n escapes
            rsa.ImportFromPem((options.PrivateKeyPem ?? string.Empty).Replace("\\n", "\n", StringComparison.Ordinal));
            return rsa;
        }
        catch (Exception ex) when (ex is CryptographicException or ArgumentException)
        {
            rsa.Dispose();
            throw new ConnectorException(ErrorCode.ProviderUnavailable, $"{ProviderId}: the application key could not be read", ex);
        }
    }

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private async Task<HttpResponseMessage> SendAsync(HttpClient http, HttpMethod method, string path, object? body, CancellationToken ct)
    {
        var request = new HttpRequestMessage(method, new Uri(_base, path));
        try
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Jwt());
            if (body is not null) request.Content = JsonContent.Create(body);
            return await ProviderHttp.SendAsync(http, request, ProviderId, ct).ConfigureAwait(false);
        }
        catch
        {
            request.Dispose();
            throw;
        }
    }

    private async Task<T> SendAsync<T>(HttpClient http, HttpMethod method, string path, object? body, string what, bool consentScoped, CancellationToken ct)
    {
        using var response = await SendAsync(http, method, path, body, ct).ConfigureAwait(false);
        await EnsureAsync(response, what, consentScoped, ct).ConfigureAwait(false);
        return await OpenBankingJson.ReadAsync<T>(response, ProviderId, what, ct).ConfigureAwait(false);
    }

    /// <summary>Enable Banking explains its refusals (inactive application, unregistered redirect, IP allowlist); the text is kept for the operator.</summary>
    private static async Task EnsureAsync(HttpResponseMessage response, string what, bool consentScoped, CancellationToken ct)
    {
        if (response.IsSuccessStatusCode) return;
        var body = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        throw Failure(response.StatusCode, what, body, consentScoped);
    }

    private static ConnectorException Failure(HttpStatusCode status, string what, string body, bool consentScoped)
    {
        var code = (int)status;
        var said = body.Length > 200 ? body[..200] : body;
        var detail = $"{ProviderId}: {what} refused with {code}{(said.Length > 0 ? $"; provider said: {said.ReplaceLineEndings(" ")}" : string.Empty)}";
        if (code == 429) return new ConnectorException(ErrorCode.RateLimited, detail);
        if (consentScoped && code is 401 or 403) return new ConnectorException(ErrorCode.ConsentExpired, detail);
        if (code is 401 or 403) return new ConnectorException(ErrorCode.ProviderUnavailable, detail);
        return new ConnectorException(ProviderHttp.Failure(status, ProviderId, what).Code, detail);
    }
}
