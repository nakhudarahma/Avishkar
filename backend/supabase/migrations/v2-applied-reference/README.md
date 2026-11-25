# Backend V2 Migrations (Historical Reference Only)

These two SQL files originated in `backend-v2/supabase/migrations/` and are preserved
here for schema history transparency.

## Why they live in a separate subfolder

During parallel V1/V2 development, both branches independently numbered migrations
`010` and `011`:

- **Active V1 numbering (`backend/supabase/migrations/`):**
  - `010_human_verification_gate.sql`
  - `011_phase1_routing_rpc_hardening.sql`
  - `012_case_closure_requests.sql`
  - `013_structured_case_reports.sql`
  - `014_case_cancellation.sql`
- **V2 numbering (these files):**
  - `010_target_schema_additions.sql` (live DB verified to contain these tables, e.g., `organization_services`, `emergency_events`, `access_logs`, `case_notes`)
  - `011_case_access_rls_hardening.sql` (RLS policy alignment reference)

Do **not** re-run these files against the already-migrated Supabase database without
explicitly diffing live policies and tables first.
