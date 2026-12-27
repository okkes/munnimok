using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Munni.Api.Migrations
{
    /// <inheritdoc />
    public partial class ConnectorShopHistory : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateOnly>(
                name: "FetchedTo",
                table: "ConnectorSessions",
                type: "date",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "HistoryDoneAt",
                table: "ConnectorSessions",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "HistoryJobId",
                table: "ConnectorSessions",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "HistoryTriedAt",
                table: "ConnectorSessions",
                type: "timestamp with time zone",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "FetchedTo",
                table: "ConnectorSessions");

            migrationBuilder.DropColumn(
                name: "HistoryDoneAt",
                table: "ConnectorSessions");

            migrationBuilder.DropColumn(
                name: "HistoryJobId",
                table: "ConnectorSessions");

            migrationBuilder.DropColumn(
                name: "HistoryTriedAt",
                table: "ConnectorSessions");
        }
    }
}
