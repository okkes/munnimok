using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Munni.Api.Migrations
{
    /// <inheritdoc />
    public partial class ReceiptReadOutcomes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ReceiptReadOutcomes",
                columns: table => new
                {
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    ReadId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    Asked = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    ReplyJson = table.Column<string>(type: "text", nullable: false),
                    At = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ReceiptReadOutcomes", x => new { x.UserId, x.ReadId });
                });

            migrationBuilder.CreateIndex(
                name: "IX_ReceiptReadOutcomes_At",
                table: "ReceiptReadOutcomes",
                column: "At");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ReceiptReadOutcomes");
        }
    }
}
