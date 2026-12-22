import { LOCALES } from '@/i18n';
import { localDate } from '@/domain/periods';
import type { Lang } from '@/i18n';

export const uncoveredDateText = (since: string, lang: Lang): string =>
  since ? localDate(since).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
