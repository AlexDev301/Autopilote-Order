/*
  Warnings:

  - You are about to drop the column `delivery_company` on the `orders` table. All the data in the column will be lost.
  - You are about to drop the column `productId` on the `orders` table. All the data in the column will be lost.
  - Added the required column `delivery_company_id` to the `orders` table without a default value. This is not possible if the table is not empty.
  - Added the required column `original_id` to the `orders` table without a default value. This is not possible if the table is not empty.
  - Added the required column `payment_method_id` to the `orders` table without a default value. This is not possible if the table is not empty.

*/
-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "order_status" ADD VALUE 'CONFIRMED';
ALTER TYPE "order_status" ADD VALUE 'DELIVERED';
ALTER TYPE "order_status" ADD VALUE 'RETURNED';

-- DropForeignKey
ALTER TABLE "orders" DROP CONSTRAINT "orders_productId_fkey";

-- AlterTable
ALTER TABLE "orders" DROP COLUMN "delivery_company",
DROP COLUMN "productId",
ADD COLUMN     "delivery_company_id" INTEGER NOT NULL,
ADD COLUMN     "original_id" TEXT NOT NULL,
ADD COLUMN     "payment_method_id" INTEGER NOT NULL,
ADD COLUMN     "supplier_order_id" TEXT;

-- DropEnum
DROP TYPE "delivery_company";

-- CreateTable
CREATE TABLE "delivery_companies" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "crm_code" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "delivery_companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_methods" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "crm_code" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "payment_methods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "delivery_companies_crm_code_key" ON "delivery_companies"("crm_code");

-- CreateIndex
CREATE UNIQUE INDEX "payment_methods_crm_code_key" ON "payment_methods"("crm_code");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_payment_method_id_fkey" FOREIGN KEY ("payment_method_id") REFERENCES "payment_methods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_company_id_fkey" FOREIGN KEY ("delivery_company_id") REFERENCES "delivery_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
