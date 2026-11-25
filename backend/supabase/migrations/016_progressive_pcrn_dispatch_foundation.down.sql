-- ============================================================
-- Rollback Script for Migration 016: Progressive PCRN Dispatch
-- Safe reversal: removes objects introduced by 016 without touching pre-existing data.
-- Execute only with explicit approval if rolling back 016.
-- ============================================================

drop function if exists public.accept_dispatch_offer_atomic(uuid, uuid);
drop function if exists public.find_eligible_pcrn_l1_responders(numeric, numeric, integer, integer, uuid, integer);

drop trigger if exists dispatch_offers_guard on public.dispatch_offers;
drop function if exists public.guard_dispatch_offer_transition();

drop trigger if exists dispatch_requests_guard on public.dispatch_requests;
drop function if exists public.guard_dispatch_request_transition();

drop function if exists public.distance_meters(numeric, numeric, numeric, numeric);

drop index if exists public.case_escalations_dispatch_idx;
alter table if exists public.case_escalations drop column if exists dispatch_request_id;

drop table if exists public.dispatch_events;
drop table if exists public.dispatch_offers;
drop table if exists public.dispatch_requests;

drop trigger if exists dispatch_configs_validate on public.dispatch_configs;
drop function if exists public.validate_dispatch_config();
drop table if exists public.dispatch_configs;

drop index if exists public.responder_locations_lat_lon_idx;
drop index if exists public.responder_locations_fresh_geo_idx;
drop trigger if exists responder_locations_sync_ts on public.responder_locations;
drop function if exists public.sync_responder_location_timestamps();

alter table if exists public.responder_locations drop constraint if exists responder_locations_lon_check;
alter table if exists public.responder_locations drop constraint if exists responder_locations_lat_check;
alter table if exists public.responder_locations drop column if exists updated_at;
alter table if exists public.responder_locations drop column if exists location_source;
alter table if exists public.responder_locations drop column if exists accuracy_m;
