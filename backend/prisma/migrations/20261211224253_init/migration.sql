-- CreateEnum
CREATE TYPE "ticket_source" AS ENUM ('PANEL', 'BAS', 'BACKEND');

-- CreateEnum
CREATE TYPE "TicketSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "ticket_status" AS ENUM ('OPEN', 'CLOSE', 'PROCESSING');

-- CreateTable
CREATE TABLE "orders" (
    "id" SERIAL NOT NULL,
    "costumerId" INTEGER NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "costumers" (
    "id" SERIAL NOT NULL,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT,
    "phone" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "costumers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplies" (
    "id" SERIAL NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "supplies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers_templates" (
    "id" SERIAL NOT NULL,
    "supplier_id" INTEGER,

    CONSTRAINT "suppliers_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers_forms" (
    "id" SERIAL NOT NULL,
    "supplierTemplateId" INTEGER NOT NULL,

    CONSTRAINT "suppliers_forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers_forms_selectors" (
    "id" SERIAL NOT NULL,
    "supplierFormId" INTEGER NOT NULL,

    CONSTRAINT "suppliers_forms_selectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tickets" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "massage" TEXT,
    "source" "ticket_source" NOT NULL,
    "severity" "TicketSeverity" NOT NULL,
    "status" "ticket_status" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketScreenshot" (
    "id" SERIAL NOT NULL,
    "originalName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ticketId" INTEGER,

    CONSTRAINT "TicketScreenshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" SERIAL NOT NULL,
    "email" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "is_banned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_log" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER,
    "success" BOOLEAN NOT NULL,
    "ip" INET NOT NULL,
    "user_agent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "orders_costumerId_key" ON "orders"("costumerId");

-- CreateIndex
CREATE INDEX "tickets_severity_status_idx" ON "tickets"("severity", "status");

-- CreateIndex
CREATE INDEX "auth_log_user_id_createdAt_idx" ON "auth_log"("user_id", "createdAt");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_costumerId_fkey" FOREIGN KEY ("costumerId") REFERENCES "costumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers_templates" ADD CONSTRAINT "suppliers_templates_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "supplies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers_forms" ADD CONSTRAINT "suppliers_forms_supplierTemplateId_fkey" FOREIGN KEY ("supplierTemplateId") REFERENCES "suppliers_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers_forms_selectors" ADD CONSTRAINT "suppliers_forms_selectors_supplierFormId_fkey" FOREIGN KEY ("supplierFormId") REFERENCES "suppliers_forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketScreenshot" ADD CONSTRAINT "TicketScreenshot_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_log" ADD CONSTRAINT "auth_log_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
