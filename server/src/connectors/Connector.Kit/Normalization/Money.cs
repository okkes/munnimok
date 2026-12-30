using System.Globalization;
using System.Text.Json.Serialization;
using Connector.Kit.Errors;

namespace Connector.Kit.Normalization;

// minor units plus an ISO-4217 code; never a float, never a decimal that went through a locale
public readonly record struct Money
{
    // an amount built in code is in its currency's own minor units, so it states their decimals where they are not two
    public Money(long value, string currency)
        : this(value, currency, DecimalsOffTwo(currency))
    {
    }

    // read back as written: an older agent's value counts hundredths in every currency and carries no mark, and inferring
    // one here would make the api take those hundredths for yen
    [JsonConstructor]
    public Money(long value, string currency, int? minorUnits)
    {
        Value = value;
        Currency = currency;
        MinorUnits = minorUnits;
    }

    /// <summary>Minor units. Negative means money left the account.</summary>
    public long Value { get; init; }

    /// <summary>ISO-4217, uppercase.</summary>
    public string Currency { get; init; }

    /// <summary>
    /// The decimals <see cref="Value"/> was scaled by, stated only when the currency has other than two (JPY 0, KWD 3).
    /// Absent on a value from an agent that scaled every currency by a hundred.
    /// </summary>
    [JsonPropertyName("minor_units")]
    public int? MinorUnits { get; init; }

    public static Money Eur(long minorUnits) => new(minorUnits, "EUR");

    public static Money Zero(string currency = "EUR") => new(0, currency);

    public Money Negated() => this with { Value = -Value };

    public Money Abs() => Value < 0 ? Negated() : this;

    private static int? DecimalsOffTwo(string? currency) =>
        CurrencyMinorUnits.Of(currency) is var digits && digits != 2 ? digits : null;

    public static Money operator +(Money a, Money b)
    {
        EnsureSameCurrency(a, b);
        return a with { Value = a.Value + b.Value };
    }

    public static Money operator -(Money a, Money b)
    {
        EnsureSameCurrency(a, b);
        return a with { Value = a.Value - b.Value };
    }

    private static void EnsureSameCurrency(Money a, Money b)
    {
        if (!string.Equals(a.Currency, b.Currency, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException($"currency mismatch: {a.Currency} vs {b.Currency}");
        }
    }

    public override string ToString() =>
        string.Create(
            CultureInfo.InvariantCulture,
            $"{CurrencyMinorUnits.ToMajor(Value, Currency).ToString("F" + CurrencyMinorUnits.Of(Currency), CultureInfo.InvariantCulture)} {Currency}");
}

// no "guess it" option: a wrong guess corrupts money silently, so each adapter declares the unit per field and the
// result is checked against a stated total (Reconciliation)
public enum MoneyUnit
{
    /// <summary>Already minor units: <c>1234</c> is 12.34.</summary>
    Minor,

    /// <summary>Major units with a fractional part: <c>12.34</c>; scaled by the currency's ISO 4217 minor unit.</summary>
    MajorDecimal,

    /// <summary>Major units as a string, possibly with a comma separator: <c>"12,34"</c>.</summary>
    MajorString,
}

// which mark is the decimal point is the source's convention, stated by the adapter: the same "1.299" is 1299 on a Dutch
// page and 1.299 on an English one, and no parser can tell from the digits alone
public enum MoneyFormat
{
    /// <summary>No format stated: either mark may be the decimal point, and a value that reads two ways ("1.234") is refused.</summary>
    Unstated,

    /// <summary>Machine-readable (JSON, XML, ISO 20022, open-banking APIs): '.' is the decimal point, no grouping.</summary>
    Machine,

    /// <summary>Dutch and Turkish pages: ',' is the decimal point, '.' groups thousands ("1.299" is 1299, "12,5" is 12.50).</summary>
    DecimalComma,

    /// <summary>English pages: '.' is the decimal point, ',' groups thousands ("1,299" is 1299).</summary>
    DecimalPoint,
}

public static class MoneyParser
{
    private static readonly string[] DecimalWords = ["zero", "one", "two", "three", "four"];

    // no currency named is a two-decimal one: every source read today states EUR-like amounts.
    // A number too large to be an amount is the payload's fault: as an overflow the job would retry it for ever
    public static long ToMinor(decimal raw, MoneyUnit unit, string? currency = null, string field = "amount")
    {
        try
        {
            return unit switch
            {
                MoneyUnit.Minor => checked((long)decimal.Truncate(raw)),
                MoneyUnit.MajorDecimal or MoneyUnit.MajorString => CurrencyMinorUnits.ToMinor(raw, currency),
                _ => throw new ArgumentOutOfRangeException(nameof(unit), unit, null),
            };
        }
        catch (OverflowException)
        {
            throw ConnectorException.ProviderChanged($"{field}: a money value under {unit} is too large to be an amount");
        }
    }

    // a stated format is read by its own rules only; with none, a lone separator followed by exactly three digits is refused,
    // never guessed. A third decimal is refused unless the caller reads a price per kilo or litre (allowSubCent)
    public static long ToMinor(
        string? raw,
        MoneyUnit unit,
        string field = "amount",
        MoneyFormat format = MoneyFormat.Unstated,
        bool allowSubCent = false,
        string? currency = null)
    {
        var parsed = Parse(raw, unit, field, format);

        if (unit != MoneyUnit.Minor && !allowSubCent && HasSubCent(parsed, currency))
        {
            throw ConnectorException.ProviderChanged(
                $"{field}: a money value of {raw!.Length} character(s) under {unit} has more than {DecimalWords[CurrencyMinorUnits.Of(currency)]} decimals");
        }

        return ToMinor(parsed, unit, currency, field);
    }

    /// <summary>A price per unit in major units where it is finer than the currency's minor unit
    /// (<see cref="ReceiptItem.UnitPriceExact"/>); null where the minor units hold it whole.</summary>
    public static string? Finer(decimal raw, MoneyUnit unit, string? currency) =>
        ExactPrice.Finer(unit == MoneyUnit.Minor ? raw / CurrencyMinorUnits.Factor(currency) : raw, currency);

    /// <summary>The same of a price sent as text, read by its format's own rules; one that does not read has none.</summary>
    public static string? Finer(string? raw, MoneyUnit unit, MoneyFormat format, string? currency)
    {
        try
        {
            return Finer(Parse(raw, unit, "unit price", format), unit, currency);
        }
        catch (ConnectorException error) when (error.Code == ErrorCode.ProviderChanged)
        {
            return null;
        }
    }

    private static decimal Parse(string? raw, MoneyUnit unit, string field, MoneyFormat format)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            throw ConnectorException.ProviderChanged($"{field}: empty money value");
        }

        var cleaned = raw.Trim().Replace("\u00A0", string.Empty, StringComparison.Ordinal)
            .Replace(" ", string.Empty, StringComparison.Ordinal)
            .Replace("€", string.Empty, StringComparison.Ordinal);

        // "463,-" and "463.-" mean 463, no cents; the hyphen becomes "00", not deleted: deleting turns "1.234,-" into "1.234",
        // where the dot becomes a decimal point and 1234 euros reads as 1.23
        if (cleaned.EndsWith(",-", StringComparison.Ordinal)
            || cleaned.EndsWith(".-", StringComparison.Ordinal))
        {
            cleaned = string.Concat(cleaned.AsSpan(0, cleaned.Length - 1), "00");
        }

        var invariant = format switch
        {
            MoneyFormat.Unstated => Inferred(cleaned),
            MoneyFormat.Machine => cleaned.Contains(',', StringComparison.Ordinal) ? null : cleaned,
            MoneyFormat.DecimalComma => Grouped(cleaned, decimalMark: ',', groupMark: '.'),
            MoneyFormat.DecimalPoint => Grouped(cleaned, decimalMark: '.', groupMark: ','),
            _ => throw new ArgumentOutOfRangeException(nameof(format), format, null),
        };

        // a leading sign stays (a refund is "-5,00"); a trailing one is refused: AllowTrailingSign read "463,-" as negative 463
        const NumberStyles Money =
            NumberStyles.AllowLeadingWhite | NumberStyles.AllowTrailingWhite
            | NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint;

        if (invariant is null || !decimal.TryParse(invariant, Money, CultureInfo.InvariantCulture, out var parsed))
        {
            // the shape, not the figure: adapters interpolate exception detail into notes that are logged, stored on the job row
            // and returned to the caller, so it must not carry an amount out of somebody's bank
            throw ConnectorException.ProviderChanged(
                $"{field}: cannot parse a money value of {raw.Length} character(s) under {unit}");
        }

        return parsed;
    }

    // a number past what a decimal holds once scaled has no cents to judge: the size check that follows refuses it
    private static bool HasSubCent(decimal parsed, string? currency)
    {
        try
        {
            var scaled = parsed * CurrencyMinorUnits.Factor(currency);
            return decimal.Truncate(scaled) != scaled;
        }
        catch (OverflowException)
        {
            return false;
        }
    }

    // both marks: the last one is the decimal point. One mark once: the decimal point, unless exactly three digits follow,
    // which is as likely a thousands group ("1.234", "2,000") and so is refused
    private static string? Inferred(string cleaned)
    {
        var lastDot = cleaned.LastIndexOf('.');
        var lastComma = cleaned.LastIndexOf(',');

        if (lastDot >= 0 && lastComma >= 0)
        {
            return lastComma > lastDot
                ? Grouped(cleaned, decimalMark: ',', groupMark: '.')
                : Grouped(cleaned, decimalMark: '.', groupMark: ',');
        }

        var mark = Math.Max(lastDot, lastComma);
        if (mark < 0) return cleaned;
        if (cleaned.IndexOf(cleaned[mark], StringComparison.Ordinal) != mark) return null;
        if (cleaned.Length - mark - 1 == 3) return null;

        return cleaned.Replace(',', '.');
    }

    // groups are exactly three digits after a first group of one to three: "1.2,34" is not a number in any format
    private static string? Grouped(string cleaned, char decimalMark, char groupMark)
    {
        var point = cleaned.IndexOf(decimalMark, StringComparison.Ordinal);
        if (point >= 0 && cleaned.IndexOf(decimalMark, point + 1) >= 0) return null;

        var whole = point >= 0 ? cleaned[..point] : cleaned;
        var fraction = point >= 0 ? cleaned[(point + 1)..] : null;
        if (fraction is not null && fraction.Contains(groupMark, StringComparison.Ordinal)) return null;

        if (whole.Contains(groupMark, StringComparison.Ordinal))
        {
            var digits = whole.TrimStart('-', '+');
            var groups = digits.Split(groupMark);
            if (groups[0].Length is < 1 or > 3 || groups.Skip(1).Any(g => g.Length != 3)) return null;
            whole = whole.Replace(groupMark.ToString(), string.Empty, StringComparison.Ordinal);
        }

        return fraction is null ? whole : $"{whole}.{fraction}";
    }
}
