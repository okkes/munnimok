using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Connector.Kit.Hosting.Data.Migrations
{
    /// <inheritdoc />
    public partial class Restores : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // a backup from before this table gets it, in this very shape, from the restore procedure that puts it back
            // (deploy/nas/restore.sh), before this migration runs on it
            migrationBuilder.Sql(
                """
                CREATE TABLE IF NOT EXISTS restores (
                    "Id" character varying(128) NOT NULL,
                    "MarkedAt" character varying(28) NOT NULL,
                    "ReleasedAt" character varying(28),
                    CONSTRAINT "PK_restores" PRIMARY KEY ("Id")
                );
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "restores");
        }
    }
}
