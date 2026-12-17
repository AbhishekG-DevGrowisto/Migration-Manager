-- CreateTable
CREATE TABLE "MetafieldDefinition" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "sourceFileId" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceColumn" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL DEFAULT '',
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

-- CreateIndex
CREATE INDEX "MetafieldDefinition_projectId_idx" ON "MetafieldDefinition"("projectId");

-- CreateIndex
CREATE INDEX "MetafieldDefinition_sourceFileId_idx" ON "MetafieldDefinition"("sourceFileId");

-- CreateIndex
CREATE UNIQUE INDEX "MetafieldDefinition_sourceFileId_sourceKind_sourceColumn_sourceKey_key" ON "MetafieldDefinition"("sourceFileId", "sourceKind", "sourceColumn", "sourceKey");
