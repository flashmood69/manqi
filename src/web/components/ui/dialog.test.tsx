// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test } from 'vitest';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog.tsx';

afterEach(cleanup);

/** ManQI's pattern: an ordinary button mounts the dialog, closing unmounts it. */
function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Add part
      </button>
      {open && (
        <Dialog open onOpenChange={(next) => !next && setOpen(false)}>
          <DialogContent>
            <DialogTitle>New part</DialogTitle>
            <DialogDescription>Details</DialogDescription>
            <input aria-label="Code" />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

test('closing a dialog gives the focus back to the button that opened it (B-108)', async () => {
  render(<Page />);
  const opener = screen.getByRole('button', { name: 'Add part' });
  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(opener));
});
