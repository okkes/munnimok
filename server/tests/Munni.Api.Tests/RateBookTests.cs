using System.Text;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Rates;

namespace Munni.Api.Tests;

/// <summary>the rate store: the ECB's files read into whole days, written once, and read back on or before a day</summary>
public class RateBookTests
{
    private static readonly DateTimeOffset Fetched = new(2026, 7, 23, 15, 0, 0, TimeSpan.Zero);
    private static readonly string[] UsdTry = ["USD", "TRY"];
    private static readonly string[] Rub = ["RUB"];
    private static readonly string[] UsdUnpublished = ["USD", "XYZ"];

    private static AppDbContext NewDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"rate-book-{Guid.NewGuid():N}").Options);

    internal static string Envelope(string cubes) =>
        $"""
        <gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
          <gesmes:subject>Reference rates</gesmes:subject>
          <Cube>{cubes}</Cube>
        </gesmes:Envelope>
        """;

    // Wed 22nd, Fri 17th (the weekend between has no fixing), Fri 10th the last day RUB was published
    internal static readonly string History = Envelope("""
        <Cube time="2026-07-22"><Cube currency="USD" rate="1.0850"/><Cube currency="TRY" rate="37.5012"/><Cube currency="JPY" rate="162.45"/></Cube>
        <Cube time="2026-07-17"><Cube currency="USD" rate="1.0800"/><Cube currency="TRY" rate="37.1000"/></Cube>
        <Cube time="2026-07-10"><Cube currency="USD" rate="1.0700"/><Cube currency="RUB" rate="95.1234"/></Cube>
        <Cube time="2024-03-01"><Cube currency="USD" rate="1.0500"/><Cube currency="TRY" rate="32.0000"/></Cube>
        """);

    private static List<EcbDay> Parse(string xml) =>
        EcbFeed.ParseAsync(new MemoryStream(Encoding.UTF8.GetBytes(xml)), CancellationToken.None).GetAwaiter().GetResult()
        ?? throw new InvalidOperationException("the test file did not parse");

    private static async Task<AppDbContext> FilledAsync()
    {
        var db = NewDb();
        await RateWriter.UpsertAsync(db, Parse(History), Fetched, CancellationToken.None);
        return db;
    }

    [Fact]
    public async Task The_feed_reads_every_day_oldest_first_with_the_ecbs_own_digits()
    {
        var days = await EcbFeed.ParseAsync(new MemoryStream(Encoding.UTF8.GetBytes(History)), CancellationToken.None);

        Assert.NotNull(days);
        Assert.Equal(
            [new DateOnly(2024, 3, 1), new DateOnly(2026, 7, 10), new DateOnly(2026, 7, 17), new DateOnly(2026, 7, 22)],
            days.Select(d => d.Day));
        Assert.Equal(37.5012m, days[^1].PerEur["TRY"]);
        Assert.Equal(162.45m, days[^1].PerEur["JPY"]);
    }

    [Fact]
    public async Task A_day_with_a_figure_that_cannot_be_read_is_left_out_whole()
    {
        var xml = Envelope("""
            <Cube time="2026-07-22"><Cube currency="USD" rate="1.0850"/><Cube currency="TRY" rate="n/a"/></Cube>
            <Cube time="2026-07-21"><Cube currency="USD" rate="1.0840"/><Cube currency="usd" rate="1.0840"/></Cube>
            <Cube time="2026-07-20"><Cube currency="USD" rate="-1"/></Cube>
            <Cube time="2026-07-17"><Cube currency="USD" rate="1.0800"/><Cube currency="TRY" rate="37.1000"/></Cube>
            """);

        var days = await EcbFeed.ParseAsync(new MemoryStream(Encoding.UTF8.GetBytes(xml)), CancellationToken.None);

        var only = Assert.Single(days!);
        Assert.Equal(new DateOnly(2026, 7, 17), only.Day);
        Assert.Equal(2, only.PerEur.Count);
    }

    [Fact]
    public async Task A_cut_off_or_empty_file_reads_as_nothing_and_never_throws()
    {
        var cut = History[..(History.Length / 2)];
        Assert.Null(await EcbFeed.ParseAsync(new MemoryStream(Encoding.UTF8.GetBytes(cut)), CancellationToken.None));
        Assert.Null(await EcbFeed.ParseAsync(new MemoryStream(Encoding.UTF8.GetBytes(Envelope(""))), CancellationToken.None));
        Assert.Null(await EcbFeed.ParseAsync(new MemoryStream(Encoding.UTF8.GetBytes("<html>busy</html>")), CancellationToken.None));
    }

    [Fact]
    public async Task Writing_the_same_file_twice_writes_nothing_new()
    {
        await using var db = NewDb();
        var first = await RateWriter.UpsertAsync(db, Parse(History), Fetched, CancellationToken.None);
        var second = await RateWriter.UpsertAsync(db, Parse(History), Fetched.AddDays(1), CancellationToken.None);

        Assert.Equal(9, first);
        Assert.Equal(0, second);
        Assert.Equal(9, await db.ExchangeRates.CountAsync());
        Assert.All(await db.ExchangeRates.ToListAsync(), r => Assert.Equal(Fetched, r.FetchedAt));
    }

    [Fact]
    public async Task A_figure_the_ecb_corrected_is_written_again()
    {
        await using var db = await FilledAsync();
        var corrected = Parse(Envelope("""<Cube time="2026-07-22"><Cube currency="USD" rate="1.0851"/></Cube>"""));

        Assert.Equal(1, await RateWriter.UpsertAsync(db, corrected, Fetched.AddDays(1), CancellationToken.None));
        Assert.Equal(1.0851m, (await RateBook.OnAsync(db, new DateOnly(2026, 7, 22), CancellationToken.None))!.PerEur["USD"]);
    }

    [Fact]
    public async Task A_weekend_day_reads_the_friday_before()
    {
        await using var db = await FilledAsync();

        var sunday = await RateBook.OnAsync(db, new DateOnly(2026, 7, 19), CancellationToken.None);

        Assert.Equal(new DateOnly(2026, 7, 17), sunday!.Date);
        Assert.Equal(1.0800m, sunday.PerEur["USD"]);
        Assert.False(sunday.PerEur.ContainsKey("JPY"));
    }

    [Fact]
    public async Task A_currency_the_ecb_stopped_answers_for_seven_days_and_then_never()
    {
        await using var db = await FilledAsync();

        var seventh = await RateBook.OnAsync(db, new DateOnly(2026, 7, 17), CancellationToken.None);
        var eighth = await RateBook.OnAsync(db, new DateOnly(2026, 7, 18), CancellationToken.None);

        Assert.Equal(95.1234m, seventh!.PerEur["RUB"]);
        Assert.False(eighth!.PerEur.ContainsKey("RUB"));
        Assert.Null(await RateBook.OnAsync(db, new DateOnly(2024, 3, 9), CancellationToken.None));
        Assert.Null(await RateBook.OnAsync(db, new DateOnly(1998, 1, 1), CancellationToken.None));
    }

    [Fact]
    public async Task A_range_starts_with_the_fixing_that_answers_its_first_day()
    {
        await using var db = await FilledAsync();

        var fromSunday = await RateBook.RangeAsync(db, new DateOnly(2026, 7, 19), new DateOnly(2026, 7, 31), UsdTry, CancellationToken.None);
        var fromFriday = await RateBook.RangeAsync(db, new DateOnly(2026, 7, 17), new DateOnly(2026, 7, 31), UsdTry, CancellationToken.None);
        var fromMonth = await RateBook.RangeAsync(db, new DateOnly(2026, 6, 1), new DateOnly(2026, 7, 18), UsdTry, CancellationToken.None);

        Assert.Equal([new DateOnly(2026, 7, 17), new DateOnly(2026, 7, 22)], fromSunday.Select(d => d.Date));
        Assert.Equal([new DateOnly(2026, 7, 17), new DateOnly(2026, 7, 22)], fromFriday.Select(d => d.Date));
        Assert.Equal([new DateOnly(2026, 7, 10), new DateOnly(2026, 7, 17)], fromMonth.Select(d => d.Date));
    }

    [Fact]
    public async Task A_range_leaves_out_what_the_ecb_does_not_publish_and_an_edge_older_than_seven_days()
    {
        await using var db = await FilledAsync();

        var unpublished = await RateBook.RangeAsync(db, new DateOnly(2026, 7, 22), new DateOnly(2026, 7, 22), UsdUnpublished, CancellationToken.None);
        var stopped = await RateBook.RangeAsync(db, new DateOnly(2026, 7, 18), new DateOnly(2026, 7, 31), Rub, CancellationToken.None);

        var day = Assert.Single(unpublished);
        Assert.Equal(["USD"], day.PerEur.Keys);
        Assert.Empty(stopped);
    }

    [Fact]
    public async Task A_cross_rate_goes_through_the_euro_in_decimals()
    {
        await using var db = await FilledAsync();
        var day = (await RateBook.OnAsync(db, new DateOnly(2026, 7, 22), CancellationToken.None))!;

        Assert.Equal(37.5012m / 1.0850m, RateBook.Cross(day.PerEur, "USD", "TRY"));
        Assert.Equal(1.0850m, RateBook.Cross(day.PerEur, "EUR", "USD"));
        Assert.Equal(1m / 1.0850m, RateBook.Cross(day.PerEur, "USD", "EUR"));
        Assert.Equal(1m, RateBook.Cross(day.PerEur, "JPY", "JPY"));
        Assert.Null(RateBook.Cross(day.PerEur, "USD", "RUB"));
    }

    [Fact]
    public void A_figure_reads_as_text_without_the_columns_padding()
    {
        Assert.Equal("1.0523", RateBook.Text(1.0523000000m));
        Assert.Equal("162.45", RateBook.Text(162.4500000000m));
        Assert.Equal("17283.7312", RateBook.Text(17283.7312m));
        Assert.Equal("0.0000012345", RateBook.Text(0.0000012345m));
    }
}
