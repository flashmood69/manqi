// Offline synchronization (ARCHITECTURE §10, DECISIONS A-13, B-06, B-81): the work package of
// `GET /sync/pull` and the command outbox of `POST /sync/push`.
//
// An op is `{ op_id, type, wo_id, payload, created_at }`. Its payload is the body of the online
// route that does the same thing, without `op_id` (the op's own id is used): the server parses
// it with that route's schema, so offline and online commands are validated alike.

import { z } from 'zod';
import type { CompletionSettings } from '../domain/completion.ts';
import type { InventorySettings } from '../domain/inventory.ts';
import type { WorkOrderSettings } from '../domain/workorder.ts';
import type { AssetDetail } from './assets.ts';
import type { SessionUser } from './auth.ts';
import type { AssetPart, Part, StockMovement } from './inventory.ts';
import type { Lookup } from './lookups.ts';
import type { Site } from './sites.ts';
import type { ChecklistItem, WoEvent, WorkOrder, WorkOrderListItem } from './work-orders.ts';

/**
 * The offline commands (B-06). The four transitions take the payload of
 * `POST /work-orders/:id/transition` without `transition`; the others:
 * - `add_note`: `POST /work-orders/:id/notes`;
 * - `log_labor`: `POST /work-orders/:id/labor`;
 * - `set_checklist_result`: `POST /work-orders/:id/checklist/:item_id/result` plus `item_id`;
 * - `consume_part`: `POST /work-orders/:id/parts` without `movement_type` (always `consume`);
 * - `attach_photo`: `POST /work-orders/:id/photos` (the file is uploaded first);
 * - `create_request`: `POST /work-requests` (no `wo_id`).
 */
export const SYNC_OP_TYPES = [
  'start',
  'hold',
  'resume',
  'add_note',
  'log_labor',
  'set_checklist_result',
  'consume_part',
  'attach_photo',
  'complete',
  'create_request',
] as const;
export type SyncOpType = (typeof SYNC_OP_TYPES)[number];

/** The ops that are work-order transitions, by their transition name (B-39). */
export const SYNC_TRANSITION_OPS = ['start', 'hold', 'resume', 'complete'] as const;

/** At most this many ops per push; the client sends the rest in the next one. */
export const SYNC_PUSH_MAX_OPS = 100;

export const syncOpSchema = z
  .object({
    op_id: z.uuid(),
    type: z.enum(SYNC_OP_TYPES),
    /** The work order; null exactly for `create_request`. */
    wo_id: z.uuid().nullable(),
    payload: z.record(z.string(), z.unknown()).default({}),
    /** When the device recorded the command (RFC 3339). */
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict()
  .superRefine((op, ctx) => {
    if ((op.type === 'create_request') !== (op.wo_id === null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['wo_id'],
        message:
          op.type === 'create_request'
            ? 'must be null for create_request'
            : 'is required for this op type',
      });
    }
  });
export type SyncOp = z.infer<typeof syncOpSchema>;

/**
 * `POST /sync/push`: the outbox in order, each `op_id` once. `user_id` names whose changes
 * they are: the server refuses them under another user's session (B-86), e.g. when someone
 * else signed in on this browser while the first user's page was still open.
 */
export const syncPushSchema = z
  .object({ user_id: z.uuid(), ops: z.array(syncOpSchema).min(1).max(SYNC_PUSH_MAX_OPS) })
  .strict()
  .superRefine((body, ctx) => {
    const seen = new Set<string>();
    body.ops.forEach((op, i) => {
      if (seen.has(op.op_id)) {
        ctx.addIssue({ code: 'custom', path: ['ops', i, 'op_id'], message: 'appears twice' });
      }
      seen.add(op.op_id);
    });
  });
export type SyncPush = z.infer<typeof syncPushSchema>;

/** What the server keeps of a processed op. */
export const SYNC_STORED_RESULTS = ['applied', 'rejected'] as const;
export type SyncStoredResult = (typeof SYNC_STORED_RESULTS)[number];

/** The error of a rejected op: the API error body of the online route. */
export type SyncOpError = { code: string; message: string; details: Record<string, unknown> };

/**
 * One op's answer (ARCHITECTURE §10): `applied` and `duplicate` leave the outbox; `rejected`
 * goes to "Needs attention" with the error and the work order as the server has it now (null
 * when there is none or the user can no longer see it).
 */
export type SyncOpResult =
  | { op_id: string; result: 'applied' | 'duplicate' }
  | { op_id: string; result: 'rejected'; error: SyncOpError; work_order: WorkOrder | null };

/**
 * The answer of a push: one result per op processed, in order. When the server fails (not a
 * rejection), processing stops: the ops after the last result were not processed and stay in
 * the outbox.
 */
export type SyncPushResponse = { results: SyncOpResult[] };

/** An asset of the work package with the last work orders on it. */
export type SyncAsset = AssetDetail & { recent_work_orders: WorkOrderListItem[] };

/** How many of each asset's latest work orders the work package carries. */
export const SYNC_ASSET_RECENT_WORK_ORDERS = 5;

/**
 * `GET /sync/pull`: the signed-in user's work package, replaced as a whole on the device.
 * `work_orders` are those assigned to the user and not finished (open, in progress, on hold);
 * their checklists, timelines and part movements are listed by `wo_id`.
 */
export type SyncPull = {
  server_time: string;
  user: SessionUser;
  sites: Site[];
  /** The settings the shared rules need offline (defaults until an admin screen stores them). */
  settings: {
    work_orders: WorkOrderSettings;
    completion: CompletionSettings;
    inventory: InventorySettings;
  };
  work_orders: WorkOrderListItem[];
  checklist_items: ChecklistItem[];
  events: WoEvent[];
  part_movements: StockMovement[];
  assets: SyncAsset[];
  /** The parts linked to each asset, with stock in its site (the parts picker, B-77). */
  asset_parts: (AssetPart & { asset_id: string })[];
  /** The active catalog, each part with its stock in the user's sites. */
  parts: Part[];
  /** Active lookups of every category. */
  lookups: Lookup[];
};
