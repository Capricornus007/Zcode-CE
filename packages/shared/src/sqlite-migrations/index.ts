// Modified by ZCode: 自上游 zai-org/ZCode v3.18.2 (Apache-2.0) 并入官方的 table 级 backup /
// restore / runner（迁移失败可整库回滚），并保留 CE 的 `schema_too_new` 版本守卫。
import type { SqliteMigrationsContract } from "./contract.js";
import { migrate } from "./runner.js";
import { restore } from "./restore.js";

export * from "./schema-too-new.js";

export type {
  MigrationBackup,
  MigrationBackupTable,
  MigrationOptions,
  MigrationResult,
  SqliteMigration,
  SqliteMigrationsContract,
} from "./contract.js";
export {
  MigrationChecksumError,
  STORAGE_MIGRATION_COMMAND,
  storageMigrationReportSchema,
} from "./contract.js";
export const sqliteMigrations: SqliteMigrationsContract = { migrate, restore };

export {
  applySqliteSchemaMigration,
  ensureSqliteSchemaMigrationTable,
  SqliteSchemaMigrationChecksumError,
  SESSION_DATABASE_IDENTITY_MIGRATION,
  runSessionDatabaseIdentityMigration,
} from "./legacy.js";
export type { SqliteSchemaMigration } from "./legacy.js";