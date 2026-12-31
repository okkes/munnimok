/**
 * The version of a category tree: a fingerprint of which ids there are and which main each belongs to. Names, icons and
 * the order they are listed in say nothing about where a payment is filed, so they do not change it.
 */
export function treeVersion(categories: readonly { id: string; parentId?: string }[]): string {
  const lines = categories.map((cat) => `${cat.id}<${cat.parentId ?? ''}`);
  lines.sort();
  // FNV-1a over UTF-16 units: the same few lines in every engine, with no asynchronous digest
  let hash = 0x811c9dc5;
  for (const char of lines.join('\n')) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}
