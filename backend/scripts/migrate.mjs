/**
 * Minimal migration runner for the Nirikshan Supabase database.
 *
 * Usage (from backend/):
 *   node scripts/migrate.mjs --status          check schema markers (incl. migration 009)
 *   node scripts/migrate.mjs <path/to/file.sql>   run one SQL file as a single transaction
 *
 * Connection: DIRECT_URL (session-mode pooler) preferred, else DATABASE_URL.
 * Both live in backend/.env (gitignored).
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const { Client } = pg;

const connStr = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!connStr) {
  console.error("ERROR: DIRECT_URL or DATABASE_URL is not set (backend/.env).");
  process.exit(1);
}

const client = new Client({
  connectionString: connStr,
  connectionTimeoutMillis: 20000,
});

const MARKER_QUERIES = {
  policies: `
    select policyname as name,
           case when policyname in
             ('history_insert_involved','verification_insert_involved',
              'escalation_insert_involved','intervention_insert_involved',
              'followup_insert_involved','ve_insert_involved')
           then '009-new' else 'old-or-other' end as bucket
    from pg_policies
    where schemaname = 'public'
      and policyname in
        ('history_insert_involved','verification_insert_involved',
         'escalation_insert_involved','intervention_insert_involved',
         'followup_insert_involved','ve_insert_involved',
         'history_insert_self','verification_insert_self',
         'escalation_insert_self','intervention_insert_self',
         'followup_insert_self','ve_insert_own')
    order by policyname`,
  indexes: `
    select indexname as name from pg_indexes
    where schemaname = 'public'
      and indexname in
        ('case_status_history_case_idx','case_assignments_responder_idx',
         'organization_members_user_idx','availability_responder_idx',
         'audit_logs_actor_idx','notifications_user_unread_idx')
    order by indexname`,
  functions: `
    select p.proname as name from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('route_case','route_org_assistance','reroute_assistance')
      and p.prosrc like '%notification_preferences%'
    order by p.proname`,
  constraint: `
    select conname as name from pg_constraint
    where conname = 'responder_profiles_response_radius_km_check'`,
  coreTables: `
    select tablename as name from pg_tables
    where schemaname = 'public'
      and tablename in
        ('cases','case_assignments','case_escalations','notifications',
         'notification_preferences','user_roles','responder_profiles',
         'audit_logs','chat_messages','organizations')
    order by tablename`,
  counts: `
    select 'cases' as t, count(*)::text as n from public.cases
    union all select 'notifications', count(*)::text from public.notifications
    union all select 'notification_preferences', count(*)::text from public.notification_preferences
    union all select 'audit_logs', count(*)::text from public.audit_logs
    union all select 'user_roles', count(*)::text from public.user_roles`,
};

const EXPECTED = {
  policies: {
    mustHave: [
      "history_insert_involved",
      "verification_insert_involved",
      "escalation_insert_involved",
      "intervention_insert_involved",
      "followup_insert_involved",
      "ve_insert_involved",
    ],
    mustNotHave: [
      "history_insert_self",
      "verification_insert_self",
      "escalation_insert_self",
      "intervention_insert_self",
      "followup_insert_self",
      "ve_insert_own",
    ],
  },
  indexes: {
    mustHave: [
      "case_status_history_case_idx",
      "case_assignments_responder_idx",
      "organization_members_user_idx",
      "availability_responder_idx",
      "audit_logs_actor_idx",
      "notifications_user_unread_idx",
    ],
  },
  functions: {
    mustHave: [
      "route_case",
      "route_org_assistance",
      "reroute_assistance",
    ],
  },
  constraint: { mustHave: ["responder_profiles_response_radius_km_check"] },
  coreTables: {
    mustHave: [
      "cases",
      "case_assignments",
      "case_escalations",
      "notifications",
      "notification_preferences",
      "user_roles",
      "responder_profiles",
      "audit_logs",
      "chat_messages",
      "organizations",
    ],
  },
};

async function runStatus() {
  const results = {};
  for (const [key, sql] of Object.entries(MARKER_QUERIES)) {
    const { rows } = await client.query(sql);
    results[key] = rows;
  }
  return results;
}

function evaluate(results) {
  let ok = true;
  const line = (pass, msg) => {
    if (!pass) ok = false;
    console.log(`  [${pass ? "PASS" : "FAIL"}] ${msg}`);
  };

  console.log("\n-- Core tables (migrations 001-008) --");
  const core = results.coreTables.map((r) => r.name);
  line(
    EXPECTED.coreTables.mustHave.every((t) => core.includes(t)),
    `all ${EXPECTED.coreTables.mustHave.length} core tables present (${core.length} found)`
  );

  console.log("\n-- Migration 009: RLS policies --");
  const pol = results.policies.map((r) => r.name);
  const oldPol = results.policies
    .filter((r) => r.bucket === "old-or-other")
    .map((r) => r.name);
  EXPECTED.policies.mustHave.forEach((p) =>
    line(pol.includes(p), `new policy exists: ${p}`)
  );
  EXPECTED.policies.mustNotHave.forEach((p) =>
    line(!pol.includes(p), `old policy removed: ${p}`)
  );
  if (oldPol.length)
    console.log(`  (other/old policies still present: ${oldPol.join(", ")})`);

  console.log("\n-- Migration 009: indexes --");
  const idx = results.indexes.map((r) => r.name);
  EXPECTED.indexes.mustHave.forEach((i) =>
    line(idx.includes(i), `index exists: ${i}`)
  );

  console.log("\n-- Migration 009: routing functions honour preferences --");
  const fn = results.functions.map((r) => r.name);
  EXPECTED.functions.mustHave.forEach((f) =>
    line(
      fn.includes(f),
      `${f} recreated with notification_preferences guard`
    )
  );

  console.log("\n-- Migration 009: radius constraint (1-100 km) --");
  line(
    results.constraint.length === 1,
    "responder_profiles_response_radius_km_check present"
  );

  console.log("\n-- Row counts (sanity) --");
  results.counts.forEach((r) => console.log(`  ${r.t}: ${r.n}`));

  return ok;
}

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error("Usage: node scripts/migrate.mjs --status | <file.sql>");
    process.exit(1);
  }

  try {
    await client.connect();
    const info = await client.query(
      "select current_database() as db, current_user as usr, version() as ver"
    );
    console.log(
      `Connected: db=${info.rows[0].db} user=${info.rows[0].usr}`
    );
    console.log(
      `Server: ${String(info.rows[0].ver).split(",")[0]}`
    );

    if (arg === "--status") {
      const results = await runStatus();
      const ok = evaluate(results);
      await client.end();
      process.exit(ok ? 0 : 2);
    }

    const file = resolve(process.cwd(), arg);
    const sql = readFileSync(file, "utf8");
    console.log(`\nApplying ${file} (${sql.length} bytes)...`);
    const t0 = Date.now();
    await client.query(sql); // multi-statement = implicit transaction (all-or-nothing)
    console.log(`Applied in ${Date.now() - t0} ms.`);

    const results = await runStatus();
    const ok = evaluate(results);
    await client.end();
    process.exit(ok ? 0 : 2);
  } catch (err) {
    console.error("ERROR:", err.message);
    try {
      await client.end();
    } catch {
      /* ignore */
    }
    process.exit(1);
  }
}

main();
