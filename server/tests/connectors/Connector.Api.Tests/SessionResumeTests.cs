using System.Net;
using Connector.Kit.Jobs;
using Connector.Kit.Sessions;
using ShopConnector.Adapters.Mock;
using Connector.Api.Tests.Infrastructure;

namespace Connector.Api.Tests;

// api-spec §2.3 and §8 step 4: the bundle lives on the user's device, so it must be useless to anyone but its subject
[Collection(ShopApiCollection.Name)]
public sealed class SessionResumeTests(ShopApiFactory factory)
{
    private const string Provider = MockStoreAdapters.Simple;

    private static readonly Dictionary<string, string> Credentials = new(StringComparer.Ordinal)
    {
        ["username"] = "shopper",
        ["password"] = "hunter2",
    };

    [Fact]
    public async Task Resume_exchanges_a_bundle_for_a_ticket_bound_to_the_session()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("resume"), Credentials);

        using var request = Wire.Post($"/v1/{Provider}/sessions/resume",
            new { Subject = connection.Subject, Bundle = connection.Bundle });

        using var response = await http.SendAsync(request);
        var body = await response.JsonAsync();

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.StartsWith("tkt_", body.Text("ticket"), StringComparison.Ordinal);
        Assert.Equal(connection.SessionId, body.Text("session_id"));
        Assert.Equal("active", body.Text("state"));

        // short on purpose: a ticket is a bearer capability over one connection and never leaves the consuming server
        Assert.InRange(body.GetProperty("expires_in").GetInt32(), 1, 3600);
    }

    [Fact]
    public async Task A_bundle_presented_for_another_subject_is_session_expired()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("replay-owner"), Credentials);

        var thief = Flows.NewSubject("replay-thief");
        using var request = Wire.Post($"/v1/{Provider}/sessions/resume",
            new { Subject = thief, Bundle = connection.Bundle });

        using var response = await http.ActAs(thief).SendAsync(request);

        // the subject is authenticated data on the ciphertext, so every rejection reason gives the same answer
        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.Unauthorized, "session_expired");
    }

    [Fact]
    public async Task A_bundle_presented_on_another_providers_route_is_session_expired()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("cross-provider"), Credentials);

        using var request = Wire.Post($"/v1/{MockStoreAdapters.Sms}/sessions/resume",
            new { Subject = connection.Subject, Bundle = connection.Bundle });

        using var response = await http.SendAsync(request);
        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.Unauthorized, "session_expired");
    }

    [Fact]
    public async Task A_bundle_that_is_not_a_bundle_is_session_expired()
    {
        using var http = factory.CreateAuthorizedClient();

        using var request = Wire.Post($"/v1/{Provider}/sessions/resume",
            new { Subject = Flows.NewSubject("garbage"), Bundle = "sb_v1.dev.aaaa.bbbb.cccc" });

        using var response = await http.SendAsync(request);
        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.Unauthorized, "session_expired");
    }

    [Fact]
    public async Task A_disconnected_session_can_no_longer_be_resumed()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("disconnect"), Credentials);

        using (var deleted = await http.DeleteAsync($"/v1/{Provider}/sessions/{connection.SessionId}"))
        {
            Assert.Equal(HttpStatusCode.OK, deleted.StatusCode);
        }

        using var request = Wire.Post($"/v1/{Provider}/sessions/resume",
            new { Subject = connection.Subject, Bundle = connection.Bundle });

        using var response = await http.SendAsync(request);
        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.Unauthorized, "session_expired");
    }

    // a ticket outlives the run that ended its session; every later fetch with it would be another refused call upstream
    [Theory]
    [InlineData("needs_reauth")]
    [InlineData("blocked")]
    [InlineData("past_its_end")]
    public async Task A_ticket_whose_session_is_no_longer_usable_starts_no_fetch(string ended)
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("ended"), Credentials);
        var ticket = await Flows.ResumeAsync(http, Provider, connection);

        Db.Write(factory, db =>
        {
            var session = db.Sessions.Single(s => s.Id == connection.SessionId);
            switch (ended)
            {
                case "needs_reauth": session.State = SessionState.NeedsReauth; break;
                case "blocked": session.State = SessionState.Blocked; break;
                default: session.ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(-1); break;
            }
        });

        using var fetch = await Flows.FetchAsync(http, $"/v1/{Provider}/receipts?since=2026-01-01", ticket);
        await ErrorEnvelope.AssertAsync(fetch, HttpStatusCode.Unauthorized, "session_expired");
        Assert.False(Db.Read(factory, db => db.Jobs.Any(j => j.SessionId == connection.SessionId && j.Kind == JobKind.Fetch)));
    }
}
