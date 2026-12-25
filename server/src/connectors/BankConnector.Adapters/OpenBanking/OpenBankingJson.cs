using System.Diagnostics.CodeAnalysis;
using System.Net.Http.Json;
using System.Text.Json;
using Connector.Kit.Errors;

namespace BankConnector.Adapters.OpenBanking;

// an aggregator answer that does not read as the promised shape is the party's change, never a retriable fault:
// each retry spends a call of the account's small daily budget on the same answer
internal static class OpenBankingJson
{
    public static async Task<T> ReadAsync<T>(HttpResponseMessage response, string providerId, string what, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(response);
        try
        {
            return await response.Content.ReadFromJsonAsync<T>(ct).ConfigureAwait(false)
                   ?? throw ConnectorException.ProviderChanged($"{providerId}: {what} came back empty");
        }
        catch (JsonException ex)
        {
            throw new ConnectorException(ErrorCode.ProviderChanged, $"{providerId}: {what} did not come back as the expected JSON", ex);
        }
    }

    public static T Present<T>([NotNull] T? value, string providerId, string what) =>
        value ?? throw ConnectorException.ProviderChanged($"{providerId}: {what} is missing from the answer");

    // the amount's text is read later by the money parser; here only that the party stated one
    public static void RequireAmount([NotNull] string? amount, [NotNull] string? currency, string providerId, string what)
    {
        if (string.IsNullOrWhiteSpace(amount) || string.IsNullOrWhiteSpace(currency))
        {
            throw ConnectorException.ProviderChanged($"{providerId}: {what} states no amount or no currency");
        }
    }
}
