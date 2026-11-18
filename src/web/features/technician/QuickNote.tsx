// A note on the execute screen (WO-04, B-42, B-77): a large box and phrase chips; a tap adds the
// phrase, which the technician can still edit before sending. The note keeps its op_id until it
// is saved, so a retry after an error is not recorded twice.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type RefObject, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import { Button } from '../../components/ui/button.tsx';
import { Label } from '../../components/ui/input.tsx';
import { useQueueOp } from '../../offline/useQueueOp.ts';
import { WO_KEY } from '../workorders/common.tsx';
import { TEXTAREA_CLASS, transitionError } from '../workorders/WorkOrderDetailPage.tsx';
import { appendPhrase, QUICK_NOTES } from './quick.ts';

export function QuickNote({
  woId,
  text,
  setText,
  textareaRef,
}: {
  woId: string;
  text: string;
  setText: (update: (text: string) => string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const queryClient = useQueryClient();
  const queue = useQueueOp();
  const [opId, setOpId] = useState(newId);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const add = useMutation({
    mutationFn: () => queue({ opId, type: 'add_note', woId, payload: { body: text } }),
    // Saved on the device (B-83).
    networkMode: 'always',
    onSuccess: () => {
      setText(() => '');
      setOpId(newId());
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: [...WO_KEY, woId, 'events'] });
    },
    onError: (err) => setError(transitionError(err)),
  });

  return (
    <section className="mt-6" aria-labelledby="tech-note">
      <h2 id="tech-note" className="text-lg font-semibold">
        {t('wo.note_label')}
      </h2>
      <form
        className="mt-2 grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          add.mutate();
        }}
      >
        <ul className="flex flex-wrap gap-2" aria-label={t('tech.quick_notes')}>
          {QUICK_NOTES.map((key) => (
            <li key={key}>
              <Button
                type="button"
                variant="outline"
                className="h-11 rounded-full"
                onClick={() => {
                  setSaved(false);
                  setText((current) => appendPhrase(current, t(key)));
                }}
              >
                {t(key)}
              </Button>
            </li>
          ))}
        </ul>
        <Label htmlFor="tech-note-body" className="sr-only">
          {t('wo.note_label')}
        </Label>
        <textarea
          id="tech-note-body"
          ref={textareaRef}
          value={text}
          maxLength={4000}
          rows={3}
          onChange={(e) => {
            setSaved(false);
            setText(() => e.target.value);
          }}
          className={`${TEXTAREA_CLASS} text-base`}
        />
        <Button
          type="submit"
          variant="outline"
          className="h-12 text-base"
          disabled={text.trim() === '' || add.isPending}
        >
          {add.isPending ? t('common.saving') : t('wo.note_add')}
        </Button>
      </form>
      <p role="status" className="mt-1 text-sm text-muted-foreground">
        {saved ? t('tech.note_saved') : ''}
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
