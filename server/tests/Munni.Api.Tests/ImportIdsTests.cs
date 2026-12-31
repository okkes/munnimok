using System.Text.Json;
using Munni.Api.Accounts;

namespace Munni.Api.Tests;

public class ImportIdsTests
{
    [Fact]
    public void MatchesJsUuidV5Exactly()
    {
        // reference values computed with the JS `uuid` package and the same
        // namespace — cross-source dedupe depends on byte-exact equality
        Assert.Equal("7fd11b1d-fe03-5861-b867-cc94677242a0", ImportIds.AccountId("NL69INGB0123456789"));
        Assert.Equal("897f58a0-87b1-58b3-b18a-1c4ce075f18f", ImportIds.TransactionId("NL69INGB0123456789", "REF-001"));
        Assert.Equal("7a851e04-b799-58c9-8b49-27ca7c6936a7", ImportIds.FeedSpaceId("NL69INGB0123456789"));
        Assert.Equal("6c267a1d-3fe2-58d5-8241-84653d30da87", ImportIds.TxMetaId("space1", "tx1"));
        Assert.Equal("1f2e3617-f88d-5266-aee7-eebe344abdc2", ImportIds.AccountLinkId("space1", "feed1"));
        Assert.Equal("c5e692be-6201-58ab-b63a-c0d23e166705", ImportIds.BankAccountId("NL69INGB0123456789"));
        Assert.Equal("4faaf1af-78d9-564c-8668-75d1c3b7ff72", ImportIds.ImportAccountId("NL69INGB0123456789"));
    }

    // the same values as apps/web/src/domain/feedIds.test.ts
    [Fact]
    public void A_counter_entrys_id_is_the_apps()
    {
        Assert.Equal("b924403a-22ad-55e8-b7a6-be36d37eea86", ImportIds.LegacyMintId("tx-fixture"));
        Assert.Equal("79b0d229-5a3b-5521-a27d-0d6fd2d3c0d1", ImportIds.MintId("tx-fixture", "acct-fixture"));
        Assert.Equal("tx-fixture:part-1", ImportIds.PartMintRef("tx-fixture", "part-1"));
        Assert.Equal("3cf06677-64ad-534b-aefd-219c2ad76ed4", ImportIds.LegacyMintId(ImportIds.PartMintRef("tx-fixture", "part-1")));
        Assert.Equal("c484c23a-5ccf-507f-a929-95d8f7f523c3", ImportIds.MintId(ImportIds.PartMintRef("tx-fixture", "part-1"), "acct-fixture"));
    }

    [Fact]
    public void NormalizesIbanLikeTheClient()
    {
        Assert.Equal(ImportIds.AccountId("nl69 ingb 0123 4567 89"), ImportIds.AccountId("NL69INGB0123456789"));
    }
}

public class KeywordPredictorTests
{
    private sealed record Case(string Text, string Direction, string? CatId);

    private static readonly JsonSerializerOptions CamelCase = new(JsonSerializerDefaults.Web);
    private static readonly List<Case> Cases = Load();

    public static TheoryData<int> CaseNumbers => [.. Enumerable.Range(0, Cases.Count)];

    private static List<Case> Load()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, "fixtures", "keyword-prediction-vectors.json");
            if (!File.Exists(path)) continue;
            using var file = JsonDocument.Parse(File.ReadAllText(path));
            return file.RootElement.GetProperty("cases").Deserialize<List<Case>>(CamelCase)!;
        }
        throw new FileNotFoundException("server/tests/fixtures/keyword-prediction-vectors.json");
    }

    // the same cases as apps/web/src/domain/predictCategory.test.ts
    [Theory]
    [MemberData(nameof(CaseNumbers))]
    public void Answers_the_shared_cases_as_the_app_does(int number)
    {
        var (text, direction, catId) = Cases[number];
        Assert.Equal((text, catId), (text, KeywordPredictor.Predict(text, direction)?.CatId));
    }

    [Fact]
    public void PredictsDutchGroceryDebit()
    {
        var p = KeywordPredictor.Predict("Albert Heijn 1350 AMSTERDAM", "debit");
        Assert.Equal("groceries", p!.CatId);
        Assert.Equal("expense", p.TxType);
    }

    [Fact]
    public void PredictsSalaryOnlyOnCredit()
    {
        Assert.Equal("salary", KeywordPredictor.Predict("SALARIS JUNI", "credit")!.CatId);
        Assert.NotEqual("salary", KeywordPredictor.Predict("SALARIS JUNI", "debit")?.CatId);
    }

    [Fact]
    public void A_text_cut_in_the_middle_of_a_character_is_read_for_what_is_left() =>
        Assert.Equal("transportFuel", KeywordPredictor.Predict("Shell De Lucht \uD83D", "debit")?.CatId);

    [Fact]
    public void ReturnsNullWhenNothingMatches()
    {
        Assert.Null(KeywordPredictor.Predict("xyzzy qwerty", "debit"));
    }
}
