using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Connector.Kit.Hosting.Data.Migrations
{
    /// <inheritdoc />
    public partial class WaitingSignIns : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "BundleNumber",
                table: "sessions",
                type: "integer",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<string>(
                name: "PendingBundleAt",
                table: "sessions",
                type: "character varying(28)",
                unicode: false,
                maxLength: 28,
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "BundleNumber",
                table: "jobs",
                type: "integer",
                nullable: false,
                defaultValue: 0);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "BundleNumber",
                table: "sessions");

            migrationBuilder.DropColumn(
                name: "PendingBundleAt",
                table: "sessions");

            migrationBuilder.DropColumn(
                name: "BundleNumber",
                table: "jobs");
        }
    }
}
