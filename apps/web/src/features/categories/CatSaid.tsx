import type { catParts } from './useCategories';

/** a category on a row: its name, and its main lighter beside it where there is one to say (#711) */
export function CatSaid({ said }: Readonly<{ said: ReturnType<typeof catParts> }>) {
  return (
    <>
      {said.name}
      {said.main && <span className="text-[12px] font-normal text-ink-4"> · {said.main}</span>}
    </>
  );
}
