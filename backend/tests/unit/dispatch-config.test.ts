import { describe, expect, it } from 'vitest';
import { getDispatchConfig, parseDispatchConfig } from '../../src/config/dispatch.js';

describe('Progressive dispatch configuration parsing and validation', () => {
  it('loads valid default environment dispatch settings without hardcoded gaps', () => {
    const cfg = getDispatchConfig();
    expect(cfg.radiiMeters).toEqual([1000, 2000, 5000, 10000]);
    expect(cfg.stageTimeoutsSeconds).toHaveLength(cfg.radiiMeters.length);
    expect(cfg.stageTimeoutsSeconds.every((s) => Number.isInteger(s) && s >= 30)).toBe(true);
    expect(cfg.locationFreshnessSeconds).toBeGreaterThanOrEqual(30);
    expect(cfg.maxOffersPerStage).toBeGreaterThanOrEqual(1);

    const parsedDefaults = parseDispatchConfig({
      radiiCsv: '1000,2000,5000,10000',
      timeoutsCsv: '60,90,120,180',
      locationFreshnessSeconds: 900,
      maxOffersPerStage: 10,
    });
    expect(parsedDefaults.stageTimeoutsSeconds).toEqual([60, 90, 120, 180]);
  });

  it('rejects mismatched radii and timeouts lengths', () => {
    expect(() =>
      parseDispatchConfig({
        radiiCsv: '1000,2000,5000',
        timeoutsCsv: '60,90',
        locationFreshnessSeconds: 900,
        maxOffersPerStage: 10,
      }),
    ).toThrow(/same length/);
  });

  it('rejects non-increasing radii or invalid radius/freshness bounds', () => {
    expect(() =>
      parseDispatchConfig({
        radiiCsv: '1000,5000,2000',
        timeoutsCsv: '60,90,120',
        locationFreshnessSeconds: 900,
        maxOffersPerStage: 10,
      }),
    ).toThrow(/strictly increasing/);

    expect(() =>
      parseDispatchConfig({
        radiiCsv: '1000,2000',
        timeoutsCsv: '60,90',
        locationFreshnessSeconds: 10,
        maxOffersPerStage: 10,
      }),
    ).toThrow();
  });
});
