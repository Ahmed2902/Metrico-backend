-- On the pay of a salary: the parts the merchant said there are none of. A part that is not here and has no expense is not known (docs/EXPENSES.md).
ALTER TABLE "Expense" ADD COLUMN "salaryNone" "SalaryPart"[] NOT NULL DEFAULT ARRAY[]::"SalaryPart"[];
