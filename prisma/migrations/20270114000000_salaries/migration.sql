-- A salary entered once is up to four expenses that belong together (AHM-330, docs/EXPENSES.md).
CREATE TYPE "SalaryPart" AS ENUM ('PAY', 'INCOME_TAX', 'EMPLOYEE_INSURANCE', 'COMPANY_INSURANCE');
ALTER TABLE "Expense" ADD COLUMN "salaryId" UUID, ADD COLUMN "salaryPart" "SalaryPart";
CREATE INDEX "Expense_storeId_salaryId_idx" ON "Expense"("storeId", "salaryId");
