-- Optional organizations above departments, and agents limited to selected categories.
-- Additive only: existing departments stay without an organization, every existing
-- membership keeps its meaning, and no ticket or grant is rewritten.

ALTER TABLE "queues" ADD COLUMN "organization_id" TEXT;

CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "organization_members" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'admin',

    CONSTRAINT "organization_members_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "organization_groups" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'admin',

    CONSTRAINT "organization_groups_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "category_members" (
    "id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'agent',

    CONSTRAINT "category_members_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "category_groups" (
    "id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'agent',

    CONSTRAINT "category_groups_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "organizations_name_key" ON "organizations"("name");

CREATE INDEX "organization_members_user_id_idx" ON "organization_members"("user_id");

CREATE UNIQUE INDEX "organization_members_organization_id_user_id_role_key" ON "organization_members"("organization_id", "user_id", "role");

CREATE INDEX "organization_groups_group_id_idx" ON "organization_groups"("group_id");

CREATE UNIQUE INDEX "organization_groups_organization_id_group_id_role_key" ON "organization_groups"("organization_id", "group_id", "role");

CREATE INDEX "category_members_user_id_idx" ON "category_members"("user_id");

CREATE UNIQUE INDEX "category_members_category_id_user_id_role_key" ON "category_members"("category_id", "user_id", "role");

CREATE INDEX "category_groups_group_id_idx" ON "category_groups"("group_id");

CREATE UNIQUE INDEX "category_groups_category_id_group_id_role_key" ON "category_groups"("category_id", "group_id", "role");

CREATE INDEX "queues_organization_id_idx" ON "queues"("organization_id");

ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "organization_groups" ADD CONSTRAINT "organization_groups_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "organization_groups" ADD CONSTRAINT "organization_groups_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "queues" ADD CONSTRAINT "queues_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "category_members" ADD CONSTRAINT "category_members_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "category_members" ADD CONSTRAINT "category_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "category_groups" ADD CONSTRAINT "category_groups_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "category_groups" ADD CONSTRAINT "category_groups_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only these roles have a meaning; anything else would be a silent, ineffective grant.
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_role_check" CHECK ("role" = 'admin');
ALTER TABLE "organization_groups" ADD CONSTRAINT "organization_groups_role_check" CHECK ("role" = 'admin');
ALTER TABLE "category_members" ADD CONSTRAINT "category_members_role_check" CHECK ("role" = 'agent');
ALTER TABLE "category_groups" ADD CONSTRAINT "category_groups_role_check" CHECK ("role" = 'agent');
