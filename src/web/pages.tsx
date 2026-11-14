import { Link } from 'react-router';
import { t } from '../shared/i18n/index.ts';
import { Button } from './components/ui/button.tsx';
import type { Section } from './navigation.ts';

export function PlaceholderPage({ section }: { section: Section }) {
  return (
    <section className="mx-auto max-w-3xl p-6">
      <h1 className="text-2xl font-semibold">{t(section.label)}</h1>
      <p className="mt-2 text-muted-foreground">
        {t('placeholder.body', { milestone: section.milestone })}
      </p>
    </section>
  );
}

export function NotFoundPage() {
  return (
    <section className="mx-auto max-w-3xl p-6">
      <h1 className="text-2xl font-semibold">{t('not_found.title')}</h1>
      <p className="mt-2 text-muted-foreground">{t('not_found.body')}</p>
      <Button asChild className="mt-6">
        <Link to="/">{t('not_found.back')}</Link>
      </Button>
    </section>
  );
}
