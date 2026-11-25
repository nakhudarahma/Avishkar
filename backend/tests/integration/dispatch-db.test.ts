import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const connStr = process.env.DIRECT_URL || process.env.DATABASE_URL;
const canRunDbTests = Boolean(connStr && !connStr.includes('placeholder'));

describe.skipIf(!canRunDbTests)('Migration 016: Progressive PCRN Dispatch Database Foundation', () => {
  const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };

  let citizenId: string | null = null;
  let responderIds: string[] = [];

  beforeAll(async () => {
    const client = new pg.Client(poolConfig);
    await client.connect();
    try {
      const citRes = await client.query<{ user_id: string }>(
        `select ur.user_id
         from public.user_roles ur
         where ur.role = 'citizen' and ur.is_active = true and ur.approval_status = 'APPROVED'
         limit 1`,
      );
      citizenId = citRes.rows[0]?.user_id ?? null;

      const respRes = await client.query<{ user_id: string }>(
        `select ur.user_id
         from public.user_roles ur
         join public.responder_profiles rp on rp.user_id = ur.user_id
         where ur.role = 'pcrn_l1'
           and ur.is_active = true
           and ur.approval_status = 'APPROVED'
           and rp.approved = true
           and rp.active = true
         order by ur.user_id
         limit 2`,
      );
      responderIds = respRes.rows.map((r) => r.user_id);
    } finally {
      await client.end();
    }
  });

  afterAll(async () => {
    // Safety verification: never leave synthetic test data behind
  });

  it('verifies dispatch tables, partial unique indexes, RLS, and default configs', async () => {
    const client = new pg.Client(poolConfig);
    await client.connect();
    try {
      const tables = await client.query<{ relname: string; relrowsecurity: boolean }>(
        `select c.relname, c.relrowsecurity
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public'
           and c.relname in ('dispatch_configs','dispatch_requests','dispatch_offers','dispatch_events')
         order by c.relname`,
      );
      expect(tables.rows).toEqual([
        { relname: 'dispatch_configs', relrowsecurity: true },
        { relname: 'dispatch_events', relrowsecurity: true },
        { relname: 'dispatch_offers', relrowsecurity: true },
        { relname: 'dispatch_requests', relrowsecurity: true },
      ]);

      const idxs = await client.query<{ indexname: string }>(
        `select indexname from pg_indexes
         where schemaname = 'public'
           and indexname in (
             'dispatch_requests_one_active_per_case_idx',
             'dispatch_offers_unique_responder_per_dispatch_key',
             'dispatch_offers_one_accepted_per_dispatch_idx',
             'responder_locations_fresh_geo_idx'
           )`,
      );
      expect(idxs.rows).toHaveLength(4);

      const cfgs = await client.query<{ id: string; radii_meters: number[] }>(
        `select id, radii_meters from public.dispatch_configs order by id`,
      );
      expect(cfgs.rows).toContainEqual({
        id: 'pcrn_l1_default',
        radii_meters: [1000, 2000, 5000, 10000],
      });

      const distSame = await client.query<{ d: string }>(
        `select public.distance_meters(19.0760, 72.8777, 19.0760, 72.8777)::text as d`,
      );
      expect(Number(distSame.rows[0]!.d)).toBe(0);
    } finally {
      await client.end();
    }
  });

  it('enforces single active dispatch, no duplicate offers, expired-offer rejection, terminal-state lock, and stale-location exclusion', async () => {
    expect(citizenId).toBeTruthy();
    expect(responderIds.length).toBeGreaterThanOrEqual(2);
    const [respStale, respFresh] = responderIds as [string, string];

    const client = new pg.Client(poolConfig);
    await client.connect();
    try {
      await client.query('BEGIN');

      const caseRes = await client.query<{ id: string }>(
        `insert into public.cases (reported_by, child_description, latitude, longitude, location_label, status)
         values ($1, 'Integration test synthetic report (rolled back)', 19.076000, 72.877700, 'Test Hub', 'PENDING_ROUTING')
         returning id`,
        [citizenId],
      );
      const caseId = caseRes.rows[0]!.id;

      // Invalid config should fail validation trigger
      await client.query('SAVEPOINT sp_cfg');
      await expect(
        client.query(
          `insert into public.dispatch_configs (id, radii_meters, stage_timeouts_seconds)
           values ('bad_cfg', array[5000, 1000], array[60, 90])`,
        ),
      ).rejects.toThrow(/strictly increasing/i);
      await client.query('ROLLBACK TO SAVEPOINT sp_cfg');

      // Insert first active dispatch (1000m)
      const dispRes = await client.query<{ id: string }>(
        `insert into public.dispatch_requests (
           case_id, config_id, status, current_stage, current_radius_m, max_radius_m,
           radii_meters, stage_timeouts_seconds, location_freshness_seconds,
           case_latitude, case_longitude, next_expansion_at
         ) values (
           $1, 'pcrn_l1_default', 'SEARCHING', 0, 1000, 10000,
           array[1000, 2000, 5000, 10000], array[60, 90, 120, 180], 900,
           19.076000, 72.877700, now() + interval '60 seconds'
         ) returning id`,
        [caseId],
      );
      const dispatchId = dispRes.rows[0]!.id;

      // Duplicate active dispatch on same case must fail (23505)
      await client.query('SAVEPOINT sp_dup_disp');
      await expect(
        client.query(
          `insert into public.dispatch_requests (
             case_id, config_id, status, current_stage, current_radius_m, max_radius_m,
             radii_meters, stage_timeouts_seconds, case_latitude, case_longitude
           ) values (
             $1, 'pcrn_l1_default', 'PENDING', 0, 1000, 10000,
             array[1000, 2000], array[60, 90], 19.076000, 72.877700
           )`,
          [caseId],
        ),
      ).rejects.toMatchObject({ code: '23505' });
      await client.query('ROLLBACK TO SAVEPOINT sp_dup_disp');

      // Set up 1 stale responder (25 minutes old) and 1 fresh responder (~260m away)
      await client.query(
        `insert into public.responder_locations (responder_id, latitude, longitude, recorded_at, accuracy_m, location_source)
         values
           ($1, 19.076100, 72.877800, now() - interval '25 minutes', 25, 'GPS'),
           ($2, 19.078000, 72.879000, now() - interval '20 seconds', 12, 'GPS')
         on conflict (responder_id) do update
         set latitude = excluded.latitude,
             longitude = excluded.longitude,
             recorded_at = excluded.recorded_at,
             accuracy_m = excluded.accuracy_m,
             location_source = excluded.location_source`,
        [respStale, respFresh],
      );

      // Ensure both have active availability inside this TX
      await client.query(
        `insert into public.availability (responder_id, starts_at, ends_at, available)
         values
           ($1, now() - interval '1 hour', now() + interval '4 hours', true),
           ($2, now() - interval '1 hour', now() + interval '4 hours', true)`,
        [respStale, respFresh],
      );

      // Discovery within 1000m and 900s freshness must return fresh responder and exclude stale responder
      const discovered = await client.query<{ responder_id: string; distance_m: string }>(
        `select responder_id, distance_m::text from public.find_eligible_pcrn_l1_responders(
           19.076000, 72.877700, 1000, 900, $1, 50
         )`,
        [dispatchId],
      );
      const foundIds = discovered.rows.map((r) => r.responder_id);
      expect(foundIds).toContain(respFresh);
      expect(foundIds).not.toContain(respStale);

      // Insert offer for respFresh at stage 0 (expired in the past via backfill timestamps)
      const offerRes = await client.query<{ id: string }>(
        `insert into public.dispatch_offers (
           dispatch_id, case_id, responder_id, expansion_stage, radius_m, distance_m,
           responder_latitude, responder_longitude, location_recorded_at, status, notified_at, expires_at
         ) values (
           $1, $2, $3, 0, 1000, 261.0,
           19.078000, 72.879000, now(), 'OFFERED',
           now() - interval '120 seconds', now() - interval '30 seconds'
         ) returning id`,
        [dispatchId, caseId, respFresh],
      );
      const expiredOfferId = offerRes.rows[0]!.id;

      // Accepting an expired offer must fail via trigger
      await client.query('SAVEPOINT sp_exp_offer');
      await expect(
        client.query(`update public.dispatch_offers set status = 'ACCEPTED' where id = $1`, [
          expiredOfferId,
        ]),
      ).rejects.toThrow(/Expired dispatch offer cannot be accepted/i);
      await client.query('ROLLBACK TO SAVEPOINT sp_exp_offer');

      // Expand dispatch to stage 1 (2000m): respFresh must be excluded from new discovery and blocked from duplicate offer
      await client.query(
        `update public.dispatch_requests
         set status = 'EXPANDING', current_stage = 1, current_radius_m = 2000
         where id = $1`,
        [dispatchId],
      );

      const stage1Disc = await client.query<{ responder_id: string }>(
        `select responder_id from public.find_eligible_pcrn_l1_responders(
           19.076000, 72.877700, 2000, 900, $1, 50
         )`,
        [dispatchId],
      );
      expect(stage1Disc.rows.map((r) => r.responder_id)).not.toContain(respFresh);

      await client.query('SAVEPOINT sp_dup_offer');
      await expect(
        client.query(
          `insert into public.dispatch_offers (
             dispatch_id, case_id, responder_id, expansion_stage, radius_m, distance_m,
             responder_latitude, responder_longitude, location_recorded_at, notified_at, expires_at
           ) values (
             $1, $2, $3, 1, 2000, 261.0, 19.078000, 72.879000, now(), now(), now() + interval '90 seconds'
           )`,
          [dispatchId, caseId, respFresh],
        ),
      ).rejects.toMatchObject({ code: '23505' });
      await client.query('ROLLBACK TO SAVEPOINT sp_dup_offer');

      // Cancel dispatch & confirm it cannot resume expanding
      await client.query(
        `update public.dispatch_requests
         set status = 'CANCELLED', next_expansion_at = null, cancelled_at = now()
         where id = $1`,
        [dispatchId],
      );

      await client.query('SAVEPOINT sp_cancelled');
      await expect(
        client.query(
          `update public.dispatch_requests
           set status = 'EXPANDING', current_stage = 2, current_radius_m = 5000
           where id = $1`,
          [dispatchId],
        ),
      ).rejects.toThrow(/cannot transition/i);
      await client.query('ROLLBACK TO SAVEPOINT sp_cancelled');
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });

  it('serializes two concurrent offer acceptances across separate connections so strictly one responder wins', async () => {
    expect(citizenId).toBeTruthy();
    expect(responderIds.length).toBeGreaterThanOrEqual(2);
    const [respA, respB] = responderIds as [string, string];

    const adminClient = new pg.Client(poolConfig);
    const c1 = new pg.Client(poolConfig);
    const c2 = new pg.Client(poolConfig);
    await Promise.all([adminClient.connect(), c1.connect(), c2.connect()]);

    let testCaseId: string | null = null;
    const tempAvailIds: string[] = [];

    try {
      const availRes = await adminClient.query<{ id: string }>(
        `insert into public.availability (responder_id, starts_at, ends_at, available)
         values
           ($1, now() - interval '1 hour', now() + interval '4 hours', true),
           ($2, now() - interval '1 hour', now() + interval '4 hours', true)
         returning id`,
        [respA, respB],
      );
      tempAvailIds.push(...availRes.rows.map((r) => r.id));

      const caseRes = await adminClient.query<{ id: string }>(
        `insert into public.cases (reported_by, child_description, latitude, longitude, location_label, status)
         values ($1, 'Concurrency test synthetic case', 19.076000, 72.877700, 'Race Test', 'ROUTING')
         returning id`,
        [citizenId],
      );
      testCaseId = caseRes.rows[0]!.id;

      const dispRes = await adminClient.query<{ id: string }>(
        `insert into public.dispatch_requests (
           case_id, config_id, status, current_stage, current_radius_m, max_radius_m,
           radii_meters, stage_timeouts_seconds, location_freshness_seconds,
           case_latitude, case_longitude, next_expansion_at
         ) values (
           $1, 'pcrn_l1_default', 'SEARCHING', 0, 1000, 10000,
           array[1000, 2000, 5000, 10000], array[60, 90, 120, 180], 900,
           19.076000, 72.877700, now() + interval '60 seconds'
         ) returning id`,
        [testCaseId],
      );
      const dispatchId = dispRes.rows[0]!.id;

      const offersRes = await adminClient.query<{ id: string; responder_id: string }>(
        `insert into public.dispatch_offers (
           dispatch_id, case_id, responder_id, expansion_stage, radius_m, distance_m,
           responder_latitude, responder_longitude, location_recorded_at, notified_at, expires_at
         ) values
           ($1, $2, $3, 0, 1000, 210.0, 19.077000, 72.878000, now(), now(), now() + interval '60 seconds'),
           ($1, $2, $4, 0, 1000, 340.0, 19.078000, 72.879000, now(), now(), now() + interval '60 seconds')
         returning id, responder_id`,
        [dispatchId, testCaseId, respA, respB],
      );
      const offerA = offersRes.rows.find((o) => o.responder_id === respA)!.id;
      const offerB = offersRes.rows.find((o) => o.responder_id === respB)!.id;

      // Simultaneous atomic accept attempts across two independent DB connections
      const results = await Promise.allSettled([
        c1.query(`select * from public.accept_dispatch_offer_atomic($1, $2)`, [offerA, respA]),
        c2.query(`select * from public.accept_dispatch_offer_atomic($1, $2)`, [offerB, respB]),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const finalDispatch = await adminClient.query<{
        status: string;
        assigned_responder_id: string | null;
        next_expansion_at: string | null;
        assignment_id: string | null;
      }>(
        `select status, assigned_responder_id, next_expansion_at, assignment_id
         from public.dispatch_requests where id = $1`,
        [dispatchId],
      );
      expect(finalDispatch.rows[0]).toMatchObject({
        status: 'ASSIGNED',
        next_expansion_at: null,
      });
      expect([respA, respB]).toContain(finalDispatch.rows[0]!.assigned_responder_id);
      expect(finalDispatch.rows[0]!.assignment_id).toBeTruthy();

      const offerStates = await adminClient.query<{ status: string }>(
        `select status from public.dispatch_offers where dispatch_id = $1 order by status`,
        [dispatchId],
      );
      expect(offerStates.rows.map((r) => r.status)).toEqual(['ACCEPTED', 'SUPERSEDED']);

      const caseAssign = await adminClient.query<{ status: string; assistance_type: string }>(
        `select status, assistance_type from public.case_assignments where case_id = $1`,
        [testCaseId],
      );
      expect(caseAssign.rows).toEqual([{ status: 'ACCEPTED', assistance_type: 'PCRN' }]);

      const evs = await adminClient.query<{ event_type: string }>(
        `select event_type from public.dispatch_events where dispatch_id = $1 order by created_at`,
        [dispatchId],
      );
      expect(evs.rows.map((r) => r.event_type)).toEqual([
        'OFFER_ACCEPTED',
        'ASSIGNMENT_CONFIRMED',
      ]);
    } finally {
      if (testCaseId) {
        await adminClient.query(`delete from public.cases where id = $1`, [testCaseId]).catch(() => {});
      }
      if (tempAvailIds.length > 0) {
        await adminClient
          .query(`delete from public.availability where id = any($1::uuid[])`, [tempAvailIds])
          .catch(() => {});
      }
      await Promise.all([adminClient.end(), c1.end(), c2.end()]);
    }
  });
});
