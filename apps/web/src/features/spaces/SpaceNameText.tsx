import { useLang } from '@/i18n';
import type { TFunc, TranslationKey } from '@/i18n';
import type { SpaceName } from '@/application/spaceNames';

type AnsweredName = Exclude<SpaceName, { state: 'loading' }>;

/** the words for a space a read already answered for: its name, or "another space" when it has none to show */
export const answeredSpaceName = (name: string | undefined, t: TFunc): string => name ?? t('events.share.anotherSpace');

const wordsOf = (name: AnsweredName, t: TFunc): string => answeredSpaceName(name.state === 'named' ? name.name : undefined, t);

// a mark no translation holds: the sentence is split there and the placeholder stands in its place
const MARK = '\u0000';

/** where the name will be: one line high so the line keeps its height when the name comes; a screen reader hears
 *  that it is loading, or the sentence around it would have a hole */
function NamePlaceholder() {
  const { t } = useLang();
  return (
    <span
      role="img"
      aria-label={t('pwa.screenLoading')}
      data-testid="space-name-loading"
      className="inline-block h-[0.85em] w-[4.5em] max-w-full rounded-full bg-current align-[-0.05em] opacity-20"
    />
  );
}

/** another space's name, or the placeholder while it is read */
export function SpaceNameText({ name }: Readonly<{ name: SpaceName }>) {
  const { t } = useLang();
  if (name.state === 'loading') return <NamePlaceholder />;
  return <>{wordsOf(name, t)}</>;
}

function WithPlaceholders({ parts }: Readonly<{ parts: readonly string[] }>) {
  const [head, ...rest] = parts;
  return (
    <>
      {head}
      {rest.length > 0 && (
        <>
          <NamePlaceholder />
          <WithPlaceholders parts={rest} />
        </>
      )}
    </>
  );
}

/** a sentence whose {space} is another space's name: the rest of it reads at once, the name follows when it is read */
export function SpaceSentence({ k, name }: Readonly<{ k: TranslationKey; name: SpaceName }>) {
  const { t } = useLang();
  if (name.state === 'loading') return <WithPlaceholders parts={t(k, { space: MARK }).split(MARK)} />;
  return <>{t(k, { space: wordsOf(name, t) })}</>;
}
