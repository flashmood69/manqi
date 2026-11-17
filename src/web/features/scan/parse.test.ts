import { describe, expect, test } from 'vitest';
import { assetCodeFromScan } from './parse.ts';

describe('assetCodeFromScan', () => {
  test('takes the code from a label URL, whatever the host and token', () => {
    expect(assetCodeFromScan('https://manqi.example.test/a/PUMP-101?k=abc123')).toBe('PUMP-101');
    expect(assetCodeFromScan('http://report.example.test/a/pump-101')).toBe('PUMP-101');
    expect(assetCodeFromScan('https://intranet.example.test/manqi/a/P_1/')).toBe('P_1');
    expect(assetCodeFromScan('  HTTPS://x.example.test/a/AB%2D1  ')).toBe('AB-1');
  });

  test('accepts a bare asset code, upper-cased', () => {
    expect(assetCodeFromScan(' feed-pump ')).toBe('FEED-PUMP');
  });

  test('refuses everything else', () => {
    expect(assetCodeFromScan('')).toBeNull();
    expect(assetCodeFromScan('   ')).toBeNull();
    expect(assetCodeFromScan('https://shop.example.test/products/42')).toBeNull();
    expect(assetCodeFromScan('https://x.example.test/a/')).toBeNull();
    expect(assetCodeFromScan('https://x.example.test/a/BAD%20CODE')).toBeNull();
    expect(assetCodeFromScan('https://x.example.test/a/%E0%A4%A')).toBeNull();
    expect(assetCodeFromScan('http://[broken')).toBeNull();
    expect(assetCodeFromScan('WIFI:S:guest;T:WPA;P:secret;;')).toBeNull();
    expect(assetCodeFromScan('-STARTS-WITH-DASH')).toBeNull();
    expect(assetCodeFromScan('A'.repeat(33))).toBeNull();
  });
});
