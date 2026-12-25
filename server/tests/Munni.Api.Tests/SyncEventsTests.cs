using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Munni.Api.Sync;
using Xunit;

namespace Munni.Api.Tests;

public class SyncEventsTests : IClassFixture<SyncApiFactory>
{
    private readonly SyncApiFactory _factory;

    public SyncEventsTests(SyncApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string sub)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private static PushRequest Push(string spaceId, string device, string hlc) => new(device,
        [new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "space", spaceId,
            new() { ["name"] = JsonSerializer.SerializeToElement("S") }, hlc)]);

    [Fact]
    public async Task Events_stream_announces_pushes_to_members_only()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var device = ClientFor($"sse-{suffix}");
        var stranger = ClientFor($"sse-stranger-{suffix}");
        var mySpace = $"space_sse_{suffix}";
        var strangerSpace = $"space_sse_other_{suffix}";

        // membership exists before the stream connects
        await device.PostAsJsonAsync($"/sync/{mySpace}/push", Push(mySpace, "devA", "000000100-0000-devA"));
        await stranger.PostAsJsonAsync($"/sync/{strangerSpace}/push", Push(strangerSpace, "devS", "000000100-0000-devS"));

        using var stream = await device.GetStreamAsync("/sync/events");
        using var reader = new StreamReader(stream);
        Assert.Equal(": connected", await reader.ReadLineAsync());

        await stranger.PostAsJsonAsync($"/sync/{strangerSpace}/push", Push(strangerSpace, "devS", "000000200-0000-devS"));
        await device.PostAsJsonAsync($"/sync/{mySpace}/push", Push(mySpace, "devB", "000000200-0000-devB"));

        var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        string? dataLine = null;
        while (!cts.IsCancellationRequested)
        {
            var line = await reader.ReadLineAsync(cts.Token);
            if (line is null) break;
            if (line.StartsWith("data:"))
            {
                dataLine = line;
                break;
            }
        }

        Assert.NotNull(dataLine);
        Assert.Contains(mySpace, dataLine);
        Assert.DoesNotContain(strangerSpace, dataLine);
    }

    /// <summary>a stream is admitted when it opens and never again: it ends by itself, so a device that was
    /// disconnected or a member who was removed has to prove itself once more.</summary>
    [Fact]
    public async Task A_stream_ends_by_itself_so_its_device_proves_itself_again()
    {
        using var shortLived = _factory.WithWebHostBuilder(host => host.UseSetting("Sync:EventStreamSeconds", "1"));
        var device = shortLived.CreateClient();
        device.DefaultRequestHeaders.Add("X-User-Sub", $"sse-life-{Guid.NewGuid():N}");
        device.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");

        using var stream = await device.GetStreamAsync("/sync/events");
        using var reader = new StreamReader(stream);
        Assert.Equal(": connected", await reader.ReadLineAsync());

        using var patience = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        string? line;
        do line = await reader.ReadLineAsync(patience.Token);
        while (line is not null);

        Assert.False(patience.IsCancellationRequested);
        Assert.Equal(TimeSpan.FromMinutes(15), SyncEndpoints.StreamLifetime(new Microsoft.Extensions.Configuration.ConfigurationBuilder().Build()));
    }
}
