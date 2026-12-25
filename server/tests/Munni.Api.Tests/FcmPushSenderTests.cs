using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Munni.Api.Push;

namespace Munni.Api.Tests;

public class FcmPushSenderTests
{
    private sealed class ScriptedHandler : HttpMessageHandler
    {
        public int TokenCalls;
        public string? LastSendBody;
        public HttpStatusCode SendStatus = HttpStatusCode.OK;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (request.RequestUri!.Host == "oauth2.googleapis.com")
            {
                TokenCalls++;
                var form = await request.Content!.ReadAsStringAsync(ct);
                Assert.Contains("jwt-bearer", form);
                var assertion = System.Web.HttpUtility.ParseQueryString(form)["assertion"]!;
                Assert.Equal(3, assertion.Split('.').Length);
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"access_token":"ya29.test","expires_in":3600}""", Encoding.UTF8, "application/json"),
                };
            }

            Assert.Equal("/v1/projects/munni-test/messages:send", request.RequestUri.AbsolutePath);
            Assert.Equal("ya29.test", request.Headers.Authorization?.Parameter);
            LastSendBody = await request.Content!.ReadAsStringAsync(ct);
            return new HttpResponseMessage(SendStatus)
            {
                Content = new StringContent("{}", Encoding.UTF8, "application/json"),
            };
        }
    }

    private static (FcmPushSender sender, ScriptedHandler handler) Create()
    {
        using var rsa = RSA.Create(2048);
        var serviceAccount = JsonSerializer.Serialize(new
        {
            project_id = "munni-test",
            client_email = "push@munni-test.iam.gserviceaccount.com",
            private_key = rsa.ExportPkcs8PrivateKeyPem(),
        });
        var handler = new ScriptedHandler();
        var http = new HttpClient(handler) { BaseAddress = new Uri("https://fcm.googleapis.com/") };
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Fcm:ServiceAccountJson"] = serviceAccount })
            .Build();
        return (new FcmPushSender(http, config), handler);
    }

    private static PushSubscriptionRow Row(string token, string lang = "en") => new()
    {
        Id = Guid.NewGuid(),
        UserId = Guid.NewGuid(),
        Kind = "fcm",
        Endpoint = token,
        Lang = lang,
    };

    [Fact]
    public async Task Sends_data_plus_visible_notification_and_reuses_the_oauth_token()
    {
        var (sender, handler) = Create();
        Assert.True(await sender.SendAsync(Row("tok-1"), """{"type":"new-transactions","count":3}""", CancellationToken.None));
        Assert.Contains("3 new transactions arrived", handler.LastSendBody);
        Assert.True(await sender.SendAsync(Row("tok-2"), """{"type":"friend-request","fromName":"Ayse"}""", CancellationToken.None));

        Assert.Equal(1, handler.TokenCalls);
        Assert.Contains("\"token\":\"tok-2\"", handler.LastSendBody);
        Assert.Contains("\"data\":", handler.LastSendBody);
        // the OS-rendered notification block: closed iOS apps show nothing for data-only messages
        Assert.Contains("\"notification\":", handler.LastSendBody);
        Assert.Contains("sent you a friend request", handler.LastSendBody);
        Assert.Contains("apns-priority", handler.LastSendBody);
    }

    [Fact]
    public async Task Notification_text_follows_the_device_language()
    {
        var (sender, handler) = Create();
        Assert.True(await sender.SendAsync(Row("tok-nl", "nl"), """{"type":"friend-request","fromName":"Bob"}""", CancellationToken.None));
        Assert.Contains("Bob heeft je een vriendschapsverzoek gestuurd", handler.LastSendBody);

        Assert.True(await sender.SendAsync(Row("tok-tr", "tr"), """{"type":"space-invite","fromName":"Bob","spaceName":"Ev"}""", CancellationToken.None));
        Assert.Contains("alan", handler.LastSendBody);

        Assert.True(await sender.SendAsync(Row("tok-x"), """{"type":"mystery"}""", CancellationToken.None));
        Assert.DoesNotContain("\"notification\":", handler.LastSendBody);
    }

    [Fact]
    public async Task An_android_notification_is_filed_under_the_tag_the_web_worker_uses()
    {
        // #614: the app finds a handled notification on the phone by this tag and removes it
        var (sender, handler) = Create();
        Assert.True(await sender.SendAsync(Row("tok-1"), """{"type":"new-transactions","spaceId":"s1","count":3}""", CancellationToken.None));
        Assert.Contains("\"android\":{\"priority\":\"high\",\"notification\":{\"tag\":\"new-tx-s1\"}}", handler.LastSendBody);
    }

    [Theory]
    [InlineData("""{"type":"new-transactions","spaceId":"s1"}""", "new-tx-s1")]
    [InlineData("""{"type":"new-transactions"}""", "new-tx-all")]
    [InlineData("""{"type":"new-transactions","spaceId":"../x"}""", "new-tx-all")]
    [InlineData("""{"type":"friend-request","fromName":"Ayse"}""", "friend-request")]
    [InlineData("""{"type":"space-invite"}""", "space-invite")]
    [InlineData("""{"type":"split","kind":"invited","splitId":"sp1"}""", "split-invited-sp1")]
    [InlineData("""{"type":"split","kind":"settled","splitId":"sp1","cents":-250}""", "split-settled-pay-sp1")]
    [InlineData("""{"type":"test"}""", "test")]
    [InlineData("""{"type":"account-held","kind":"joined"}""", "account-held-joined")]
    [InlineData("""{"type":"account-held","kind":"attached"}""", "account-held-attached")]
    [InlineData("""{"type":"account-held","kind":"../x"}""", null)]
    [InlineData("""{"type":"event-shared","eventId":"ev1","spaceId":"s1"}""", "event-shared-ev1")]
    [InlineData("""{"type":"event-shared","eventId":"../x"}""", "event-shared")]
    [InlineData("""{"type":"event-shared"}""", "event-shared")]
    [InlineData("""{"type":"mystery"}""", null)]
    public void A_payload_has_the_tag_the_web_worker_gives_it(string payload, string? tag) =>
        Assert.Equal(tag, FcmTexts.Tag(JsonDocument.Parse(payload).RootElement));

    private static (string Title, string Body) Text(string payload, string lang = "en") =>
        FcmTexts.Build(JsonDocument.Parse(payload).RootElement, lang)!.Value;

    [Theory]
    [InlineData("JPY", "you get 1250 JPY")]
    [InlineData("EUR", "you get 12.50 EUR")]
    [InlineData("KWD", "you get 1.250 KWD")]
    public void A_split_amount_is_written_with_the_decimals_of_the_splits_currency(string currency, string said)
    {
        var (_, body) = Text($$"""{"type":"split","kind":"settled","splitName":"Made-up trip","cents":1250,"currency":"{{currency}}"}""");

        Assert.Equal($"\"Made-up trip\" is settled: {said}", body);
    }

    [Fact]
    public void A_notification_about_one_space_is_titled_with_its_name()
    {
        // #551: the lock screen says which space the transactions landed in
        Assert.Equal(("Household", "2 new transactions arrived"), Text("""{"type":"new-transactions","spaceId":"s1","spaceName":"Household","count":2}"""));
        Assert.Equal("Trip", Text("""{"type":"test","spaceId":"s2","spaceName":"Trip"}""").Title);
        Assert.Equal("munni", Text("""{"type":"new-transactions","spaceId":"s1","spaceName":null,"count":1}""").Title);
        Assert.Equal(("munni", "Bob joined \"Household\""), Text("""{"type":"space-join","fromName":"Bob","spaceId":"s1","spaceName":"Household"}"""));
    }

    [Fact]
    public void Membership_changes_reach_the_phone_with_their_own_text_in_every_language()
    {
        Assert.Equal("You were removed from \"Huis\" by Alice", Text("""{"type":"member-removed","fromName":"Alice","spaceName":"Huis"}""").Body);
        Assert.Equal("Je rol in \"Huis\" is nu lezer", Text("""{"type":"member-role","spaceName":"Huis","role":"reader"}""", "nl").Body);
        Assert.Contains("okuyucu", Text("""{"type":"member-role","spaceName":"Ev","role":"reader"}""", "tr").Body);
        // a role this build does not know passes through as it came
        Assert.Equal("Your role in \"Huis\" is now wizard", Text("""{"type":"member-role","spaceName":"Huis","role":"wizard"}""").Body);
    }

    [Fact]
    public void A_holder_hears_on_the_phone_who_connected_or_showed_their_account_in_every_language()
    {
        Assert.Equal(("munni", "Bob connected Joint with their own bank sign-in and holds it too now"),
            Text("""{"type":"account-held","kind":"joined","fromName":"Bob","accountName":"Joint"}"""));
        Assert.Equal("Bob heeft Joint toegevoegd aan \"Huis\"", Text("""{"type":"account-held","kind":"attached","fromName":"Bob","accountName":"Joint","spaceName":"Huis"}""", "nl").Body);
        Assert.Contains("bir hesap", Text("""{"type":"account-held","kind":"joined","fromName":"Bob"}""", "tr").Body);
        Assert.Null(FcmTexts.Build(JsonDocument.Parse("""{"type":"account-held","kind":"account"}""").RootElement, "en"));
    }

    [Fact]
    public void A_member_hears_on_the_phone_that_an_event_was_shared_with_their_space_in_every_language()
    {
        const string shared = """{"type":"event-shared","spaceId":"s1","spaceName":"Family","eventId":"ev1","eventName":"Holiday","fromName":"Alice"}""";
        Assert.Equal(("munni", "Alice shared \"Holiday\" with \"Family\""), Text(shared));
        Assert.Equal("Alice heeft \"Holiday\" gedeeld met \"Family\"", Text(shared, "nl").Body);
        Assert.Equal("Alice, \"Holiday\" etkinliğini \"Family\" alanıyla paylaştı", Text(shared, "tr").Body);
        // names the device does not have yet are worded, never left as gaps
        Assert.Equal("Someone shared \"an event\" with \"a space\"", Text("""{"type":"event-shared"}""").Body);
        Assert.Equal("Iemand heeft \"een evenement\" gedeeld met \"een ruimte\"", Text("""{"type":"event-shared","eventName":""}""", "nl").Body);
        Assert.Contains("bir etkinlik", Text("""{"type":"event-shared"}""", "tr").Body);
    }

    [Fact]
    public async Task An_event_shared_with_a_space_reaches_a_closed_phone_with_its_text_and_tag()
    {
        var (sender, handler) = Create();
        Assert.True(await sender.SendAsync(Row("tok-ev", "nl"), """{"type":"event-shared","spaceId":"s1","spaceName":"Gezin","eventId":"ev1","eventName":"Vakantie","fromName":"Alice"}""", CancellationToken.None));
        Assert.Contains("gedeeld met", handler.LastSendBody);
        Assert.Contains("\"tag\":\"event-shared-ev1\"", handler.LastSendBody);
    }

    [Fact]
    public async Task An_unregistered_token_reports_false_so_the_row_is_pruned()
    {
        var (sender, handler) = Create();
        handler.SendStatus = HttpStatusCode.NotFound; // FCM: UNREGISTERED
        Assert.False(await sender.SendAsync(Row("tok-gone"), "{}", CancellationToken.None));
    }
}
