-- Flexible expenses (AHM-324). Additive only: five new tables and three new enums. No existing table is altered, and no row of
-- "FixedCost" or "OneOffExpense" is moved or changed.

-- CreateEnum
CREATE TYPE "ExpenseKind" AS ENUM ('EXPENSE', 'CASH_ONLY');

-- CreateEnum
CREATE TYPE "ExpenseRepeat" AS ENUM ('ONCE', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY');

-- CreateEnum
CREATE TYPE "ExpenseCoversMonth" AS ENUM ('SAME', 'BEFORE');

-- CreateTable
CREATE TABLE "ExpenseGroup" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "category" "CostCategory" NOT NULL,
    "starterKey" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpenseGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseDepartment" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpenseDepartment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Expense" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "clientRequestId" UUID,
    "kind" "ExpenseKind" NOT NULL,
    "repeat" "ExpenseRepeat" NOT NULL,
    "coversMonth" "ExpenseCoversMonth" NOT NULL DEFAULT 'SAME',
    "name" TEXT NOT NULL,
    "paidTo" TEXT,
    "notes" TEXT,
    "startDate" TEXT NOT NULL,
    "endDate" TEXT,
    "trackPaymentsFrom" TEXT,
    "replacesFixedCostKey" UUID,
    "replacesFromMonth" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidedByUserId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseVersion" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "expenseId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "fromDate" TEXT NOT NULL,
    "fromPeriodStart" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "payDay" INTEGER,
    "firstDate" TEXT,
    "groupId" UUID,
    "departmentId" UUID,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpensePayment" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "expenseId" UUID NOT NULL,
    "periodStart" TEXT NOT NULL,
    "plannedAmount" DECIMAL(20,6),
    "skipped" BOOLEAN NOT NULL DEFAULT false,
    "paidDate" TEXT,
    "paidAmount" DECIMAL(20,6),
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpensePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseGroup_storeId_nameKey_key" ON "ExpenseGroup"("storeId", "nameKey");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseGroup_storeId_starterKey_key" ON "ExpenseGroup"("storeId", "starterKey");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseGroup_id_storeId_key" ON "ExpenseGroup"("id", "storeId");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseDepartment_storeId_nameKey_key" ON "ExpenseDepartment"("storeId", "nameKey");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseDepartment_id_storeId_key" ON "ExpenseDepartment"("id", "storeId");

-- CreateIndex
CREATE INDEX "Expense_storeId_voidedAt_startDate_idx" ON "Expense"("storeId", "voidedAt", "startDate");

-- CreateIndex
CREATE UNIQUE INDEX "Expense_storeId_clientRequestId_key" ON "Expense"("storeId", "clientRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "Expense_id_storeId_key" ON "Expense"("id", "storeId");

-- CreateIndex
CREATE INDEX "ExpenseVersion_storeId_groupId_idx" ON "ExpenseVersion"("storeId", "groupId");

-- CreateIndex
CREATE INDEX "ExpenseVersion_storeId_departmentId_idx" ON "ExpenseVersion"("storeId", "departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseVersion_expenseId_version_key" ON "ExpenseVersion"("expenseId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseVersion_expenseId_fromPeriodStart_key" ON "ExpenseVersion"("expenseId", "fromPeriodStart");

-- CreateIndex
CREATE INDEX "ExpensePayment_storeId_paidDate_idx" ON "ExpensePayment"("storeId", "paidDate");

-- CreateIndex
CREATE UNIQUE INDEX "ExpensePayment_expenseId_periodStart_key" ON "ExpensePayment"("expenseId", "periodStart");

-- AddForeignKey
ALTER TABLE "ExpenseGroup" ADD CONSTRAINT "ExpenseGroup_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseDepartment" ADD CONSTRAINT "ExpenseDepartment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseVersion" ADD CONSTRAINT "ExpenseVersion_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseVersion" ADD CONSTRAINT "ExpenseVersion_expenseId_storeId_fkey" FOREIGN KEY ("expenseId", "storeId") REFERENCES "Expense"("id", "storeId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseVersion" ADD CONSTRAINT "ExpenseVersion_groupId_storeId_fkey" FOREIGN KEY ("groupId", "storeId") REFERENCES "ExpenseGroup"("id", "storeId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseVersion" ADD CONSTRAINT "ExpenseVersion_departmentId_storeId_fkey" FOREIGN KEY ("departmentId", "storeId") REFERENCES "ExpenseDepartment"("id", "storeId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpensePayment" ADD CONSTRAINT "ExpensePayment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpensePayment" ADD CONSTRAINT "ExpensePayment_expenseId_storeId_fkey" FOREIGN KEY ("expenseId", "storeId") REFERENCES "Expense"("id", "storeId") ON DELETE CASCADE ON UPDATE CASCADE;


-- The same rules the API checks.
ALTER TABLE "ExpenseGroup" ADD CONSTRAINT "ExpenseGroup_category_check" CHECK ("category" IN ('OPERATIONS', 'MARKETING', 'OTHER'));
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_coversMonth_check" CHECK ("coversMonth" = 'SAME' OR "repeat" = 'MONTHLY');
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_endDate_check" CHECK ("endDate" IS NULL OR "endDate" >= "startDate");
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_replaces_check" CHECK (("replacesFixedCostKey" IS NULL) = ("replacesFromMonth" IS NULL));
ALTER TABLE "ExpenseVersion" ADD CONSTRAINT "ExpenseVersion_amount_check" CHECK ("amount" > 0);
ALTER TABLE "ExpenseVersion" ADD CONSTRAINT "ExpenseVersion_payDay_check" CHECK ("payDay" BETWEEN 1 AND 31);
ALTER TABLE "ExpensePayment" ADD CONSTRAINT "ExpensePayment_paid_check" CHECK (("paidDate" IS NULL) = ("paidAmount" IS NULL));
ALTER TABLE "ExpensePayment" ADD CONSTRAINT "ExpensePayment_skipped_check" CHECK (NOT ("skipped" AND "paidDate" IS NOT NULL));

-- One old monthly cost is replaced by one expense, counted among those not removed. An exclusion constraint and not a partial
-- unique index: Prisma reads partial indexes from the database and the drift check would ask to drop it.
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_replacesFixedCostKey_excl" EXCLUDE USING btree ("storeId" WITH =, "replacesFixedCostKey" WITH =) WHERE ("voidedAt" IS NULL);

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ExpenseGroup', 'ExpenseDepartment', 'Expense', 'ExpenseVersion', 'ExpensePayment'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
