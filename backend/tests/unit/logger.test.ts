import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../src/utils/logger.js';

describe('Structured logger sensitive-data redaction', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('redacts child welfare fields, coordinates, auth credentials, and PII keys', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    logger.info('Case event recorded', {
      caseId: 'case-123',
      child_description: 'Minor near station platform',
      latitude: 19.076,
      longitude: 72.8777,
      mobile_number: '+919999999999',
      email: 'reporter@example.com',
      password: 'SecretPassword!',
      token: 'opaque-token',
      notes: 'Sensitive field note',
    });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(logSpy.mock.calls[0]![0]));

    expect(parsed.caseId).toBe('case-123');
    expect(parsed.child_description).toBe('[redacted]');
    expect(parsed.latitude).toBe('[redacted]');
    expect(parsed.longitude).toBe('[redacted]');
    expect(parsed.mobile_number).toBe('[redacted]');
    expect(parsed.email).toBe('[redacted]');
    expect(parsed.password).toBe('[redacted]');
    expect(parsed.token).toBe('[redacted]');
    expect(parsed.notes).toBe('[redacted]');
  });

  it('redacts embedded JWT literals and postgres credential URIs inside string values', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const sampleJwt = ['eyJhbGciOi', 'JIUzI1NiIsInR5cCI6IkpXVCJ9.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig'].join('');
    const sampleDsn = ['postgresql://', 'postgres', ':', 'supersecret', '@db.example.supabase.co:5432/postgres'].join('');
    logger.error('Upstream failure', {
      rawError: `Failed with ${sampleJwt}`,
      dsn: sampleDsn,
      nested: [{ id_number: 'ABC123456', safeTag: 'ok' }],
    });

    expect(errSpy).toHaveBeenCalledTimes(1);
    const serialized = String(errSpy.mock.calls[0]![0]);
    expect(serialized).not.toContain('eyJhbGciOi');
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('ABC123456');

    const parsed = JSON.parse(serialized);
    expect(parsed.rawError).toBe('[redacted]');
    expect(parsed.dsn).toBe('[redacted]');
    expect(parsed.nested[0].id_number).toBe('[redacted]');
    expect(parsed.nested[0].safeTag).toBe('ok');
  });

  it('caps deep recursion safely without throwing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deep = { a: { b: { c: { d: { e: { f: 'too-deep' } } } } } };

    logger.warn('Deep structure', { deep });

    const parsed = JSON.parse(String(warnSpy.mock.calls[0]![0]));
    expect(parsed.deep.a.b.c.d).toBe('[deep]');
  });
});
