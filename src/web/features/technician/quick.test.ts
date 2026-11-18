// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { WoEvent, WoStatus } from '../../../shared/schemas/work-orders.ts';
import {
  appendPhrase,
  LABOR_CATEGORY_KEY,
  minutesSinceStart,
  PART_SEARCH_LIMIT,
  readLaborCategory,
  searchParts,
  writeLaborCategory,
} from './quick.ts';

const ME = 'me';

function status(to: WoStatus, at: string, user = ME): WoEvent {
  return {
    id: `${to}-${at}`,
    wo_id: 'wo',
    user_id: user,
    user_name: user,
    event_type: 'status_change',
    from_status: null,
    to_status: to,
    hold_reason: null,
    body: null,
    file_id: null,
    minutes: null,
    labor_category_id: null,
    checklist_item_id: null,
    result: null,
    value: null,
    occurred_at: at,
  };
}

const NOW = new Date('2026-11-17T10:00:00.000Z');

describe('minutesSinceStart', () => {
  test('rounds the time since my last start up to 5 minutes', () => {
    const events = [status('in_progress', '2026-11-17T09:23:30.000Z')];
    expect(minutesSinceStart(events, ME, NOW)).toBe(40);
  });

  test('counts from the latest resume after a hold', () => {
    const events = [
      status('in_progress', '2026-11-17T07:00:00.000Z'),
      status('on_hold', '2026-11-17T08:00:00.000Z'),
      status('in_progress', '2026-11-17T09:50:00.000Z'),
    ];
    expect(minutesSinceStart(events, ME, NOW)).toBe(10);
  });

  test('is at least 5 and at most one day', () => {
    expect(minutesSinceStart([status('in_progress', '2026-11-17T09:59:50.000Z')], ME, NOW)).toBe(5);
    expect(minutesSinceStart([status('in_progress', '2026-11-15T09:00:00.000Z')], ME, NOW)).toBe(
      1440,
    );
  });

  test('none when someone else started it, or it is no longer in progress', () => {
    expect(
      minutesSinceStart([status('in_progress', '2026-11-17T09:00:00.000Z', 'x')], ME, NOW),
    ).toBe(null);
    expect(
      minutesSinceStart(
        [
          status('in_progress', '2026-11-17T09:00:00.000Z'),
          status('on_hold', '2026-11-17T09:30:00.000Z'),
        ],
        ME,
        NOW,
      ),
    ).toBe(null);
    const labor = {
      ...status('in_progress', '2026-11-17T09:00:00.000Z'),
      event_type: 'labor' as const,
    };
    expect(minutesSinceStart([labor], ME, NOW)).toBe(null);
    expect(minutesSinceStart([], ME, NOW)).toBe(null);
  });
});

describe('appendPhrase', () => {
  test('starts the text or adds a line', () => {
    expect(appendPhrase('', 'Done.')).toBe('Done.');
    expect(appendPhrase('  \n', 'Done.')).toBe('Done.');
    expect(appendPhrase('Seal worn.\n', 'Done.')).toBe('Seal worn.\nDone.');
  });
});

describe('the remembered labor category', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  test('is stored, read and forgotten', () => {
    expect(readLaborCategory()).toBe('');
    writeLaborCategory('cat-1');
    expect(localStorage.getItem(LABOR_CATEGORY_KEY)).toBe('cat-1');
    expect(readLaborCategory()).toBe('cat-1');
    writeLaborCategory('');
    expect(readLaborCategory()).toBe('');
  });

  test('blocked storage changes nothing and throws nothing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readLaborCategory()).toBe('');
    expect(() => writeLaborCategory('cat-1')).not.toThrow();
  });
});

describe('searchParts', () => {
  const catalog = [
    { code: 'BOLT-M8', name: 'Hex bolt M8' },
    { code: 'SEAL-20', name: 'Shaft seal 20 mm' },
    { code: 'NUT-M8', name: 'Nut for bolts' },
  ];

  test('matches code or name, ignoring case, in catalog order', () => {
    expect(searchParts(catalog, 'bolt').map((p) => p.code)).toEqual(['BOLT-M8', 'NUT-M8']);
    expect(searchParts(catalog, ' SHAFT ').map((p) => p.code)).toEqual(['SEAL-20']);
    expect(searchParts(catalog, 'pump')).toEqual([]);
  });

  test('an empty search finds nothing; at most PART_SEARCH_LIMIT answers', () => {
    expect(searchParts(catalog, '  ')).toEqual([]);
    const many = Array.from({ length: PART_SEARCH_LIMIT + 5 }, (_, i) => ({
      code: `P-${i}`,
      name: 'Part',
    }));
    expect(searchParts(many, 'part')).toHaveLength(PART_SEARCH_LIMIT);
  });
});
