using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Munni.Api.Migrations
{
    /// <inheritdoc />
    public partial class BankFetchDays : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "BankFetchDays",
                columns: table => new
                {
                    Provider = table.Column<string>(type: "text", nullable: false),
                    AccountRef = table.Column<string>(type: "text", nullable: false),
                    Day = table.Column<DateOnly>(type: "date", nullable: false),
                    Count = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BankFetchDays", x => new { x.Provider, x.AccountRef, x.Day });
                });

            migrationBuilder.CreateIndex(
                name: "IX_BankFetchDays_Day",
                table: "BankFetchDays",
                column: "Day");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "BankFetchDays");
        }
    }
}
