-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_MetafieldDefinition" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "sourceFileId" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceColumn" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL DEFAULT '',
    "destination" TEXT NOT NULL DEFAULT 'metafield',
    "targetField" TEXT,
    "config" TEXT,
    "ownerType" TEXT NOT NULL DEFAULT 'PRODUCT',
    "namespace" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SUGGESTED',
    "confidence" TEXT NOT NULL DEFAULT 'medium',
    "reason" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MetafieldDefinition_sourceFileId_fkey" FOREIGN KEY ("sourceFileId") REFERENCES "SourceFile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_MetafieldDefinition" ("confidence", "createdAt", "description", "id", "key", "name", "namespace", "ownerType", "projectId", "reason", "sourceColumn", "sourceFileId", "sourceKey", "sourceKind", "status", "type", "updatedAt") SELECT "confidence", "createdAt", "description", "id", "key", "name", "namespace", "ownerType", "projectId", "reason", "sourceColumn", "sourceFileId", "sourceKey", "sourceKind", "status", "type", "updatedAt" FROM "MetafieldDefinition";
DROP TABLE "MetafieldDefinition";
ALTER TABLE "new_MetafieldDefinition" RENAME TO "MetafieldDefinition";
CREATE INDEX "MetafieldDefinition_projectId_idx" ON "MetafieldDefinition"("projectId");
CREATE INDEX "MetafieldDefinition_sourceFileId_idx" ON "MetafieldDefinition"("sourceFileId");
CREATE UNIQUE INDEX "MetafieldDefinition_sourceFileId_sourceKind_sourceColumn_sourceKey_key" ON "MetafieldDefinition"("sourceFileId", "sourceKind", "sourceColumn", "sourceKey");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
