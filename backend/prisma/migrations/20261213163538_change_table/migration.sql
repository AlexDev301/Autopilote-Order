/*
  Warnings:

  - Added the required column `name` to the `suppliers_forms` table without a default value. This is not possible if the table is not empty.
  - Added the required column `name` to the `suppliers_forms_selectors` table without a default value. This is not possible if the table is not empty.
  - Added the required column `name` to the `suppliers_templates` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "suppliers_forms" ADD COLUMN     "name" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "suppliers_forms_selectors" ADD COLUMN     "name" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "suppliers_templates" ADD COLUMN     "name" TEXT NOT NULL;
