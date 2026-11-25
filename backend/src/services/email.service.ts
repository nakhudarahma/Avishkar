import { randomUUID } from 'node:crypto';
import { Resend } from 'resend';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

export interface SendOtpEmailInput {
  to: string;
  otp: string;
  ttlMinutes: number;
}

export interface EmailSendResult {
  delivered: boolean;
  provider: 'resend' | 'mock';
  messageId?: string | null;
  notConfigured?: boolean;
  reason?: string;
}

export type EmailSenderFn = (input: SendOtpEmailInput) => Promise<EmailSendResult>;

function buildOtpEmailText(otp: string, ttlMinutes: number): string {
  return [
    'Hello,',
    '',
    'Your NIRIKSHAN verification code is:',
    '',
    otp,
    '',
    `This code expires in ${ttlMinutes} minutes. Do not share it with anyone.`,
    '',
    'If you did not attempt to sign in, you can safely ignore this email.',
    '',
    'NIRIKSHAN — A Community-Driven Child-Welfare Coordination Platform.',
  ].join('\n');
}

function buildOtpEmailHtml(otp: string, ttlMinutes: number): string {
  return `<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f4f7f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#102a43;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #d9e2ec;padding:28px;">
      <tr>
        <td>
          <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#0f766e;">NIRIKSHAN Verification</div>
          <h1 style="margin:8px 0 12px;font-size:20px;line-height:1.3;color:#102a43;">Your verification code</h1>
          <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334e68;">Hello,</p>
          <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334e68;">Your NIRIKSHAN verification code is:</p>
          <div style="margin:0 0 18px;padding:16px;border-radius:12px;background:#f0fdfa;border:1px solid #99f6e4;text-align:center;font-size:32px;font-weight:700;letter-spacing:0.22em;color:#0f766e;">${otp}</div>
          <p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#486581;">This code expires in ${ttlMinutes} minutes. Do not share it with anyone.</p>
          <p style="margin:0 0 20px;font-size:13px;line-height:1.6;color:#627d98;">If you did not attempt to sign in, you can safely ignore this email.</p>
          <hr style="border:none;border-top:1px solid #e6ecf2;margin:16px 0;" />
          <p style="margin:0;font-size:11px;line-height:1.5;color:#829ab1;">NIRIKSHAN — A Community-Driven Child-Welfare Coordination Platform.</p>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

let customSender: EmailSenderFn | null = null;

/**
 * Allows automated tests to capture or fail OTP emails deterministically without calling live Resend APIs.
 */
export function setEmailSenderForTest(fn: EmailSenderFn | null): void {
  customSender = fn;
}

async function sendViaResend(input: SendOtpEmailInput): Promise<EmailSendResult> {
  const apiKey = (process.env.RESEND_API_KEY || env.RESEND_API_KEY || '').trim();
  const fromEmail = (process.env.OTP_FROM_EMAIL || env.OTP_FROM_EMAIL || '').trim();

  if (!apiKey || !fromEmail) {
    logger.warn('Resend OTP delivery blocked: RESEND_API_KEY or OTP_FROM_EMAIL is not configured');
    return {
      delivered: false,
      provider: 'resend',
      notConfigured: true,
      reason: 'Email OTP delivery is not configured on this server',
    };
  }

  const resend = new Resend(apiKey);
  const subject = 'Your NIRIKSHAN verification code';
  const text = buildOtpEmailText(input.otp, input.ttlMinutes);
  const html = buildOtpEmailHtml(input.otp, input.ttlMinutes);

  const maxAttempts = 3;
  let lastReason = 'Unable to deliver verification email';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { data, error } = await resend.emails.send({
        from: fromEmail,
        to: [input.to],
        subject,
        text,
        html,
        // Prevent Gmail/inbox clients from collapsing consecutive OTP emails into a stale thread
        headers: {
          'X-Entity-Ref-ID': randomUUID(),
        },
      });

      if (!error && data?.id) {
        return {
          delivered: true,
          provider: 'resend',
          messageId: data.id,
        };
      }

      const statusCode = (error as { statusCode?: number } | null)?.statusCode;
      lastReason = error?.message || 'Resend email API rejected delivery';
      const retryable = !statusCode || statusCode >= 500 || statusCode === 429;
      if (!retryable || attempt >= maxAttempts) {
        logger.error('Resend OTP delivery failed', {
          attempt,
          statusCode: statusCode ?? null,
          reason: lastReason,
        });
        return {
          delivered: false,
          provider: 'resend',
          reason: lastReason,
        };
      }
    } catch (err) {
      lastReason = err instanceof Error ? err.message : 'Network error delivering verification email';
      if (attempt >= maxAttempts) {
        logger.error('Resend OTP delivery threw exception', {
          attempt,
          reason: lastReason,
        });
        return {
          delivered: false,
          provider: 'resend',
          reason: lastReason,
        };
      }
    }

    await new Promise((r) => setTimeout(r, 250 * attempt));
  }

  return { delivered: false, provider: 'resend', reason: lastReason };
}

export async function sendOtpEmail(input: SendOtpEmailInput): Promise<EmailSendResult> {
  if (customSender) {
    return customSender(input);
  }
  return sendViaResend(input);
}
