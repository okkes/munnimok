using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Connector.Kit.Hosting.Data.Migrations
{
    /// <inheritdoc />
    public partial class HistoryRuns : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateOnly>(
                name: "HistoryFloor",
                table: "jobs",
                type: "date",
                nullable: true);

            migrationBuilder.AddColumn<DateOnly>(
                name: "HistoryReached",
                table: "jobs",
                type: "date",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "HistoryStep",
                table: "jobs",
                type: "integer",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<string>(
                name: "NextJobId",
                table: "jobs",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "HistoryFloor",
                table: "jobs");

            migrationBuilder.DropColumn(
                name: "HistoryReached",
                table: "jobs");

            migrationBuilder.DropColumn(
                name: "HistoryStep",
                table: "jobs");

            migrationBuilder.DropColumn(
                name: "NextJobId",
                table: "jobs");
        }
    }
}
