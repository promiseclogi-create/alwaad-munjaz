import { useTranslation } from 'react-i18next';
import { Hammer, Lock, SearchX } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { EmptyState, PageHeader } from '../components/ui';
import { PLANNED_ROUTES } from '../layout/nav';

export function Forbidden() {
  const { t } = useTranslation();
  return <div className="card"><EmptyState icon={<Lock className="size-10" />} title={t('forbidden.title')} body={t('forbidden.body')} /></div>;
}

export function NotFound() {
  const { t } = useTranslation();
  return <div className="card"><EmptyState icon={<SearchX className="size-10" />} title={t('notFound.title')} /></div>;
}

/** Honest placeholder for modules scheduled in a later build phase. */
export function Planned() {
  const { t, i18n } = useTranslation();
  const { pathname } = useLocation();
  const item = PLANNED_ROUTES.find((r) => r.path === pathname);
  const phase = i18n.language === 'ar' ? `المرحلة ${item?.phase}` : `Phase ${item?.phase}`;
  return (
    <>
      <PageHeader title={item ? t(`nav.${item.key}`) : ''} />
      <div className="card"><EmptyState icon={<Hammer className="size-10" />} title={t('planned.title')} body={t('planned.body', { phase })} /></div>
    </>
  );
}
