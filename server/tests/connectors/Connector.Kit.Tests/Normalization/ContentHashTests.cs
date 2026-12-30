using Connector.Kit.Normalization;
using Xunit;

namespace Connector.Kit.Tests;

// stable on ignored fields, moving on meaningful ones: that makes re-fetch overlap free, so adapters can widen their window
// for late-settling rows without duplicating them
public sealed class ContentHashTests
{
    private static Transaction Tx() => Make.Tx("t-1", -4_231, resultingBalance: 10_000) with
    {
        Description = "Betaalautomaat 19-07-2026 17:42",
        Counterparty = new Counterparty { Name = "JUMBO 1234 UTRECHT", Iban = "NL91INGB0417164300" },
        ValueAt = new DateOnly(2026, 7, 19),
        Kind = TransactionKind.CardPayment,
    };

    [Theory]
    [InlineData("transaction")]
    [InlineData("receipt")]
    [InlineData("account")]
    public void Has_the_documented_shape(string kind)
    {
        var hash = kind switch
        {
            "transaction" => ContentHash.Of(Tx()),
            "receipt" => ContentHash.Of(Make.Rcp(1_000, Make.Item("Kaas", 1_000))),
            _ => ContentHash.Of(Make.Acc("NL91INGB0417164300", balance: 1_250_045)),
        };

        Assert.Matches("^sha256:[0-9a-f]{64}$", hash);
    }

    [Fact]
    public void Is_deterministic_across_calls()
    {
        Assert.Equal(ContentHash.Of(Tx()), ContentHash.Of(Tx()));
        Assert.Equal(
            ContentHash.Of(Make.Rcp(1_000, Make.Item("Kaas", 1_000))),
            ContentHash.Of(Make.Rcp(1_000, Make.Item("Kaas", 1_000))));
    }

    [Fact]
    public void Ignores_the_fields_that_are_not_the_content()
    {
        var baseline = ContentHash.Of(Tx());

        // id, value date, classification and running balance move without the transaction changing.
        // hashing them churns every re-fetch and defeats dedupe
        Assert.Equal(baseline, ContentHash.Of(Tx() with { Id = Ids.New(Ids.Transaction) }));
        Assert.Equal(baseline, ContentHash.Of(Tx() with { ValueAt = new DateOnly(2026, 8, 1) }));
        Assert.Equal(baseline, ContentHash.Of(Tx() with { ValueAt = null }));
        Assert.Equal(baseline, ContentHash.Of(Tx() with { Kind = TransactionKind.Transfer }));
        Assert.Equal(baseline, ContentHash.Of(Tx() with { ResultingBalance = null }));
        Assert.Equal(baseline, ContentHash.Of(Tx() with { ContentHash = "sha256:whatever" }));
    }

    // pinned before amounts were scaled by their currency: a euro record keeps its hash, so nothing is written twice
    [Fact]
    public void A_euro_transaction_hashes_as_it_did_before_amounts_were_scaled_by_their_currency()
    {
        Assert.Equal("sha256:1526d51f9edcc39e725e8a9cdcb93eec12ae2c24fb3b0c6248d63cf4da0653f0", ContentHash.Of(Tx()));
    }

    [Fact]
    public void Changes_when_the_amount_changes()
    {
        Assert.NotEqual(ContentHash.Of(Tx()), ContentHash.Of(Tx() with { Amount = Money.Eur(-4_232) }));
    }

    [Fact]
    public void Changes_when_the_currency_changes()
    {
        // -4231 EUR and -4231 USD are different facts; equal hashes would dedupe one away
        Assert.NotEqual(ContentHash.Of(Tx()), ContentHash.Of(Tx() with { Amount = new Money(-4_231, "USD") }));
    }

    [Theory]
    [InlineData("external")]
    [InlineData("account")]
    [InlineData("booked")]
    [InlineData("description")]
    [InlineData("counterparty-name")]
    [InlineData("counterparty-iban")]
    public void Changes_when_a_meaningful_value_changes(string field)
    {
        var changed = field switch
        {
            "external" => Tx() with { ExternalId = "t-2" },
            "account" => Tx() with { AccountId = "acc_other" },
            "booked" => Tx() with { BookedAt = new DateOnly(2026, 7, 20) },
            "description" => Tx() with { Description = "Betaalautomaat 19-07-2026 17:43" },
            "counterparty-name" => Tx() with
            {
                Counterparty = Tx().Counterparty! with { Name = "JUMBO 5678 AMSTERDAM" },
            },
            _ => Tx() with { Counterparty = Tx().Counterparty! with { Iban = "NL04ABNA0000056789" } },
        };

        Assert.NotEqual(ContentHash.Of(Tx()), ContentHash.Of(changed));
    }

    [Fact]
    public void Field_boundaries_cannot_be_rearranged_into_a_collision()
    {
        var ab_c = Make.Tx("ab", 100) with { AccountId = "c" };
        var a_bc = Make.Tx("a", 100) with { AccountId = "bc" };

        Assert.NotEqual(ContentHash.Of(ab_c), ContentHash.Of(a_bc));
    }

    [Fact]
    public void A_separator_inside_a_value_cannot_forge_a_field_boundary()
    {
        // a separator alone fails: "ab<sep>c"+sep+"d" and "ab"+sep+"c<sep>d" are identical bytes.
        // only the length prefix separates them
        // numeric escape, as the kit writes it: an invisible control character in source cannot be reviewed
        const char separator = (char)0x1F;

        var left = Make.Tx($"ab{separator}c", 100) with { AccountId = "d" };
        var right = Make.Tx("ab", 100) with { AccountId = $"c{separator}d" };

        Assert.NotEqual(ContentHash.Of(left), ContentHash.Of(right));
    }

    [Fact]
    public void A_receipt_hash_moves_when_a_detail_fetch_fills_in_its_items()
    {
        var summary = Make.Rcp(1_000);
        var detailed = Make.Rcp(1_000, Make.Item("Kaas", 1_000));

        // summary and detailed record are different content, so the second fetch must not be deduped away
        Assert.NotEqual(ContentHash.Of(summary), ContentHash.Of(detailed));
    }

    [Fact]
    public void A_receipt_hash_moves_when_an_item_changes()
    {
        var baseline = ContentHash.Of(Make.Rcp(1_000, Make.Item("Kaas", 1_000)));

        Assert.NotEqual(baseline, ContentHash.Of(Make.Rcp(1_000, Make.Item("Melk", 1_000))));
        Assert.NotEqual(baseline, ContentHash.Of(Make.Rcp(1_000, Make.Item("Kaas", 999))));
        Assert.NotEqual(
            baseline,
            ContentHash.Of(Make.Rcp(1_000, Make.Item("Kaas", 1_000) with { Quantity = 2m })));
    }

    // pinned from before lines could name a product: the api derives its op id from the hash, so an older agent's
    // receipt that hashed differently would be written again for every person
    [Fact]
    public void A_receipt_whose_lines_name_no_product_and_no_unit_hashes_as_it_always_did()
    {
        var receipt = Make.Rcp(1_000, Make.Item("Kaas", 600), Make.Item("Melk", 400) with { Quantity = 2m });

        Assert.Equal(
            "sha256:305bba739afaad144cbd884b4c06d1a5ed2882fffc6b87ff9a9d5d075a7d26a0", ContentHash.Of(receipt));
    }

    // a figure that becomes known, or turns from worked out to stated, is new content from the shop
    [Theory]
    [InlineData("total-missing")]
    [InlineData("total-worked-out")]
    [InlineData("line-missing")]
    [InlineData("line-worked-out")]
    public void A_receipt_hash_moves_when_a_figure_is_stated_worked_out_or_missing(string change)
    {
        var stated = Make.Rcp(1_000, Make.Item("Kaas", 600), Make.Item("Melk", 400));

        var changed = change switch
        {
            "total-missing" => stated with { Total = null, Currency = "EUR" },
            "total-worked-out" => stated with { TotalIsDerived = true },
            "line-missing" => Make.Rcp(1_000, Make.Item("Kaas", 600), Make.Item("Melk", 400) with { Total = null }),
            _ => Make.Rcp(1_000, Make.Item("Kaas", 600), Make.Item("Melk", 400) with { TotalIsDerived = true }),
        };

        Assert.NotEqual(ContentHash.Of(stated), ContentHash.Of(changed));
    }

    // an order that is paid, called off or paid back is new content from the shop although no line or figure moved
    [Theory]
    [InlineData(ReceiptOrderStates.Pending)]
    [InlineData(ReceiptOrderStates.Cancelled)]
    [InlineData(ReceiptOrderStates.Refunded)]
    [InlineData(ReceiptOrderStates.Unknown)]
    public void A_receipt_hash_moves_with_the_state_of_its_order(string state)
    {
        var completed = Make.Rcp(1_000, Make.Item("Kaas", 1_000));
        var hashes = ReceiptOrderStates.All.Select(one => ContentHash.Of(completed with { OrderState = one })).ToList();

        Assert.NotEqual(ContentHash.Of(completed), ContentHash.Of(completed with { OrderState = state }));
        Assert.Equal(ReceiptOrderStates.All.Count, hashes.Distinct(StringComparer.Ordinal).Count());
    }

    // absent and confirmed say the same: a shop that starts to state it does not have every old receipt written again
    [Fact]
    public void A_confirmed_order_hashes_as_a_receipt_without_a_state()
    {
        var receipt = Make.Rcp(1_000, Make.Item("Kaas", 1_000));

        Assert.Equal(ContentHash.Of(receipt), ContentHash.Of(receipt with { OrderState = ReceiptOrderStates.Confirmed }));
    }

    // a missing price is not a price of nothing: the two must never pass for each other
    [Fact]
    public void A_line_without_a_price_does_not_hash_as_a_line_of_zero()
    {
        var zero = Make.Rcp(600, Make.Item("Kaas", 600), Make.Item("Tas", 0));
        var missing = Make.Rcp(600, Make.Item("Kaas", 600), Make.Item("Tas", 0) with { Total = null });

        Assert.NotEqual(ContentHash.Of(zero), ContentHash.Of(missing));
    }

    // the api writes a re-fetched receipt again only under a new hash: a line that learned its product must move it
    [Theory]
    [InlineData("product")]
    [InlineData("other-product")]
    [InlineData("unit")]
    [InlineData("both")]
    public void A_receipt_hash_moves_when_a_line_names_its_product_or_its_unit(string change)
    {
        var plain = Make.Item("Bananen", 239);
        var named = plain with { ProductId = "p-1001" };
        var receipt = Make.Rcp(239, named);

        var changed = change switch
        {
            "product" => Make.Rcp(239, plain),
            "other-product" => Make.Rcp(239, plain with { ProductId = "p-1002" }),
            "unit" => Make.Rcp(239, named with { QuantityUnit = QuantityUnits.Kilogram }),
            _ => Make.Rcp(239, plain with { QuantityUnit = QuantityUnits.Kilogram }),
        };

        Assert.NotEqual(ContentHash.Of(receipt), ContentHash.Of(changed));
    }

    // a corrected discount, a stated unit price or a line moved to another kind is new content from the shop
    [Theory]
    [InlineData("discount")]
    [InlineData("other-discount")]
    [InlineData("discount-label")]
    [InlineData("unit-price")]
    [InlineData("other-unit-price")]
    [InlineData("kind")]
    public void A_receipt_hash_moves_when_a_line_s_discount_unit_price_or_kind_moves(string change)
    {
        var line = Make.Item("Koffie", 450, discountMinorUnits: -50) with { UnitPrice = Money.Eur(500) };
        var receipt = Make.Rcp(450, line);

        var changed = change switch
        {
            "discount" => Make.Rcp(450, line with { Discount = null }),
            "other-discount" => Make.Rcp(450, line with { Discount = new ReceiptDiscount { Amount = Money.Eur(-75) } }),
            "discount-label" => Make.Rcp(450, line with { Discount = line.Discount! with { Label = "2e halve prijs" } }),
            "unit-price" => Make.Rcp(450, line with { UnitPrice = null }),
            "other-unit-price" => Make.Rcp(450, line with { UnitPrice = Money.Eur(450) }),
            _ => Make.Rcp(450, line with { Kind = ReceiptLineKind.Deposit }),
        };

        Assert.NotEqual(ContentHash.Of(receipt), ContentHash.Of(changed));
    }

    // the exact price came later than the receipts: one fetched again with it is the receipt that is already there
    [Fact]
    public void An_exact_unit_price_and_what_is_worked_out_from_it_leave_a_receipt_s_hash_alone()
    {
        var fuel = Make.Item("Euro 95", 7_670) with { Quantity = 41.237m, UnitPrice = Money.Eur(186) };
        var stated = Make.Rcp(7_670, fuel);
        Assert.Equal(ContentHash.Of(stated), ContentHash.Of(Make.Rcp(7_670, fuel with { UnitPriceExact = "1.859" })));

        // the shop stated no line total and none for the receipt: both were worked out, then on the rounded price
        var before = Make.Rcp(8_000, fuel with { TotalIsDerived = true }, Make.Item("Koffie", 330)) with { TotalIsDerived = true };
        var after = Make.Rcp(7_996, fuel with { TotalIsDerived = true, UnitPriceExact = "1.859", Total = Money.Eur(7_666) }, Make.Item("Koffie", 330))
            with { TotalIsDerived = true };
        Assert.Equal(ContentHash.Of(before), ContentHash.Of(after));

        // a total the shop itself changed is still new content
        Assert.NotEqual(ContentHash.Of(stated), ContentHash.Of(Make.Rcp(7_666, fuel with { UnitPriceExact = "1.859", Total = Money.Eur(7_666) })));
    }

    [Fact]
    public void A_discount_cannot_pass_for_a_unit_price()
    {
        var discounted = Make.Rcp(450, Make.Item("Koffie", 450) with { Discount = new ReceiptDiscount { Amount = Money.Eur(500) } });
        var priced = Make.Rcp(450, Make.Item("Koffie", 450) with { UnitPrice = Money.Eur(500) });

        Assert.NotEqual(ContentHash.Of(discounted), ContentHash.Of(priced));
    }

    [Fact]
    public void A_product_id_cannot_pass_for_the_next_line_s_name()
    {
        var named = Make.Rcp(1_000, Make.Item("Kaas", 600) with { ProductId = "Melk" }, Make.Item("Brood", 400));
        var renamed = Make.Rcp(1_000, Make.Item("Kaas", 600), Make.Item("Brood", 400) with { ProductId = "Melk" });

        Assert.NotEqual(ContentHash.Of(named), ContentHash.Of(renamed));
    }

    [Fact]
    public void A_receipt_hash_moves_when_items_are_reordered()
    {
        // item order is content
        var one = Make.Rcp(1_000, Make.Item("A", 400), Make.Item("B", 600));
        var other = Make.Rcp(1_000, Make.Item("B", 600), Make.Item("A", 400));

        Assert.NotEqual(ContentHash.Of(one), ContentHash.Of(other));
    }

    [Fact]
    public void A_receipt_hash_is_offset_independent()
    {
        // the same instant as +02:00 or UTC is one purchase; a provider switching representation must not re-emit everything
        var local = Make.Rcp(1_000, Make.Item("Kaas", 1_000));
        var utc = local with { PurchasedAt = local.PurchasedAt.ToUniversalTime() };

        Assert.NotEqual(local.PurchasedAt.Offset, utc.PurchasedAt.Offset);
        Assert.Equal(ContentHash.Of(local), ContentHash.Of(utc));
    }

    [Fact]
    public void A_receipt_hash_moves_when_the_purchase_instant_moves()
    {
        var baseline = Make.Rcp(1_000, Make.Item("Kaas", 1_000));

        Assert.NotEqual(
            ContentHash.Of(baseline),
            ContentHash.Of(baseline with { PurchasedAt = baseline.PurchasedAt.AddMinutes(1) }));
    }

    [Fact]
    public void An_account_hash_ignores_the_balance_timestamp()
    {
        var account = Make.Acc("NL91INGB0417164300", balance: 1_250_045);
        var later = account with
        {
            Balance = account.Balance! with { AsOf = TestTime.Anchor.AddHours(6) },
        };

        // as_of moves on every fetch; hashing it would make every account row look new forever
        Assert.Equal(ContentHash.Of(account), ContentHash.Of(later));
    }

    [Fact]
    public void An_account_hash_moves_when_the_balance_or_type_moves()
    {
        var account = Make.Acc("NL91INGB0417164300", balance: 1_250_045);

        Assert.NotEqual(
            ContentHash.Of(account),
            ContentHash.Of(account with { Balance = account.Balance! with { Amount = Money.Eur(1_250_046) } }));
        Assert.NotEqual(ContentHash.Of(account), ContentHash.Of(account with { Type = AccountType.Current }));
        Assert.NotEqual(ContentHash.Of(account), ContentHash.Of(account with { DisplayName = "Renamed" }));
        Assert.NotEqual(ContentHash.Of(account), ContentHash.Of(account with { Iban = "NL04ABNA0000056789" }));
        Assert.NotEqual(ContentHash.Of(account), ContentHash.Of(account with { Currency = "USD" }));
        Assert.NotEqual(ContentHash.Of(account), ContentHash.Of(account with { Balance = null }));
    }

    [Fact]
    public void An_account_hash_moves_with_the_terms_of_its_loan()
    {
        var account = Make.Acc("NL91INGB0417164300", balance: 1_250_045);
        var terms = new LoanTerms
        {
            InterestRate = 7.40m,
            OriginalAmount = Money.Eur(500_000),
            MonthlyAmount = Money.Eur(12_345),
            NextPaymentDue = new DateOnly(2026, 10, 24),
        };
        var loan = account with { Loan = terms };

        Assert.NotEqual(ContentHash.Of(account), ContentHash.Of(loan));
        Assert.Equal(ContentHash.Of(loan), ContentHash.Of(account with { Loan = terms with { InterestRate = 7.4m } }));
        Assert.NotEqual(ContentHash.Of(loan), ContentHash.Of(account with { Loan = terms with { InterestRate = 7.5m } }));
        Assert.NotEqual(ContentHash.Of(loan), ContentHash.Of(account with { Loan = terms with { OriginalAmount = null } }));
        Assert.NotEqual(ContentHash.Of(loan), ContentHash.Of(account with { Loan = terms with { MonthlyAmount = Money.Eur(12_346) } }));
        Assert.NotEqual(ContentHash.Of(loan), ContentHash.Of(account with { Loan = terms with { NextPaymentDue = new DateOnly(2026, 11, 24) } }));
    }

    [Fact]
    public void Rejects_a_null_record_rather_than_hashing_nothing()
    {
        Assert.Throws<ArgumentNullException>(() => ContentHash.Of((Transaction)null!));
        Assert.Throws<ArgumentNullException>(() => ContentHash.Of((Receipt)null!));
        Assert.Throws<ArgumentNullException>(() => ContentHash.Of((Account)null!));
    }

    [Fact]
    public void An_absent_optional_reads_the_same_as_an_empty_one()
    {
        // providers differ on null vs "" for a counterparty; switching between them is not a changed fact
        var absent = Tx() with { Counterparty = null, Description = null };
        var empty = Tx() with
        {
            Counterparty = new Counterparty { Name = null, Iban = null },
            Description = string.Empty,
        };

        Assert.Equal(ContentHash.Of(absent), ContentHash.Of(empty));
    }

    // a unit test, not via the DUO reader: there the date is read from history, so changing it also changes a history entry
    // and the hash moves for that reason; dropping the date from the hash would break nothing there
    [Fact]
    public void A_student_debt_recalculated_to_a_new_date_hashes_differently()
    {
        var july = Debt(new DateOnly(2026, 7, 1));
        var august = Debt(new DateOnly(2026, 8, 1));

        Assert.Equal(july.Total, august.Total);
        Assert.NotEqual(ContentHash.Of(july), ContentHash.Of(august));
    }

    [Fact]
    public void A_student_debt_with_no_stated_date_still_hashes()
    {
        Assert.StartsWith("sha256:", ContentHash.Of(Debt(null)), StringComparison.Ordinal);
    }

    private static StudentDebt Debt(DateOnly? asOf) => new()
    {
        Id = "x",
        ExternalId = "student-debt",
        Total = Money.Eur(1_243_477),
        TotalIsDerived = true,
        Phase = StudentDebtPhase.Repaying,
        AsOf = asOf,
    };
}
