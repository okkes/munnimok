// @ts-expect-error a build script without types
import { bundledCatalog } from '../scripts/gen-bundled-catalog.mjs';
import { expect, it } from 'vitest';
import committed from './generated/bundledCatalog.json';

it('the copy of the app\'s categories is up to date — node apps/admin/scripts/gen-bundled-catalog.mjs', () => {
  expect(committed).toEqual(bundledCatalog());
});
