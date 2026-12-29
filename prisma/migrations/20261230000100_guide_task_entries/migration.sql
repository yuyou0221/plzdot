CREATE TABLE "GuideTaskEntry" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskNo" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GuideTaskEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GuideTaskEntry_requestId_key" ON "GuideTaskEntry"("requestId");
CREATE INDEX "GuideTaskEntry_projectId_taskNo_createdAt_idx" ON "GuideTaskEntry"("projectId", "taskNo", "createdAt");
