// "Install app" in the app shell's account area (DECISIONS B-76): a button where the browser
// can install ManQI, the Share → Add to Home Screen steps on iPhone and iPad, else nothing.

import { Download, Share } from 'lucide-react';
import { t } from '../../shared/i18n/index.ts';
import { promptInstall, useInstallMode } from './install.ts';

export function InstallApp() {
  const mode = useInstallMode();
  if (mode === 'prompt') {
    return (
      <button
        type="button"
        onClick={() => void promptInstall()}
        className="flex min-h-11 items-center gap-3 rounded-md px-3 text-sm hover:bg-sidebar-accent"
      >
        <Download className="size-5" aria-hidden />
        {t('install.button')}
      </button>
    );
  }
  if (mode === 'ios') {
    return (
      <p className="flex items-start gap-3 px-3 py-2 text-sm text-muted-foreground">
        <Share className="mt-0.5 size-5 shrink-0" aria-hidden />
        {t('install.ios')}
      </p>
    );
  }
  return null;
}
