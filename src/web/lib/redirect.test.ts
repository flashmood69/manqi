import { expect, test } from 'vitest';
import { loginPath, safeNext } from './redirect.ts';

test('keeps same-site paths with query and hash', () => {
  expect(safeNext('/assets')).toBe('/assets');
  expect(safeNext('/work-orders?status=open#top')).toBe('/work-orders?status=open#top');
  expect(safeNext('/')).toBe('/');
});

test('falls back to / for anything that could leave the site or loop', () => {
  for (const next of [
    null,
    undefined,
    '',
    'assets',
    '//evil.example',
    '/\\evil.example',
    '/\tevil',
    'https://evil.example/x',
    'javascript:alert(1)',
    '/login',
    '/login?next=/assets',
  ]) {
    expect(safeNext(next), String(next)).toBe('/');
  }
});

test('loginPath carries the current location, except for the dashboard', () => {
  expect(loginPath('/assets?site=A')).toBe('/login?next=%2Fassets%3Fsite%3DA');
  expect(loginPath('/')).toBe('/login');
});
