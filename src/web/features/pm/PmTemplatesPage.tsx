// Preventive maintenance › Templates: reusable task content with checklist steps and estimated
// minutes (PRD PM-03, DECISIONS B-55, B-56). Admins and Managers create, edit, archive and
// restore; Technicians read. The server enforces both.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { can } from '../../../shared/domain/permissions.ts';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { ListResponse } from '../../../shared/schemas/common.ts';
import { PM_TEMPLATE_MAX_STEPS, type PmTemplate } from '../../../shared/schemas/pm.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { ExportButtons } from '../../admin/ImportExport.tsx';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { useSession } from '../../session.tsx';

const PM_TEMPLATES_KEY = ['pm-templates'] as const;

/** One checklist step being edited. */
type StepRow = { uid: string; label: string; is_required: boolean };

function saveError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'NAME_TAKEN') return t('pm_templates.name_taken');
  return saveErrorMessage(err, t('common.error.generic'));
}

function actionError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'TEMPLATE_IN_USE') {
    return t('pm_templates.in_use', { count: Number(err.details.schedule_count ?? 0) });
  }
  return saveErrorMessage(err, t('common.error.generic'));
}

function StepEditor({
  row,
  index,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  row: StepRow;
  index: number;
  count: number;
  onChange: (row: StepRow) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const id = `step-${row.uid}`;
  return (
    <fieldset className="grid gap-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">
        {t('pm_templates.step_n', { n: index + 1 })}
      </legend>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-label`}>{t('pm_templates.step_label')}</Label>
        <Input
          id={`${id}-label`}
          value={row.label}
          onChange={(e) => onChange({ ...row, label: e.target.value })}
          required
        />
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={row.is_required}
          onChange={(e) => onChange({ ...row, is_required: e.target.checked })}
          className="size-4"
        />
        {t('pm_templates.step_required')}
      </label>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={index === 0}
          onClick={() => onMove(index - 1)}
        >
          {t('pm_templates.move_up')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={index === count - 1}
          onClick={() => onMove(index + 1)}
        >
          {t('pm_templates.move_down')}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onRemove}>
          {t('pm_templates.remove_step')}
        </Button>
      </div>
    </fieldset>
  );
}

function PmTemplateDialog({
  template,
  readOnly,
  onClose,
}: {
  template: PmTemplate | null;
  readOnly: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [form, setForm] = useState({
    name: template?.name ?? '',
    description: template?.description ?? '',
    estimated_minutes: template?.estimated_minutes?.toString() ?? '',
  });
  const [steps, setSteps] = useState<StepRow[]>(() =>
    (template?.checklist ?? []).map((s) => ({ uid: newId(), ...s })),
  );
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const minutes = form.estimated_minutes.trim();
      const fields = {
        name: form.name,
        description: form.description,
        checklist: steps.map((s) => ({ label: s.label, is_required: s.is_required })),
        estimated_minutes: minutes === '' ? null : Number(minutes),
      };
      return template
        ? api<PmTemplate>(`/pm-templates/${template.id}`, {
            method: 'PATCH',
            body: { version: template.version, ...fields },
          })
        : api<PmTemplate>('/pm-templates', { method: 'POST', body: { op_id: opId, ...fields } });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PM_TEMPLATES_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: PM_TEMPLATES_KEY });
      }
      setError(saveError(err));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  function move(from: number, to: number) {
    const next = [...steps];
    const [row] = next.splice(from, 1);
    if (row) next.splice(to, 0, row);
    setSteps(next);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>{template ? template.name : t('pm_templates.new_title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('pm_templates.body')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <fieldset disabled={readOnly} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="pm-template-name">{t('pm_templates.name')}</Label>
              <Input
                id="pm-template-name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                aria-describedby="pm-template-name-hint"
                required
              />
              <p id="pm-template-name-hint" className="text-sm text-muted-foreground">
                {t('pm_templates.name_hint')}
              </p>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="pm-template-description">{t('pm_templates.description')}</Label>
              <textarea
                id="pm-template-description"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                rows={4}
                maxLength={4000}
                className="rounded-md border bg-background px-3 py-2 text-base disabled:bg-muted md:text-sm"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="pm-template-minutes">{t('pm_templates.estimated_minutes')}</Label>
              <Input
                id="pm-template-minutes"
                type="number"
                inputMode="numeric"
                min={0}
                max={60000}
                step={1}
                value={form.estimated_minutes}
                onChange={(e) => setForm({ ...form, estimated_minutes: e.target.value })}
                className="max-w-40"
              />
            </div>
            <div className="grid gap-3">
              <h2 className="text-base font-semibold">{t('pm_templates.checklist')}</h2>
              <p className="text-sm text-muted-foreground">{t('pm_templates.checklist_hint')}</p>
              {readOnly && steps.length === 0 && (
                <p className="text-sm text-muted-foreground">{t('pm_templates.no_steps')}</p>
              )}
              {steps.map((row, index) => (
                <StepEditor
                  key={row.uid}
                  row={row}
                  index={index}
                  count={steps.length}
                  onChange={(next) => setSteps(steps.map((s) => (s.uid === row.uid ? next : s)))}
                  onMove={(to) => move(index, to)}
                  onRemove={() => setSteps(steps.filter((s) => s.uid !== row.uid))}
                />
              ))}
              {!readOnly && (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={steps.length >= PM_TEMPLATE_MAX_STEPS}
                    onClick={() =>
                      setSteps([...steps, { uid: newId(), label: '', is_required: false }])
                    }
                  >
                    {t('pm_templates.add_step')}
                  </Button>
                </div>
              )}
            </div>
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {readOnly ? t('pm_templates.close') : t('common.cancel')}
            </Button>
            {!readOnly && (
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? t('common.saving') : t('common.save')}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PmTemplateList({ showArchived, manage }: { showArchived: boolean; manage: boolean }) {
  const queryClient = useQueryClient();
  const [opened, setOpened] = useState<PmTemplate | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const templates = useQuery({
    queryKey: [...PM_TEMPLATES_KEY, { showArchived }],
    queryFn: () =>
      api<ListResponse<PmTemplate>>(`/pm-templates?include_archived=${showArchived}&limit=1000`),
  });

  const archive = useMutation({
    mutationFn: ({ template, archived }: { template: PmTemplate; archived: boolean }) =>
      api<PmTemplate>(`/pm-templates/${template.id}/${archived ? 'archive' : 'restore'}`, {
        method: 'POST',
      }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: PM_TEMPLATES_KEY });
    },
    onError: (err) => setError(actionError(err)),
  });

  const items = templates.data?.items ?? [];

  return (
    <div className="mt-4">
      {manage && <Button onClick={() => setOpened(null)}>{t('pm_templates.add')}</Button>}
      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}
      {templates.isPending && <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>}
      {templates.isError && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      )}
      {templates.data && items.length === 0 && (
        <p className="mt-4 text-muted-foreground">{t('pm_templates.empty')}</p>
      )}
      {items.length > 0 && (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>{t('pm_templates.name')}</TableHead>
              <TableHead>{t('pm_templates.steps')}</TableHead>
              <TableHead>{t('pm_templates.estimated_minutes')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((template) => (
              <TableRow key={template.id}>
                <TableCell className="font-medium">{template.name}</TableCell>
                <TableCell>{template.checklist.length}</TableCell>
                <TableCell>
                  {template.estimated_minutes === null
                    ? '—'
                    : t('wo.minutes', { count: template.estimated_minutes })}
                </TableCell>
                <TableCell>
                  {template.archived_at ? t('common.archived') : t('common.active')}
                </TableCell>
                <TableCell className="space-x-2 text-right whitespace-nowrap">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setOpened(template)}
                    aria-label={`${manage ? t('common.edit') : t('pm_templates.view')} ${template.name}`}
                  >
                    {manage ? t('common.edit') : t('pm_templates.view')}
                  </Button>
                  {manage && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={archive.isPending}
                      onClick={() => archive.mutate({ template, archived: !template.archived_at })}
                      aria-label={`${template.archived_at ? t('common.restore') : t('common.archive')} ${template.name}`}
                    >
                      {template.archived_at ? t('common.restore') : t('common.archive')}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {opened !== undefined && (
        <PmTemplateDialog
          template={opened}
          readOnly={!manage}
          onClose={() => setOpened(undefined)}
        />
      )}
    </div>
  );
}

export function PmTemplatesPage() {
  const { user } = useSession();
  const [showArchived, setShowArchived] = useState(false);

  if (!can(user, 'pm_templates.view')) {
    return <p className="p-6">{t('admin.not_allowed')}</p>;
  }

  return (
    <section className="mx-auto max-w-4xl p-6">
      <p className="text-sm">
        <Link to="/pm" className="underline">
          {t('nav.pm')}
        </Link>
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('pm_templates.title')}</h1>
        <ExportButtons path={`/pm-templates?include_archived=${showArchived}`} />
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={showArchived}
          onChange={(e) => setShowArchived(e.target.checked)}
          className="size-4"
        />
        {t('common.show_archived')}
      </label>
      <PmTemplateList showArchived={showArchived} manage={can(user, 'pm_templates.manage')} />
    </section>
  );
}

/** The PM section's start page; the schedule list and forecast come with the next M6 tasks. */
export function PmPage() {
  const { user } = useSession();
  return (
    <section className="mx-auto max-w-3xl p-6">
      <h1 className="text-2xl font-semibold">{t('nav.pm')}</h1>
      {can(user, 'pm_templates.view') ? (
        <ul className="mt-4 grid gap-3">
          <li>
            <Link to="/pm/templates" className="block rounded-md border p-4 hover:bg-muted">
              <span className="font-medium">{t('pm_templates.title')}</span>
              <span className="mt-1 block text-sm text-muted-foreground">
                {t('pm_templates.body')}
              </span>
            </Link>
          </li>
        </ul>
      ) : (
        <p className="mt-4">{t('admin.not_allowed')}</p>
      )}
    </section>
  );
}
