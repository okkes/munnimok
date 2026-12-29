using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Munni.Api.Migrations
{
    /// <inheritdoc />
    public partial class PhotoReads : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "PhotoReads",
                columns: table => new
                {
                    ReadId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Pictures = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    ReplyJson = table.Column<string>(type: "text", nullable: false),
                    At = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PhotoReads", x => x.ReadId);
                });

            migrationBuilder.CreateIndex(
                name: "IX_PhotoReads_At",
                table: "PhotoReads",
                column: "At");

            migrationBuilder.CreateIndex(
                name: "IX_PhotoReads_UserId",
                table: "PhotoReads",
                column: "UserId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "PhotoReads");
        }
    }
}
