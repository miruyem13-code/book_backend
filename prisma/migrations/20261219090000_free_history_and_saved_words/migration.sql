-- CreateTable
CREATE TABLE "FreeReadingHistory" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "gutenbergId" INTEGER NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "author" VARCHAR(200) NOT NULL,
    "page" INTEGER NOT NULL DEFAULT 1,
    "totalPages" INTEGER NOT NULL DEFAULT 1,
    "firstReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FreeReadingHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedWord" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "word" VARCHAR(60) NOT NULL,
    "language" VARCHAR(8) NOT NULL,
    "context" VARCHAR(500),
    "translation" VARCHAR(200),
    "gutenbergId" INTEGER,
    "bookTitle" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedWord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FreeReadingHistory_userId_lastReadAt_idx" ON "FreeReadingHistory"("userId", "lastReadAt");

-- CreateIndex
CREATE UNIQUE INDEX "FreeReadingHistory_userId_gutenbergId_key" ON "FreeReadingHistory"("userId", "gutenbergId");

-- CreateIndex
CREATE INDEX "SavedWord_userId_createdAt_idx" ON "SavedWord"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SavedWord_userId_language_word_key" ON "SavedWord"("userId", "language", "word");

-- AddForeignKey
ALTER TABLE "FreeReadingHistory" ADD CONSTRAINT "FreeReadingHistory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedWord" ADD CONSTRAINT "SavedWord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

