CREATE TABLE "glpi_import_records" (
    "source" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "imported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "glpi_import_records_pkey" PRIMARY KEY ("source", "kind", "target_id")
);
