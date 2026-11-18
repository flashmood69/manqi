// What an offline change was, in words (DECISIONS B-85): for the "Needs attention" list and for
// Copy, so the technician can enter a refused change again elsewhere. Pure: names come from the
// work package passed in.

import { type MessageKey, t } from '../../shared/i18n/index.ts';
import type { SyncOp } from '../../shared/schemas/sync.ts';

export type SummaryNames = {
  parts: readonly { id: string; code: string; unit_code: string }[];
  lookups: readonly { id: string; label: string }[];
  steps: readonly { id: string; label: string }[];
};

const TRANSITION_KEY = {
  start: 'wo.transition.start',
  hold: 'wo.transition.hold',
  resume: 'wo.transition.resume',
  complete: 'wo.transition.complete',
} as const satisfies Record<string, MessageKey>;

const HOLD_KEY: Record<string, MessageKey> = {
  parts: 'wo.hold.parts',
  access: 'wo.hold.access',
  other: 'wo.hold.other',
};

const RESULT_KEY: Record<string, MessageKey> = {
  ok: 'wo.result.ok',
  not_ok: 'wo.result.not_ok',
  n_a: 'wo.result.n_a',
};

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** One line (a note keeps its own lines) saying what `op` did. */
export function opSummary(op: SyncOp, names: SummaryNames): string {
  const p = op.payload;
  switch (op.type) {
    case 'start':
    case 'hold':
    case 'resume':
    case 'complete': {
      const details = [
        op.type === 'hold' && typeof p.hold_reason === 'string' ? HOLD_KEY[p.hold_reason] : null,
      ]
        .filter((key): key is MessageKey => key != null)
        .map((key) => t(key));
      const reason = text(p.reason);
      if (reason) details.push(reason);
      const action = t(TRANSITION_KEY[op.type]);
      return details.length === 0
        ? t('sync.op.status', { action })
        : t('sync.op.status_with', { action, details: details.join(' – ') });
    }
    case 'add_note':
      return t('sync.op.note', { body: text(p.body) ?? '' });
    case 'log_labor': {
      const category = names.lookups.find((l) => l.id === p.labor_category_id)?.label;
      const minutes = Number(p.minutes);
      return category
        ? t('sync.op.labor_category', { minutes, category })
        : t('sync.op.labor', { minutes });
    }
    case 'set_checklist_result': {
      const step = names.steps.find((s) => s.id === p.item_id)?.label ?? t('sync.op.step');
      const result =
        p.result === 'value' ? String(p.value) : t(RESULT_KEY[String(p.result)] ?? 'wo.result.ok');
      return t('sync.op.result', { step, result });
    }
    case 'consume_part': {
      const part = names.parts.find((x) => x.id === p.part_id);
      return t('sync.op.part', {
        quantity: Number(p.quantity),
        unit: part?.unit_code ?? '',
        part: part?.code ?? t('sync.op.unknown_part'),
      }).replace(/ {2,}/g, ' ');
    }
    case 'attach_photo':
      return t('sync.op.photo');
    case 'create_request':
      return t('sync.op.request', { description: text(p.description) ?? '' });
  }
}

/** Why the server refused a change, in words, by its error code; null: use its own message. */
export function rejectionReason(code: string): string | null {
  const key = (
    {
      WO_CLOSED: 'sync.reason.closed',
      WO_INVALID_TRANSITION: 'sync.reason.transition',
      FORBIDDEN: 'sync.reason.forbidden',
      NOT_FOUND: 'sync.reason.not_found',
      INSUFFICIENT_STOCK: 'sync.reason.stock',
      WO_COMPLETION_INCOMPLETE: 'sync.reason.incomplete',
      WO_NO_ASSIGNEE: 'sync.reason.forbidden',
      VALIDATION_FAILED: 'sync.reason.invalid',
      PAYLOAD_TOO_LARGE: 'sync.reason.photo_too_large',
      UNSUPPORTED_MEDIA_TYPE: 'sync.reason.photo_unreadable',
      FILE_ID_TAKEN: 'sync.reason.photo_taken',
    } as Record<string, MessageKey>
  )[code];
  return key ? t(key) : null;
}
