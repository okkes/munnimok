using Microsoft.Extensions.Configuration;
using Munni.Api.Auth;

namespace Munni.Api.Tests;

public class TestAuthModeTests
{
    private static IConfiguration Settings(params (string Key, string Value)[] pairs) =>
        new ConfigurationBuilder()
            .AddInMemoryCollection(pairs.Select(p => new KeyValuePair<string, string?>(p.Key, p.Value)))
            .Build();

    [Fact]
    public void Header_identities_are_off_unless_asked_for()
    {
        Assert.False(TestAuthMode.Enabled(Settings()));
        Assert.False(TestAuthMode.Enabled(Settings(("Auth:TestMode", "false"), ("Auth:Audience", "https://api.example.test"))));
        Assert.False(TestAuthMode.Enabled(Settings(("Auth:Audience", "https://api.example.test"))));
    }

    [Fact]
    public void A_test_stack_with_no_sign_in_service_takes_them()
    {
        Assert.True(TestAuthMode.Enabled(Settings(("Auth:TestMode", "true"))));
        Assert.True(TestAuthMode.Enabled(Settings(("Auth:TestMode", "true"), ("Auth:Audience", " "))));
    }

    [Fact]
    public void An_api_with_a_sign_in_audience_refuses_to_start_with_them()
    {
        var both = Settings(("Auth:TestMode", "true"), ("Auth:Audience", "https://api.example.test"));

        var refused = Assert.Throws<InvalidOperationException>(() => TestAuthMode.Enabled(both));

        Assert.Contains("Auth:TestMode", refused.Message, StringComparison.Ordinal);
        Assert.Contains("Auth:Audience", refused.Message, StringComparison.Ordinal);
    }
}
