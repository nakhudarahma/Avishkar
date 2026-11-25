import { Router } from 'express';
import { z } from 'zod';
import { assertCaseParticipantForChat } from '../services/case-access.service.js';
import { audit } from '../utils/audit.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export const chatRouter = Router();

chatRouter.get('/cases/:id/chat', async (req, res) => {
  const caseId = String(req.params.id);
  const access = await assertCaseParticipantForChat(caseId, req.actor!, 'read');
  if (access.notFound) return res.status(404).json({ error: 'Case not found' });
  if (!access.allowed) {
    return res.status(403).json({ error: 'You are not an authorized participant in this case' });
  }

  const { data, error } = await admin
    .from('chat_messages')
    .select('id,case_id,sender_id,role,text,created_at')
    .eq('case_id', caseId)
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

chatRouter.post('/cases/:id/chat', async (req, res) => {
  const caseId = String(req.params.id);
  const input = z.object({ text: z.string().min(1).max(4000) }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Message text is required' });

  const access = await assertCaseParticipantForChat(caseId, req.actor!, 'write');
  if (access.notFound) return res.status(404).json({ error: 'Case not found' });
  if (!access.allowed) {
    return res.status(403).json({ error: 'You are not an authorized participant in this case' });
  }

  const { data, error } = await admin
    .from('chat_messages')
    .insert({
      case_id: caseId,
      sender_id: req.actor!.id,
      role: access.chatRole ?? 'coordinator',
      text: input.data.text,
    })
    .select('id,case_id,sender_id,role,text,created_at')
    .single();
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  await audit(req.actor!.id, 'CHAT_MESSAGE_SENT', 'case', caseId);
  return res.status(201).json(data);
});

chatRouter.get('/chat/quick-replies', async (req, res) => {
  const role = req.actor!.role;

  const quickReplies: Record<string, string[]> = {
    citizen: ['I need help', 'The child is safe now', 'I can provide more details'],
    pcrn_l1: ['On my way', "I've arrived", 'Child is safe with me', 'Need additional help'],
    pcrn_l2: ['Coordinator, please advise', 'Escalating to Level 3', 'Field volunteers en route', 'Standing by'],
    pcrn_l3: ['Professional assessment complete', 'Recommend case transfer', 'Follow-up scheduled'],
    ngo: ['Intervention started', 'Follow-up scheduled', 'Case progressing well', 'Need additional resources'],
    hospital: ['Patient admitted', 'Medical assessment complete', 'Discharge planned'],
    police: ['Investigation initiated', 'Report filed', 'Action taken'],
  };

  return res.json(quickReplies[role] || []);
});
