import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Isolated storage root + freshly migrated SQLite DB, so tests never touch real data.
 * Must be called before anything from ../src is imported.
 */
export async function createTestEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "smm-test-"));
  process.env.STORAGE_ROOT = root;
  // Small cap so size-limit tests do not need hundreds of MB. CSV: 2 MB, JSON: 1 MB, xlsx: 0.5 MB.
  process.env.MAX_UPLOAD_MB = "2";
  fs.mkdirSync(path.join(root, "database"), { recursive: true });

  const migrationsDir = path.resolve(__dirname, "../prisma/migrations");
  const db = new Database(path.join(root, "database", "app.db"));
  for (const dir of fs.readdirSync(migrationsDir).sort()) {
    const sql = path.join(migrationsDir, dir, "migration.sql");
    if (fs.existsSync(sql)) db.exec(fs.readFileSync(sql, "utf8"));
  }
  db.close();

  const { createApp } = await import("../src/app.js");
  const { prisma } = await import("../src/config/prisma.js");
  const paths = await import("../src/config/paths.js");

  return {
    root,
    app: createApp(),
    prisma,
    paths,
    async cleanup() {
      await prisma.$disconnect(); // Windows cannot delete an open SQLite file
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
