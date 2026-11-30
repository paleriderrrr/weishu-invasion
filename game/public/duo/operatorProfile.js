import { loadPref } from '/duo/native/operator/public/js/store.js';
import { buildIndex } from '/duo/native/operator/public/js/data.js';
import { migrateSettings } from '/duo/native/operator/public/js/ui/loadoutSync.js';
import { LOADOUT_PREF, charKeyMap, entriesView, parseStoredByChar, parseStoredOps,
  sanitizeEntries, sanitizeOps } from '/duo/native/operator/public/js/ui/loadoutModel.js';
import { OWNERSHIP_PREF, notOwnedView, parseStoredOwnershipChars } from '/duo/native/operator/public/js/ui/ownershipModel.js';
import { diyPrefKey, parseStoredDiy } from '/duo/native/operator/public/js/ui/diyModel.js';
import { SKINS_PREF, parseStoredSkins } from '/duo/native/operator/public/js/ui/skins.js';
import { CARD_PREF, parseStoredCard } from '/duo/native/operator/public/js/ui/seatArt.js';
import { charPotentialChanges, cultivationCharIds } from '/duo/native/operator/shared/protocol.js';
import { LOBBY_DEFAULT_VERSION as version, versionById } from '/duo/native/operator/shared/versions.js';

const root = '/duo/native/operator';
async function table(name) {
  const response = await fetch(root + '/data/' + versionById(version).dir + name + '.json');
  if (!response.ok) throw new Error(response.status + ' ' + name);
  return response.json();
}

// The original match samples ownership and DIY when constructing each player's seat.
export async function operatorProfile() {
  await migrateSettings({ fetch: (url, options) => fetch(root + url, options) });
  const stored = loadPref(LOADOUT_PREF, null);
  const byChar = parseStoredByChar(stored);
  const ops = parseStoredOps(stored);
  const notOwned = parseStoredOwnershipChars(loadPref(OWNERSHIP_PREF, null));
  const profile = {
    'room.diy': { picks: parseStoredDiy(loadPref(diyPrefKey(version), null)) },
    'room.skins': { skins: parseStoredSkins(loadPref(SKINS_PREF, null)) },
    'room.card': { charId: parseStoredCard(loadPref(CARD_PREF, '')) },
  };
  const hasOps = Object.keys(ops).length > 0;
  if (notOwned.length || Object.keys(byChar).length || hasOps) {
    const [chess, backups] = await Promise.all([table('chess'), hasOps ? table('backups') : null]);
    const index = buildIndex('chess', chess);
    const map = charKeyMap([...index.values()]);
    const ids = cultivationCharIds(chess, backups);
    profile['room.ownership'] = { notOwned: notOwnedView(notOwned, map) };
    profile['room.loadout'] = {
      entries: sanitizeEntries(entriesView(byChar, map), id => index.get(id)),
      ops: sanitizeOps(ops, id => ids.has(id), id => charPotentialChanges({ chess, backups }, id)),
    };
  }
  return profile;
}
