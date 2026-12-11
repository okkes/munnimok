using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Munni.Api.Migrations
{
    /// <inheritdoc />
    public partial class PrimaryConnections : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "ReplacesSessionId",
                table: "ConnectorSessions",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "PrimaryBecause",
                table: "AccountSources",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "PrimarySince",
                table: "AccountSources",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "TookOverFrom",
                table: "AccountSources",
                type: "uuid",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "ReplacesSessionId",
                table: "ConnectorSessions");

            migrationBuilder.DropColumn(
                name: "PrimaryBecause",
                table: "AccountSources");

            migrationBuilder.DropColumn(
                name: "PrimarySince",
                table: "AccountSources");

            migrationBuilder.DropColumn(
                name: "TookOverFrom",
                table: "AccountSources");
        }
    }
}
