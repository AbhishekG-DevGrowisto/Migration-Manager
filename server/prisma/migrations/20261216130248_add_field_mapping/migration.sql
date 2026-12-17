-- CreateTable
CREATE TABLE "FieldMapping" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sourceFileId" TEXT NOT NULL,
    "sourceColumn" TEXT NOT NULL,
    "targetType" TEXT NOT NULL DEFAULT 'unassigned',
    "targetField" TEXT,
    "config" TEXT,
    "confidence" TEXT NOT NULL DEFAULT 'low',
    "reason" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'SUGGESTED',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "FieldMapping_sourceFileId_fkey" FOREIGN KEY ("sourceFileId") REFERENCES "SourceFile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "FieldMapping_sourceFileId_idx" ON "FieldMapping"("sourceFileId");

-- CreateIndex
CREATE UNIQUE INDEX "FieldMapping_sourceFileId_sourceColumn_key" ON "FieldMapping"("sourceFileId", "sourceColumn");
