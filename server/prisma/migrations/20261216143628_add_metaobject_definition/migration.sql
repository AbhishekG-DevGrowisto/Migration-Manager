-- CreateTable
CREATE TABLE "MetaobjectDefinition" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "sourceFileId" TEXT NOT NULL,
    "detectionKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "displayField" TEXT NOT NULL,
    "fields" TEXT NOT NULL,
    "sources" TEXT NOT NULL,
    "keySource" TEXT NOT NULL,
    "list" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'SUGGESTED',
    "confidence" TEXT NOT NULL DEFAULT 'medium',
    "reason" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MetaobjectDefinition_sourceFileId_fkey" FOREIGN KEY ("sourceFileId") REFERENCES "SourceFile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "MetaobjectDefinition_projectId_idx" ON "MetaobjectDefinition"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "MetaobjectDefinition_sourceFileId_detectionKey_key" ON "MetaobjectDefinition"("sourceFileId", "detectionKey");
