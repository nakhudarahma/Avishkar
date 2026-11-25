import multer from 'multer';
import { env } from '../config/env.js';

export const ALLOWED_EVIDENCE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/quicktime',
] as const;

export const ALLOWED_AVATAR_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const evidenceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_BYTES },
  fileFilter: (_r, f, cb) =>
    cb(null, (ALLOWED_EVIDENCE_MIME_TYPES as readonly string[]).includes(f.mimetype)),
});

export const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Math.min(env.MAX_UPLOAD_BYTES, 5 * 1024 * 1024) },
  fileFilter: (_r, f, cb) =>
    cb(null, (ALLOWED_AVATAR_MIME_TYPES as readonly string[]).includes(f.mimetype)),
});

/**
 * Validates file signatures (magic bytes) against the claimed MIME type so a
 * malicious payload cannot bypass upload restrictions by forging headers.
 */
export function hasValidMediaMagicBytes(buffer: Buffer, mimetype: string): boolean {
  if (!buffer || buffer.length < 12) return false;

  switch (mimetype) {
    case 'image/jpeg':
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/png':
      return (
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case 'image/webp':
      return (
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    case 'video/mp4':
    case 'video/quicktime':
      return buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    default:
      return false;
  }
}
