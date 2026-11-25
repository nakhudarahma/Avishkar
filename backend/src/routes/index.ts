import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { adminRouter } from './admin.routes.js';
import { analyticsRouter } from './analytics.routes.js';
import { assignmentsRouter } from './assignments.routes.js';
import { authRouter } from './auth.routes.js';
import { casesRouter } from './cases.routes.js';
import { chatRouter } from './chat.routes.js';
import { dashboardsRouter } from './dashboards.routes.js';
import { dispatchRouter } from './dispatch.routes.js';
import { emergencyPublicRouter, emergencyRouter } from './emergency.routes.js';
import { healthRouter } from './health.routes.js';
import { interventionsRouter } from './interventions.routes.js';
import { notificationsRouter } from './notifications.routes.js';
import { organizationsRouter } from './organizations.routes.js';
import { professionalsPublicRouter, professionalsRouter } from './professionals.routes.js';
import { profileRouter } from './profile.routes.js';
import { verificationRouter } from './verification.routes.js';

export const apiRouter = Router();

// Public probes & documentation (no auth required)
apiRouter.use(healthRouter);

// Auth endpoints (public login/register/reset/google + route-level requireAuth on logout)
apiRouter.use(authRouter);
// Public read-only L3 invitation preview endpoint (masked PII, no raw secret exposure)
apiRouter.use(professionalsPublicRouter);
// Public non-gated verified official emergency helpline directory (always accessible)
apiRouter.use(emergencyPublicRouter);

// Authenticated domain routers behind a single shared requireAuth pass
const authenticatedRouter = Router();
authenticatedRouter.use(requireAuth);

authenticatedRouter.use(profileRouter);
authenticatedRouter.use(casesRouter);
authenticatedRouter.use(verificationRouter);
authenticatedRouter.use(assignmentsRouter);
authenticatedRouter.use(dispatchRouter);
authenticatedRouter.use(interventionsRouter);
authenticatedRouter.use(organizationsRouter);
authenticatedRouter.use(professionalsRouter);
authenticatedRouter.use(emergencyRouter);
authenticatedRouter.use(chatRouter);
authenticatedRouter.use(notificationsRouter);
authenticatedRouter.use(dashboardsRouter);
authenticatedRouter.use(analyticsRouter);
authenticatedRouter.use(adminRouter);

apiRouter.use(authenticatedRouter);
