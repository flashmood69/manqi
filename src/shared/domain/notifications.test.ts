import { describe, expect, test } from 'vitest';
import {
  alertFiredRecipients,
  recategorizedRecipients,
  recipients,
  type WoNotificationState,
  workOrderNotifications,
} from './notifications.ts';

const TIM = 'u-tim';
const TESS = 'u-tess';
const MIA = 'u-mia';
const MAX = 'u-max';
const MANAGERS = [MIA, MAX];

function wo(assignee_id: string | null, priority: WoNotificationState['priority'] = 'medium') {
  return { assignee_id, priority };
}

function plans(
  before: WoNotificationState | null,
  after: WoNotificationState,
  actorId: string | null = MIA,
) {
  return workOrderNotifications({ before, after, actorId, siteManagerIds: MANAGERS });
}

test('recipients: unique, sorted, without the actor', () => {
  expect(recipients(['b', 'a', 'b', 'c'], 'c')).toEqual(['a', 'b']);
  expect(recipients(['a'], null)).toEqual(['a']);
});

describe('work orders', () => {
  test('created unassigned and not critical: nothing', () => {
    expect(plans(null, wo(null))).toEqual([]);
  });

  test('created or edited with an assignee: the assignee', () => {
    expect(plans(null, wo(TIM))).toEqual([{ kind: 'wo_assigned', user_ids: [TIM] }]);
    expect(plans(wo(null), wo(TIM))).toEqual([{ kind: 'wo_assigned', user_ids: [TIM] }]);
    expect(plans(wo(TESS), wo(TIM))).toEqual([{ kind: 'wo_assigned', user_ids: [TIM] }]);
  });

  test('unassigning, or another change with the same assignee: nothing', () => {
    expect(plans(wo(TIM), wo(null))).toEqual([]);
    expect(plans(wo(TIM, 'high'), wo(TIM, 'low'))).toEqual([]);
  });

  test('becoming Critical: the assignee and the site managers, not the actor', () => {
    expect(plans(wo(TIM, 'high'), wo(TIM, 'critical'))).toEqual([
      { kind: 'wo_critical', user_ids: [MAX, TIM] },
    ]);
    expect(plans(null, wo(null, 'critical'), null)).toEqual([
      { kind: 'wo_critical', user_ids: [MAX, MIA] },
    ]);
  });

  test('staying Critical tells nobody again', () => {
    expect(plans(wo(TIM, 'critical'), wo(TIM, 'critical'))).toEqual([]);
  });

  test('assigned and made Critical at once: both events', () => {
    expect(plans(wo(null, 'medium'), wo(TIM, 'critical'))).toEqual([
      { kind: 'wo_assigned', user_ids: [TIM] },
      { kind: 'wo_critical', user_ids: [MAX, TIM] },
    ]);
  });

  test('an event whose only recipient is the actor is dropped', () => {
    const solo = workOrderNotifications({
      before: null,
      after: wo(null, 'critical'),
      actorId: MIA,
      siteManagerIds: [MIA],
    });
    expect(solo).toEqual([]);
    expect(plans(null, wo(TIM), TIM)).toEqual([]);
  });
});

describe('recategorized requests', () => {
  test('only the people newly responsible, not the actor', () => {
    expect(recategorizedRecipients({ before: [MIA], after: [MAX, MIA], actorId: null })).toEqual([
      MAX,
    ]);
    expect(recategorizedRecipients({ before: [MIA], after: [MAX], actorId: MAX })).toEqual([]);
    expect(recategorizedRecipients({ before: MANAGERS, after: MANAGERS, actorId: null })).toEqual(
      [],
    );
  });
});

describe('alert fired', () => {
  test('the site managers, and the assignee of the alert work order', () => {
    expect(alertFiredRecipients({ siteManagerIds: MANAGERS, woAssigneeId: null })).toEqual([
      MAX,
      MIA,
    ]);
    expect(alertFiredRecipients({ siteManagerIds: MANAGERS, woAssigneeId: TIM })).toEqual([
      MAX,
      MIA,
      TIM,
    ]);
  });

  test('a manager assigned to the work order is told once', () => {
    expect(alertFiredRecipients({ siteManagerIds: MANAGERS, woAssigneeId: MIA })).toEqual([
      MAX,
      MIA,
    ]);
  });
});
