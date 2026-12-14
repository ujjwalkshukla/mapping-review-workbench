# Mapping Review Workbench

A local product-decision prototype demonstrating a safe, review-and-validate workflow for mapping employer census spreadsheets to a canonical benefits schema.

- **Stack**: Vite + React + TypeScript + plain CSS (no UI library, no backend, no database, no network calls, no `localStorage`).
- **Pure rules**: Validation, transformation, drift detection, and approval-fingerprint logic live in pure functions under `src/rules/`.

## Run Locally

```bash
npm install
npm run dev
```

Run unit tests (Vitest):

```bash
npm test
```

Production type-check & bundle:

```bash
npm run build
```

## Project Structure

- `src/data/` — Embedded mock JSON uploads (`northstar.json`, `bridgewell.json`) and loader (`datasets.ts`).
- `src/rules/` — Pure TypeScript rules:
  - `schema.ts` — Canonical output fields, required fields, and High/Low risk tiers.
  - `driftAndApprovals.ts` — Drift checks, approval gates, bulk low-risk approval, and dependency-fingerprint invalidation.
  - `validate.ts` — Field parsing, Pay Basis annualization, waiver/plan-code resolution, dependent exclusion, and injection flagging.
  - `eventLog.ts` — Metadata-only event log builder and leakage check.
  - `legacyComparison.ts` — Simulation of the legacy 95% auto-publish proposal.
- `src/components/` — Panels A through F and the legacy comparison side banner.
- `src/rules/workbench.test.ts` — Vitest suite covering all 6 core scenarios plus safety gates.

## What to Try (Walkthrough)

1. **Northstar — Initial Blocked State & Zero Ready Rows**
   - Notice **Generate output for ready rows** in Panel E is disabled with an explanation because 0 rows are ready (ambiguous dates like `03/04/1988` block DOB, while optional `hire_date` is left empty without blocking).
   - Try clicking **Approve** on `Base Pay -> annual_salary` while in `Raw copy` mode: direct raw approval is rejected. Switch `Base Pay` to **Via Pay Basis & Scheduled Hrs/Wk**.
   - Try **Bulk approve low-risk**: High-risk fields (`annual_salary`, `coverage_amount`, `date_of_birth`, `employment_status`) are never bulk-approved, and `Home State` / `Work State` are skipped while both target `state`. Change `Work State` to `none` and click **Bulk approve low-risk** again to approve `Home State`.

2. **Northstar — Confirm Rules Step by Step**
   - In **Panel B**, set Date Format to `MM/DD/YYYY`: **Row 2 (`de la Cruz, Ana`)** becomes **Ready** (`last_name: "de la Cruz"`, `first_name: "Ana"`, `annual_salary: 72000`, `coverage_amount: 100000`, `state: "OR"`, `employment_status: "leave"` with assumption badge).
   - Confirm the **Annualization Rule**: **Row 1 (`Patel, Mira`)** transitions from `PAY_BASIS_UNRESOLVED` to **Ready** with `32.50 x 30 x 52 = 50,700` salary and `101,400` coverage.
   - Choose a **Waiver Convention** for **Row 3 (`Lee, Jordan`)** (either `Export coverage 0` or `Exclude waived rows`). Notice `smoker` stays empty (`unknown (Former)`) and `dependent_count` stays empty (`not 0`), and `zip` preserves `"02108"`.
   - Click **Generate output for ready rows** while some rows are blocked/excluded to see the explicit confirmation modal, then observe `"Output generated, not delivered"`. Change a confirmation afterwards to see prior output labeled `"Superseded"` and affected approvals voided while unaffected ones stay approved.

3. **Bridgewell — Drift, Dependents, and Prompt Injection**
   - Switch to **Bridgewell** in the header and read the **Customer-supplied Cover Note**.
   - In **Panel A** & **Panel C**, verify `Status` and `Benefit` saved mappings are flagged (`MAPPING_DRIFT`, `VALUE_DOMAIN_MISMATCH`) and marked **Not applied**.
   - In **Panel B**, check **Cover note date format confirmed by analyst**: **Alex Chen** stages `1980-04-05`, `"00042"`, `"NY"`, `"10001"`, `85000`, while remaining blocked on `EMPLOYMENT_STATUS_MISSING` and `PLAN_CODE_UNRESOLVED`.
   - **Sam Chen** (`00042`, `Spouse`) is excluded via `DEPENDENT_EXCLUDED` without merging or deleting Alex's row.
   - **Robin Moss** (`00043`) has `INJECTION_FLAG` raised on `Notes`, stays blocked, and **Panel F (Event Log)** logs only metadata—never any cell values or `Notes` text.

4. **Legacy 95% Auto-Publish Comparison**
   - Toggle **Demo: legacy auto-publish at 95% confidence** in the header to view the side banner showing what would have shipped automatically under the 95% threshold (e.g. Patel's raw `32.50` salary and `Work State` `"CA"`, Alex Chen's `"Elected"` status and `"LIFE-2X"` coverage, Sam Chen shipped as an employee).
