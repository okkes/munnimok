using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Connectors;

namespace Munni.Api.Tests.Connectors;

/// #566: a student debt lands as a loan (balance and its day, original size, instalment and day), not a bare figure.
public class ConnectorStudentDebtTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string Sub = "duo-debtor";

    [Fact]
    public async Task A_student_debt_lands_with_its_date_its_starting_size_and_its_instalment()
    {
        using var client = factory.ClientFor(Sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);   // provisions the user
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == Sub).Id);
        var debt = JsonNode.Parse("""
            {"id":"sdt_1","external_id":"debt",
             "total":{"value":1243477,"currency":"EUR"},"total_is_derived":true,
             "phase":"repayment","phase_label":"TERUGBETAALPERIODE",
             "interest_rate":2.57,"interest_regime":"SF35","as_of":"2026-08-01",
             "history":[{"kind":"current","amount":{"value":1243477,"currency":"EUR"}},
                        {"kind":"repayment_start","on":"2022-01-01","amount":{"value":2500000,"currency":"EUR"}}],
             "monthly_amount":{"value":23045,"currency":"EUR"},"next_payment_due":"2026-09-01"}
            """)!.AsObject();

        using (var scope = factory.Services.CreateScope())
        {
            var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
            await ingest.IngestAsync(userId, "duo", "DUO", "conn-duo", "student_debt", [debt], CancellationToken.None);
        }

        var feedId = ImportIds.PersonalFeedSpaceId(ConnectorIngest.RegistryFeedRef, Sub);
        var row = factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.Entity == "account"));
        var data = JsonDocument.Parse(row.DataJson).RootElement;
        Assert.Equal("loan", data.GetProperty("type").GetString());
        Assert.Equal("loan", data.GetProperty("partyType").GetString());
        // what is owed is stored below zero, like every other liability: the app reads the debt from the sign
        Assert.Equal(-1_243_477, data.GetProperty("balanceCents").GetInt64());
        Assert.Equal("2026-08-01", data.GetProperty("balanceAsOf").GetString());
        Assert.Equal(2_500_000, data.GetProperty("originalCents").GetInt64());
        Assert.Equal(23_045, data.GetProperty("paymentCents").GetInt64());
        Assert.Equal("month", data.GetProperty("paymentEvery").GetString());
        Assert.Equal(1, data.GetProperty("paymentDay").GetInt32());
        Assert.Equal(2.57m, data.GetProperty("interestPctYear").GetDecimal());
        // the registry's own words only
        Assert.Equal("TERUGBETAALPERIODE · SF35", data.GetProperty("note").GetString());
    }

    [Fact]
    public async Task A_registered_credit_is_owed_below_zero_and_an_ended_one_reads_as_settled()
    {
        const string sub = "bkr-debtor";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        var running = JsonNode.Parse("""
            {"id":"crd_1","external_id":"running","creditor":"Voorbeeld Bank","kind":"instalment","status":"running",
             "amount":{"value":1500000,"currency":"EUR"},"started_on":"2024-03-01"}
            """)!.AsObject();
        var ended = JsonNode.Parse("""
            {"id":"crd_2","external_id":"ended","creditor":"Voorbeeld Bank","kind":"revolving","status":"ended",
             "amount":{"value":250000,"currency":"EUR"},"started_on":"2020-01-01"}
            """)!.AsObject();

        using (var scope = factory.Services.CreateScope())
        {
            var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
            await ingest.IngestAsync(userId, "bkr", "BKR", "conn-bkr", "credit_registration", [running, ended], CancellationToken.None);
        }

        var feedId = ImportIds.PersonalFeedSpaceId(ConnectorIngest.RegistryFeedRef, sub);
        var rows = factory.Read(db => db.EntityRows.Where(r => r.SpaceId == feedId && r.Entity == "account").ToList())
            .Select(r => JsonDocument.Parse(r.DataJson).RootElement)
            .ToDictionary(data => data.GetProperty("balanceCents").GetInt64());
        Assert.Equal(2, rows.Count);
        Assert.Equal(1_500_000, rows[-1_500_000].GetProperty("originalCents").GetInt64());
        Assert.Equal("loan", rows[-1_500_000].GetProperty("type").GetString());
        Assert.Equal(250_000, rows[0].GetProperty("originalCents").GetInt64());
        Assert.Equal(1, rows[0].GetProperty("archived").GetInt32());
    }
}
