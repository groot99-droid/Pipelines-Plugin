// The join the pages read.
//
//   node web/scripts/build-scenes.mjs [--overnight] [--require-media] [--room3d <folder>]
//
// Reads, all under web/site/src/data: scene-catalogue.json, delivery.snapshot.json, stills-keep.json,
// delivery.standin.json (the copies the overnight check looked at), overnight-ok.json
// and still-sizes.json (made by resize-stills.mjs). Writes scenes.json.
//
// Each scene gets a state:
//   ready                 the delivery says ready and lists stills: the ones in stills-keep.json are carried, in
//                         that order and with those captions (a scene that is not in it carries its first five);
//   in-production-cover   not ready, but the overnight check rated at least one of its stills ok:
//                         that one still is carried as the cover, nothing else;
//   in-production-slate   no usable still: a title slate.
// Held scenes (the esc family man-eater) are always slates and carry no still.
//
// --overnight      read <room3d>/refine/qwen/tonight.jsonl again and rewrite overnight-ok.json.
//                  Without it the committed file is used, so a later check run cannot move covers.
// --require-media  drop every still that has no resized file yet (use before a publish).
import { join } from 'node:path';
import { DATA, args, room3dDir, fail, exists, readJson } from './lib/common.mjs';
import { olderThanDelivery } from './lib/blends.mjs';
import { FILES, freezeOvernight, loadInputs, writeScenes, writeJson } from './lib/scenes.mjs';

const a = args();
try {
  if (a.overnight || !exists(FILES.overnight)) {
    const frozen = freezeOvernight(room3dDir(a));
    if (!frozen) fail('STOPPED: no overnight check found under the room-3d folder (refine/qwen/tonight.jsonl). Set HUB_ROOM3D or --room3d.');
    writeJson(FILES.overnight, frozen);
    console.log(`overnight-ok.json: ${Object.keys(frozen.scenes).length} scenes with at least one still rated ok`);
  }
  writeScenes(loadInputs(), { requireMedia: Boolean(a['require-media']) });
  const [blends, delivery] = ['blends', 'delivery'].map((n) => join(DATA, `${n}.snapshot.json`));
  const older = exists(blends) && exists(delivery) ? olderThanDelivery(readJson(blends), readJson(delivery)) : '';
  if (older) console.log(`WARNING: ${older}`);
} catch (e) {
  fail(`STOPPED: scenes.json not written: ${e.message}`);
}
