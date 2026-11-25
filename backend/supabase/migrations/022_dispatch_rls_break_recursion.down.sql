-- Down migration for 022_dispatch_rls_break_recursion.sql

BEGIN;

DROP POLICY IF EXISTS dispatch_offers_select_authorized ON public.dispatch_offers;
CREATE POLICY dispatch_offers_select_authorized
  ON public.dispatch_offers
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR responder_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.dispatch_requests dr
      JOIN public.user_roles ur ON ur.user_id = auth.uid()
      WHERE dr.id = dispatch_offers.dispatch_id
        AND (dr.status IN ('EXHAUSTED', 'ESCALATED_L2') OR dr.escalation_status = 'ESCALATED_L2')
        AND ur.role = 'pcrn_l2'::public.app_role
        AND ur.is_active = true
        AND ur.approval_status = 'APPROVED'::public.approval_state
    )
  );

DROP POLICY IF EXISTS dispatch_requests_select_authorized ON public.dispatch_requests;
CREATE POLICY dispatch_requests_select_authorized
  ON public.dispatch_requests
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR assigned_responder_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.dispatch_offers dof
      WHERE dof.dispatch_id = dispatch_requests.id
        AND dof.responder_id = auth.uid()
    )
    OR (
      (status IN ('EXHAUSTED', 'ESCALATED_L2') OR escalation_status = 'ESCALATED_L2')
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

DROP FUNCTION IF EXISTS public.is_dispatch_l2_visible(uuid);
DROP FUNCTION IF EXISTS public.has_my_dispatch_offer(uuid);

COMMIT;
