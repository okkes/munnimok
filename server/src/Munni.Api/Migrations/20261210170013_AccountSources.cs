using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Munni.Api.Migrations
{
    /// <inheritdoc />
    public partial class AccountSources : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "ReadCapSeq",
                table: "FeedOwners",
                type: "bigint",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "AccountSources",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    FeedSpaceId = table.Column<string>(type: "text", nullable: false),
                    AccountEntityId = table.Column<string>(type: "text", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Kind = table.Column<string>(type: "text", nullable: false),
                    Proof = table.Column<string>(type: "text", nullable: false),
                    Provider = table.Column<string>(type: "text", nullable: false),
                    ConnectionId = table.Column<string>(type: "text", nullable: true),
                    Role = table.Column<string>(type: "text", nullable: false),
                    CountsFrom = table.Column<DateOnly>(type: "date", nullable: true),
                    CountsUntil = table.Column<DateOnly>(type: "date", nullable: true),
                    ProvenAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    LastFetchAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_AccountSources", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_AccountSources_FeedSpaceId_AccountEntityId_UserId_Provider_~",
                table: "AccountSources",
                columns: new[] { "FeedSpaceId", "AccountEntityId", "UserId", "Provider", "ConnectionId" },
                unique: true)
                .Annotation("Npgsql:NullsDistinct", false);

            migrationBuilder.CreateIndex(
                name: "IX_AccountSources_UserId",
                table: "AccountSources",
                column: "UserId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "AccountSources");

            migrationBuilder.DropColumn(
                name: "ReadCapSeq",
                table: "FeedOwners");
        }
    }
}
