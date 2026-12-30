using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Data;
using Munni.Api.Requests;
using Munni.Api.Social;

namespace Munni.Api.Tests;

/// a change asked again under the same key: one effect, one answer
public class OneEffectTests(SyncApiFactory factory) : IClassFixture<SyncApiFactory>
{
    private static readonly CancellationToken Ct = CancellationToken.None;

    private HttpClient ClientFor(string sub)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private async Task<(HttpClient Client, Guid Id)> PersonAsync(string name)
    {
        var client = ClientFor($"{name}-{Guid.NewGuid():N}");
        return (client, (await client.GetFromJsonAsync<MeResponse>("/me", Ct))!.UserId);
    }

    private static async Task<HttpResponseMessage> AskAsync(HttpClient client, HttpMethod method, string path, string? key, object? body = null)
    {
        using var request = new HttpRequestMessage(method, path);
        if (key is not null) request.Headers.Add(OneEffect.Header, key);
        if (body is not null) request.Content = JsonContent.Create(body);
        return await client.SendAsync(request, Ct);
    }

    private static string NewKey() => Guid.NewGuid().ToString();

    private static async Task<string> NewSplitAsync(HttpClient client)
    {
        var id = $"split-{Guid.NewGuid():N}";
        var made = await client.PostAsJsonAsync("/splits", new { id, name = "Weekend", currency = "EUR", spaceId = "s1" }, Ct);
        Assert.Equal(HttpStatusCode.OK, made.StatusCode);
        return id;
    }

    [Fact]
    public async Task A_request_asked_again_under_its_key_is_answered_and_not_done_again()
    {
        var (ann, _) = await PersonAsync("ann");
        var (ben, benId) = await PersonAsync("ben");
        var key = NewKey();

        Assert.Equal(HttpStatusCode.OK, (await AskAsync(ann, HttpMethod.Post, "/friends/requests", key, new { toUserId = benId })).StatusCode);
        var asked = (await ben.GetFromJsonAsync<FriendsResponse>("/friends", Ct))!.ReceivedPending.Single();
        await ben.DeleteAsync($"/friends/{asked.FromUserId}", Ct);

        Assert.Equal(HttpStatusCode.OK, (await AskAsync(ann, HttpMethod.Post, "/friends/requests", key, new { toUserId = benId })).StatusCode);
        Assert.Empty((await ben.GetFromJsonAsync<FriendsResponse>("/friends", Ct))!.ReceivedPending);

        // a key of its own is a wish of its own
        await AskAsync(ann, HttpMethod.Post, "/friends/requests", NewKey(), new { toUserId = benId });
        Assert.Single((await ben.GetFromJsonAsync<FriendsResponse>("/friends", Ct))!.ReceivedPending);
    }

    [Fact]
    public async Task Two_at_the_same_moment_have_one_effect_and_the_same_answer()
    {
        var (ann, _) = await PersonAsync("ann");
        var split = await NewSplitAsync(ann);
        var key = NewKey();

        var answers = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => AskAsync(ann, HttpMethod.Post, $"/splits/{split}/invites", key, new { maxUses = 3 })));

        var bodies = await Task.WhenAll(answers.Select(a => a.Content.ReadFromJsonAsync<JsonElement>(Ct)));
        var tokens = bodies.Select(b => b.GetProperty("token").GetString()).Distinct().ToList();
        var token = Assert.Single(tokens);
        Assert.All(answers, a => Assert.Equal("application/json", a.Content.Headers.ContentType?.MediaType));
        var standing = await ann.GetFromJsonAsync<JsonElement>($"/splits/{split}/invites", Ct);
        Assert.Equal(token, standing.GetProperty("token").GetString());
        Assert.Equal(3, bodies[1].GetProperty("maxUses").GetInt32());
    }

    [Fact]
    public async Task Leaving_twice_under_one_key_is_leaving_once()
    {
        var (ann, _) = await PersonAsync("ann");
        var split = await NewSplitAsync(ann);
        var key = NewKey();

        Assert.Equal(HttpStatusCode.OK, (await AskAsync(ann, HttpMethod.Post, $"/splits/{split}/leave", key)).StatusCode);
        var again = await AskAsync(ann, HttpMethod.Post, $"/splits/{split}/leave", key);

        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        Assert.True((await again.Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("deleted").GetBoolean());
        Assert.Equal(HttpStatusCode.NotFound, (await AskAsync(ann, HttpMethod.Post, $"/splits/{split}/leave", NewKey())).StatusCode);
    }

    [Fact]
    public async Task A_refusal_is_not_kept_and_a_key_answers_one_question_only()
    {
        var (ann, _) = await PersonAsync("ann");
        var (_, benId) = await PersonAsync("ben");
        var key = NewKey();

        Assert.Equal(HttpStatusCode.NotFound, (await AskAsync(ann, HttpMethod.Post, "/friends/requests", key, new { toUserId = Guid.NewGuid() })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await AskAsync(ann, HttpMethod.Post, "/friends/requests", key, new { toUserId = benId })).StatusCode);

        Assert.Equal(HttpStatusCode.BadRequest, (await AskAsync(ann, HttpMethod.Post, "/friends/requests", key, new { toUserId = Guid.NewGuid() })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await AskAsync(ann, HttpMethod.Post, "/friends/requests", "not a key!", new { toUserId = benId })).StatusCode);
    }

    [Fact]
    public async Task A_change_that_was_saved_without_an_answer_is_told_as_taken_and_not_done_again()
    {
        var (ann, annId) = await PersonAsync("ann");
        var split = await NewSplitAsync(ann);
        var key = NewKey();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.RequestOutcomes.Add(new RequestOutcome
            {
                UserId = annId,
                RequestKey = key,
                Asked = RequestOutcomes.AskedMark("POST", $"/splits/{split}/leave", ""),
                At = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync(Ct);
        }

        var again = await AskAsync(ann, HttpMethod.Post, $"/splits/{split}/leave", key);

        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        Assert.Equal(OneEffect.TakenCode, (await again.Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("error").GetString());
        Assert.Equal(HttpStatusCode.OK, (await ann.GetAsync($"/splits/{split}", Ct)).StatusCode);
    }

    /// MUNNI_TEST_POSTGRES names a server (Host=…;Username=…;Password=…): what is kept is then cleared by the one
    /// statement production runs
    private static async Task<AppDbContext> StoreAsync()
    {
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        if (string.IsNullOrEmpty(server))
        {
            return new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"one-effect-{Guid.NewGuid():N}").Options);
        }
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql($"{server};Database=one_effect_{Guid.NewGuid():N}").Options);
        await db.Database.MigrateAsync(Ct);
        return db;
    }

    [Fact]
    public async Task What_is_kept_goes_after_its_time_and_with_the_person()
    {
        await using var db = await StoreAsync();
        var now = new DateTimeOffset(2026, 12, 29, 10, 0, 0, TimeSpan.Zero);
        Guid person = Guid.NewGuid(), other = Guid.NewGuid();
        RequestOutcome Row(Guid user, string key, TimeSpan ago) => new() { UserId = user, RequestKey = key, Asked = "m", Status = 200, At = now - ago };
        db.RequestOutcomes.AddRange(Row(person, "old", RequestOutcomes.Kept + TimeSpan.FromMinutes(1)), Row(person, "new", TimeSpan.Zero), Row(other, "new", TimeSpan.Zero));
        await db.SaveChangesAsync(Ct);
        db.ChangeTracker.Clear();

        await RequestOutcomes.ForgetOldAsync(db, now, Ct);
        Assert.Equal(2, await db.RequestOutcomes.CountAsync(Ct));

        await RequestOutcomes.ForgetPersonAsync(db, person, Ct);
        await db.SaveChangesAsync(Ct);
        Assert.Equal(other, (await db.RequestOutcomes.SingleAsync(Ct)).UserId);
    }
}
