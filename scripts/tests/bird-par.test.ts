/**
 * Medals and the par table in Node: the table matches the flight code and
 * leg data it was flown with, each head start follows the rule (the train
 * arrives at `PAR_RULE.train` times gold, never before the drop), silver is
 * `PAR_RULE.silver` times gold, both timed from the drop, bronze the
 * train's run from the timetable,
 * and the medal ladder.
 * Run with `npm run test:bird`; when the fingerprint check fails, fly par
 * again with `npm run par -- --write`.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LEGS } from '../../app/engine/bird/legs'
import { PAR_RULE, PAR_TABLE, headStartFor, headStartOf, medalFor, nextMedalFor, parOf } from '../../app/engine/bird/medals'
import { unpack, type TrackHeader } from '../../app/engine/data/unpack'
import { buildTrackLine } from '../../app/engine/track/line'
import { runBetween } from '../../app/engine/train/departures'
import { lineTimetable } from '../../app/engine/train/layout'
import { parFingerprint } from '../lib/par-fingerprint'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

check('the medal ratios are data: silver over gold, the train over silver', PAR_RULE.silver > 1 && PAR_RULE.train > PAR_RULE.silver, `${PAR_RULE.silver} and ${PAR_RULE.train}`)

const fingerprint = parFingerprint()
check('the par table was flown with today\'s flight code and leg data (else: npm run par -- --write)', PAR_TABLE.fingerprint === fingerprint, `${PAR_TABLE.fingerprint.slice(0, 12)} against ${fingerprint.slice(0, 12)}`)

const bytes = readFileSync(join(ROOT, 'public/data/track.bin'))
const line = buildTrackLine(unpack<TrackHeader>(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer))
const table = lineTimetable(line)

const raced = LEGS.filter((l) => l.race)
check('every raced leg has a par', raced.length > 0 && raced.every((l) => parOf(l.race!.id) !== null), raced.map((l) => l.race!.id).join(', '))
for (const leg of raced) {
  const par = PAR_TABLE.legs.find((l) => l.id === leg.race!.id)
  const fromDrop = parOf(leg.race!.id)
  if (!par || !fromDrop) continue
  check(`${par.id}: the race's par counts from the drop, the table's less the head start`, (['gold', 'silver', 'bronze'] as const).every((m) => Math.abs(fromDrop[m] - (par[m] - par.headStart)) < 1e-9), `gold ${fromDrop.gold.toFixed(2)} s`)
  check(`${par.id}: headStartOf gives the table's head start`, headStartOf(par.id) === par.headStart)
  const run = runBetween(table, leg.from, leg.to, 1)!
  check(`${par.id}: bronze is the train's run`, Math.abs(par.bronze - run) < 0.05, `${par.bronze} against ${run.toFixed(2)} s`)
  check(`${par.id}: the head start in legs.json is the par table's`, leg.race!.headStart === par.headStart, `${leg.race!.headStart} and ${par.headStart} s`)
  check(`${par.id}: the head start follows the rule`, par.headStart === headStartFor(run, par.drop, par.flight), `${par.headStart} s`)
  check(`${par.id}: gold is head start, drop and flight`, Math.abs(par.gold - (par.headStart + par.drop + par.flight)) < 0.02)
  check(`${par.id}: from the drop, silver is ${PAR_RULE.silver} times gold`, Math.abs(fromDrop.silver - fromDrop.gold * PAR_RULE.silver) < 0.02)
  check(`${par.id}: the ladder runs gold, silver, bronze`, par.gold < par.silver && par.silver < par.bronze, `${par.gold} ${par.silver} ${par.bronze}`)
  check(`${par.id}: from the drop, the train arrives at ${PAR_RULE.train} times gold, or as near as a head start of 0 allows`, par.headStart === 0 ? fromDrop.bronze / fromDrop.gold <= PAR_RULE.train + 1e-9 : Math.abs(fromDrop.bronze / fromDrop.gold - PAR_RULE.train) < 0.01, `${(fromDrop.bronze / fromDrop.gold).toFixed(3)}`)
}

{
  const par = { gold: 300, silver: 330, bronze: 360 }
  check('at or under gold wins gold', medalFor(300, par) === 'gold' && medalFor(250, par) === 'gold')
  check('between gold and silver wins silver', medalFor(300.1, par) === 'silver' && medalFor(330, par) === 'silver')
  check('before the train wins bronze, a tie with the train does not', medalFor(359.9, par) === 'bronze' && medalFor(360, par) === '')
  check('no time wins nothing', medalFor(NaN, par) === '')
  const toGold = nextMedalFor(300.8, par)
  check('silver says how far from gold', toGold.medal === 'gold' && Math.abs(toGold.margin - 0.8) < 1e-9)
  check('bronze says how far from silver', nextMedalFor(340, par).medal === 'silver' && Math.abs(nextMedalFor(340, par).margin - 10) < 1e-9)
  check('no medal says how far from bronze', nextMedalFor(365, par).medal === 'bronze' && Math.abs(nextMedalFor(365, par).margin - 5) < 1e-9)
  check('gold says nothing more', nextMedalFor(290, par).medal === '')
}

if (failures) {
  console.log(`\n${failures} failed`)
  process.exit(1)
}
console.log('\nall passed')
