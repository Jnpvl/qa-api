-- CreateTable
CREATE TABLE "ProjectAzureCredential" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "patCiphertext" TEXT NOT NULL,
    "patIv" TEXT NOT NULL,
    "patTag" TEXT NOT NULL,
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncSummary" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectAzureCredential_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectAzureCredential_organizationId_idx" ON "ProjectAzureCredential"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectAzureCredential_organizationId_projectId_key" ON "ProjectAzureCredential"("organizationId", "projectId");

-- AddForeignKey
ALTER TABLE "ProjectAzureCredential" ADD CONSTRAINT "ProjectAzureCredential_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
