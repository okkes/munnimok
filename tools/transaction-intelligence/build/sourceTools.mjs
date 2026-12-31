import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './app.mjs';
import { isVouched, sorted } from './check.mjs';
import { personIn } from './persons.mjs';

/** a file of a download, which lies outside the repository and is only ever read */
export function readDownload(...parts) {
  const folder = process.env.MUNNI_TI_DOWNLOADS;
  if (!folder) throw new Error('MUNNI_TI_DOWNLOADS has to name the folder the downloads are in');
  return fs.readFileSync(path.join(folder, ...parts), 'utf8').replace(/^\uFEFF/, '');
}

export const isRun = (url) => process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(url);

export const jsonLines = (entries) => entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');

/** writes what a script made, sorted; a name that looks like a person and that no public record vouches for stays out */
export async function writeEntries(url, make) {
  const app = await openApp();
  try {
    const folder = path.dirname(fileURLToPath(url));
    for (const [file, kind, entries] of make(app)) {
      const kept = entries.filter((entry) => kind === 'processor' || isVouched(entry) || !personIn(entry.name, app));
      const target = path.resolve(folder, file);
      fs.writeFileSync(target, jsonLines(sorted(kept, kind, app)));
      console.log(`${file}: ${kept.length} entries, ${entries.length - kept.length} left out for looking like a person`);
    }
  } finally {
    await app.close();
  }
}

// what a chain also has: its pumps, its cash machine, its lockers. The first of these that a brand has counts only when
// it has nothing else
const SIDELINES = [
  'amenity=fuel', 'shop=convenience', 'shop=kiosk', 'amenity=charging_station', 'man_made=charge_point', 'amenity=car_wash',
  'amenity=post_office', 'amenity=post_depot', 'amenity=parcel_locker', 'amenity=vending_machine', 'amenity=atm',
  'amenity=recycling', 'amenity=waste_basket', 'advertising=totem',
];

// a welfare organisation that also runs a nursery is not a nursery
const WHOLES = ['office=association', 'amenity=social_facility'];

/** the kinds of business one brand is, of all the kinds a map gives it */
export function mainTypes(types) {
  const whole = WHOLES.find((type) => types.includes(type));
  if (whole) return [whole];
  const own = [...new Set(types)].filter((type) => !SIDELINES.includes(type));
  if (own.length > 0) return own.sort();
  return [SIDELINES.find((type) => types.includes(type))];
}
