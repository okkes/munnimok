import { useMemo } from 'react';
import { useLinePreferences } from '@/application/linePreferences';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import type { LineReading } from '@/domain/linePreferences';
import type { Catalog } from '@/features/categories/useCategories';

/** how the active space reads a receipt's lines; undefined until what its people corrected is known */
export function useLineReading(cats: Catalog): LineReading | undefined {
  const preferences = useLinePreferences();
  return useMemo(() => preferences && { known: (catId: string) => catId !== UNCATEGORIZED_ID && cats.byId(catId).id === catId, preferences }, [cats, preferences]);
}
