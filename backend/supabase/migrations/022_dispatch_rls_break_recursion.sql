-- Migration 022: Break mutual RLS policy recursion (42P17) between dispatch_offers
-- and dispatch_requests so authenticated clients and Supabase Realtime can evaluate
-- row-level visibility cleanly without relaxing access boundaries.

BEGIN;

CREATE OR REPLACE FUNCTION public.has_my_dispatch_offer(p_dispatch_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.dispatch_offers dof
    WHERE dof.dispatch_id = p_dispatch_id
      AND dof.responder_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_dispatch_l2_visible(p_dispatch_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.dispatch_requests dr
    JOIN public.user_roles ur
      ON ur.user_id = auth.uid()
    WHERE dr.id = p_dispatch_id
      AND (
        dr.status IN ('EXHAUSTED', 'ESCALATED_L2')
        OR dr.escalation_status = 'ESCALATED_L2'
      )
      AND ur.role = 'pcrn_l2'::public.app_role
      AND ur.is_active = true
      AND ur.approval_status = 'APPROVED'::public.approval_state
  );
$$;

REVOKE ALL ON FUNCTION public.has_my_dispatch_offer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_my_dispatch_offer(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_dispatch_l2_visible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_dispatch_l2_visible(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS dispatch_offers_select_authorized ON public.dispatch_offers;
CREATE POLICY dispatch_offers_select_authorized
  ON public.dispatch_offers
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR responder_id = auth.uid()
    OR public.is_dispatch_l2_visible(dispatch_id)
  );

DROP POLICY IF EXISTS dispatch_requests_select_authorized ON public.dispatch_requests;
CREATE POLICY dispatch_requests_select_authorized
  ON public.dispatch_requests
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR assigned_responder_id = auth.uid()
    OR public.has_my_dispatch_offer(id)
    OR (
      (
        status IN ('EXHAUSTED', 'ESCALATED_L2')
        OR escalation_status = 'ESCALATED_L2'
      )
      AND EXISTS (
        SELECT 1
        FROM public.user_roles ur
        WHERE ur.user_id = auth.uid()
          AND ur.role = 'pcrn_l2'::public.app_role
          AND ur.is_active = true
          AND ur.approval_status = 'APPROVED'::public.approval_state
      )
    )
  );

COMMIT;
