-- CreateEnum
CREATE TYPE "ImportMappingSource" AS ENUM ('AI', 'CACHE', 'MANUAL');

-- CreateEnum
CREATE TYPE "ImportRowChangeKind" AS ENUM ('EDIT', 'ANSWER', 'EXCLUDE', 'PLACE');

-- AlterEnum
ALTER TYPE "ImportRowKind" ADD VALUE 'UNPLACED_ITEM';

-- AlterEnum
ALTER TYPE "ImportStatus" ADD VALUE 'DISCARDED';

-- AlterTable
ALTER TABLE "import_rows" ADD COLUMN     "problemCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "imports" ADD COLUMN     "aiCalledAt" TIMESTAMP(3),
ADD COLUMN     "discardedAt" TIMESTAMP(3),
ADD COLUMN     "headerSignature" TEXT,
ADD COLUMN     "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "mappingConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "mappingSource" "ImportMappingSource",
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "staged" JSONB;

-- CreateTable
CREATE TABLE "import_sources" (
    "importId" TEXT NOT NULL,
    "table" JSONB NOT NULL,
    "merges" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_sources_pkey" PRIMARY KEY ("importId")
);

-- CreateTable
CREATE TABLE "import_row_changes" (
    "id" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "kind" "ImportRowChangeKind" NOT NULL,
    "field" TEXT NOT NULL DEFAULT '',
    "value" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "import_row_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "import_row_changes_importId_rowNumber_kind_field_key" ON "import_row_changes"("importId", "rowNumber", "kind", "field");

-- CreateIndex
CREATE INDEX "import_rows_importId_kind_rowNumber_idx" ON "import_rows"("importId", "kind", "rowNumber");

-- CreateIndex
CREATE INDEX "imports_userId_headerSignature_idx" ON "imports"("userId", "headerSignature");

-- AddForeignKey
ALTER TABLE "import_sources" ADD CONSTRAINT "import_sources_importId_fkey" FOREIGN KEY ("importId") REFERENCES "imports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_row_changes" ADD CONSTRAINT "import_row_changes_importId_fkey" FOREIGN KEY ("importId") REFERENCES "imports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
