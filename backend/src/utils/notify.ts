import { admin } from './supabase.js';
import { logger } from './logger.js';

export interface NotificationInput {
  case_id?: string | null;
  title: string;
  body: string;
  type: string;
}

const TYPE_ALIASES: Record<string, string[]> = {
  CASE_ASSIGNMENT: ['ASSIGNMENT'],
  ORG_ASSIGNMENT: ['ASSIGNMENT', 'ORG_ASSIGNMENT'],
};

async function insertFiltered(
  userIds: string[],
  input: NotificationInput,
): Promise<void> {
  if (userIds.length === 0) return;

  const candidateTypes = [input.type, ...(TYPE_ALIASES[input.type] ?? [])];

  const { data: prefs, error } = await admin
    .from('notification_preferences')
    .select('user_id,type,enabled')
    .in('user_id', userIds)
    .in('type', candidateTypes);
  if (error) {
    logger.error('Notification preference lookup failed', { type: input.type, reason: error.message });
  }

  const disabled = new Set(
    (prefs ?? []).filter((p) => !p.enabled).map((p) => `${p.user_id}:${p.type}`),
  );
  const targets = userIds.filter(
    (uid) => !candidateTypes.some((t) => disabled.has(`${uid}:${t}`)),
  );
  if (targets.length === 0) return;

  const { error: insErr } = await admin.from('notifications').insert(
    targets.map((user_id) => ({
      user_id,
      case_id: input.case_id ?? null,
      title: input.title,
      body: input.body,
      type: input.type,
    })),
  );
  if (insErr) {
    logger.error('Notification insert failed', { type: input.type, reason: insErr.message });
  }
}

export async function notifyOne(
  userId: string,
  input: NotificationInput,
): Promise<void> {
  await insertFiltered([userId], input);
}

export async function notifyMany(
  userIds: Array<string | null | undefined>,
  input: NotificationInput,
): Promise<void> {
  const unique = [...new Set(userIds.filter((u): u is string => !!u))];
  await insertFiltered(unique, input);
}
