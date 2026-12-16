-- Optional teams: requesters who see each other's tickets. New, empty tables; nothing existing changes.
-- CreateEnum
CREATE TYPE "TeamAccess" AS ENUM ('OWN', 'READ', 'REPLY');

-- CreateEnum
CREATE TYPE "TeamSharing" AS ENUM ('ALWAYS', 'DEFAULT_ON', 'DEFAULT_OFF');

-- CreateEnum
CREATE TYPE "TeamDepartmentUse" AS ENUM ('SHARED_TICKETS', 'OPEN_TICKETS');

-- CreateTable
CREATE TABLE "teams" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sharing" "TeamSharing" NOT NULL DEFAULT 'DEFAULT_ON',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "team_members" (
    "team_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "access" "TeamAccess" NOT NULL DEFAULT 'OWN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_members_pkey" PRIMARY KEY ("team_id","user_id")
);

-- CreateTable
CREATE TABLE "team_departments" (
    "team_id" TEXT NOT NULL,
    "queue_id" TEXT NOT NULL,
    "use" "TeamDepartmentUse" NOT NULL,

    CONSTRAINT "team_departments_pkey" PRIMARY KEY ("team_id","queue_id","use")
);

-- CreateTable
CREATE TABLE "ticket_team_shares" (
    "ticket_id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "shared" BOOLEAN NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ticket_team_shares_pkey" PRIMARY KEY ("ticket_id","team_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "teams_name_key" ON "teams"("name");

-- CreateIndex
CREATE INDEX "team_members_user_id_idx" ON "team_members"("user_id");

-- CreateIndex
CREATE INDEX "team_departments_queue_id_idx" ON "team_departments"("queue_id");

-- CreateIndex
CREATE INDEX "ticket_team_shares_team_id_idx" ON "ticket_team_shares"("team_id");

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_departments" ADD CONSTRAINT "team_departments_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_departments" ADD CONSTRAINT "team_departments_queue_id_fkey" FOREIGN KEY ("queue_id") REFERENCES "queues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_team_shares" ADD CONSTRAINT "ticket_team_shares_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_team_shares" ADD CONSTRAINT "ticket_team_shares_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

