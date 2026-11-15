import { t } from '../../shared/i18n/index.ts';
import { ApiError } from '../lib/api.ts';

/** The message for a failed save; `codeTaken` is the screen's own text for CODE_TAKEN. */
export function saveErrorMessage(err: unknown, codeTaken: string): string {
  if (!(err instanceof ApiError)) return t('common.error.generic');
  switch (err.code) {
    case 'CODE_TAKEN':
      return codeTaken;
    case 'VERSION_CONFLICT':
      return t('common.error.version');
    case 'VALIDATION_FAILED':
      return t('common.error.invalid');
    case 'NETWORK':
      return t('common.error.network');
    default:
      return t('common.error.generic');
  }
}
