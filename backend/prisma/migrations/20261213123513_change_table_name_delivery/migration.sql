/*
  Warnings:

  - You are about to drop the `delivery_companies` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "orders" DROP CONSTRAINT "orders_delivery_company_id_fkey";

-- DropTable
DROP TABLE "delivery_companies";

-- CreateTable
CREATE TABLE "delivery_methods" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "crm_code" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_methods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "delivery_methods_crm_code_key" ON "delivery_methods"("crm_code");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_company_id_fkey" FOREIGN KEY ("delivery_company_id") REFERENCES "delivery_methods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
