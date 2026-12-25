using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Munni.Api.Migrations
{
    /// <inheritdoc />
    public partial class MinorUnitSplits : Migration
    {
        // ISO 4217's codes without two decimals as they stood when the amounts moved; a migration keeps its own copy, so a
        // later change of the table cannot move these amounts twice
        private const string Digits = """
            ('BIF',0),('CLP',0),('DJF',0),('GNF',0),('ISK',0),('JPY',0),('KMF',0),('KRW',0),('PYG',0),('RWF',0),('UGX',0),
            ('UYI',0),('VND',0),('VUV',0),('XAF',0),('XOF',0),('XPF',0),
            ('BHD',3),('IQD',3),('JOD',3),('KWD',3),('LYD',3),('OMR',3),('TND',3),
            ('CLF',4),('UYW',4)
            """;

        // what a device holds exactly: an amount that would land past it stays as it is, as the synced rows' fold leaves it
        private const string Safe = "9007199254740991";

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // amounts were hundredths of the major unit in every currency; they become the currency's minor units, half away
            // from zero where it has fewer decimals. The shares inside an entry move in MinorUnitFold, once, right after
            migrationBuilder.Sql($"""
                WITH d(code, digits) AS (VALUES {Digits})
                UPDATE "SplitEntries" AS e
                SET "OriginalCents" = round(e."OriginalCents" * power(10::numeric, d.digits - 2))::bigint
                FROM d
                WHERE upper(btrim(e."OriginalCurrency")) = d.code AND e."OriginalCents" IS NOT NULL
                  AND abs(e."OriginalCents"::numeric) <= {Safe} AND abs(round(e."OriginalCents" * power(10::numeric, d.digits - 2))) <= {Safe};
                """);
            migrationBuilder.Sql($"""
                WITH d(code, digits) AS (VALUES {Digits})
                UPDATE "SplitEntries" AS e
                SET "AmountCents" = round(e."AmountCents" * power(10::numeric, d.digits - 2))::bigint
                FROM "Splits" AS s, d
                WHERE s."Id" = e."SplitId" AND upper(btrim(s."Currency")) = d.code
                  AND abs(e."AmountCents"::numeric) <= {Safe} AND abs(round(e."AmountCents" * power(10::numeric, d.digits - 2))) <= {Safe};
                """);
            migrationBuilder.Sql($"""
                WITH d(code, digits) AS (VALUES {Digits})
                UPDATE "SplitPayments" AS p
                SET "AmountCents" = round(p."AmountCents" * power(10::numeric, d.digits - 2))::bigint
                FROM "Splits" AS s, d
                WHERE s."Id" = p."SplitId" AND upper(btrim(s."Currency")) = d.code
                  AND abs(p."AmountCents"::numeric) <= {Safe} AND abs(round(p."AmountCents" * power(10::numeric, d.digits - 2))) <= {Safe};
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // a fraction rounded away has nothing to come back from: the amounts stay in minor units
        }
    }
}
