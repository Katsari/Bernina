/**
 * The race leg's rules in Node: every phase change from the start perch
 * to the results, the timer from the race train's departure, the split,
 * the finish gate, landing short, a false start, leaving the course and
 * retry. Run with `npm run test:bird`.
 */
import { LegRace, inGate, trainSecondsNear, type RaceCourse, type RacerView } from '../../app/engine/bird/leg-race'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/** A straight 3 km leg down +Z; the train runs it at 10 m/s, standing at the finish after 300 s. */
function course(): RaceCourse {
  const n = 301
  const trackX = new Float64Array(n)
  const trackZ = new Float64Array(n)
  const trackSeconds = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    trackX[i] = 0
    trackZ[i] = i * 10
    trackSeconds[i] = i
  }
  return {
    id: 'test',
    from: 'A',
    to: 'B',
    headStart: 20,
    trainRun: 300,
    perch: { x: 15, y: 5, z: 0, heading: 0 },
    gate: { x: 0, z: 3000, ground: 0, alongX: 0, alongZ: 1, halfLength: 60, halfWidth: 10, height: 30 },
    trackX,
    trackZ,
    trackSeconds,
  }
}

const c = course()
const onPerch: RacerView = { x: c.perch.x, y: c.perch.y, z: c.perch.z, landed: true }
const DEPART = 50000

check('the gate holds a point on the platform under 30 m', inGate(c.gate, 3, 12, 3040))
check('the gate leaves out a point over 30 m, past its end or beside it', !inGate(c.gate, 0, 31, 3000) && !inGate(c.gate, 0, 5, 3070) && !inGate(c.gate, 11, 5, 3000))
check('the train reaches 1.5 km after 150 s, read beside the track', Math.abs(trainSecondsNear(c, 40, 1500) - 150) < 1e-9)
check('between samples it interpolates', Math.abs(trainSecondsNear(c, 0, 1504) - 150.4) < 1e-9)

{
  const race = new LegRace()
  check('a new race is off', race.phase === 'off')
  race.ready(DEPART, 0)
  check('ready is refused without a perch', race.phase === 'off')
  race.onPerch(c)
  check('landing on the start perch shows the card', race.phase === 'perch' && race.course === c)
  race.leftPerch()
  check('flying off the perch with the card up goes back to free flight', race.phase === 'off')
}

{
  const race = new LegRace()
  race.onPerch(c)
  const START = DEPART + c.headStart
  check('getting ready starts the race at the end of the head start', race.ready(DEPART, 3) && race.phase === 'ready' && race.unit === 3 && race.time === 0)
  check('the eagle drops on the first step, with no wait', race.update(START, onPerch) === 'drop' && race.phase === 'racing' && race.time === 0)
  const flying: RacerView = { x: 5, y: 20, z: 1000, landed: false }
  race.update(START + 60, flying)
  check('the timer runs on the train clock from the drop', race.time === 60 && race.sinceDeparture === 80)
  check('the split: 20 s ahead where the train passes at 100 s', Math.abs(race.split - 20) < 1e-9, `${race.split}`)
  race.update(START + 100, flying)
  check('the split goes negative while behind', Math.abs(race.split + 20) < 1e-9, `${race.split}`)
  check('a pause holds the timer: the same clock gives the same time', race.update(START + 100, flying) === '' && race.time === 100)
  const event = race.update(START + 260, { x: 2, y: 8, z: 2990, landed: false })
  check('entering the gate finishes', event === 'finish' && race.phase === 'finished' && race.end === 'gate' && race.finishTime === 260)
  check('the finish split is the train\'s run from the drop less the time', race.trainFinish === 280 && race.split === 20)
  race.update(START + 380, { x: 2, y: 8, z: 2990, landed: false })
  check('after the finish the time stands', race.time === 260 && race.finishTime === 260)
  check('retry from the results gets ready again', race.ready(DEPART, 3) && race.phase === 'ready' && Number.isNaN(race.finishTime))
}

{
  const race = new LegRace()
  race.onPerch(c)
  race.ready(DEPART, 0)
  check('leaving the perch before the drop is a false start', race.update(DEPART + c.headStart, { x: 30, y: 10, z: 20, landed: false }) === 'fail' && race.phase === 'failed' && race.end === 'early')
}

{
  const race = new LegRace()
  race.onPerch(c)
  race.ready(DEPART, 0)
  race.update(DEPART + c.headStart, onPerch)
  check('landing short fails the leg', race.update(DEPART + 100, { x: 0, y: 3, z: 900, landed: true }) === 'fail' && race.end === 'landed')
  check('retry from a failed leg', race.ready(DEPART, 0) && race.phase === 'ready')
}

{
  const race = new LegRace()
  race.onPerch(c)
  race.ready(DEPART, 0)
  race.update(DEPART + c.headStart, onPerch)
  check('900 m off the course keeps racing', race.update(DEPART + 50, { x: 900, y: 50, z: 1500, landed: false }) === '' && race.phase === 'racing')
  check('more than 1 km off the course leaves the race', race.update(DEPART + 60, { x: 1100, y: 50, z: 1500, landed: false }) === 'leave' && race.phase === 'off')
}

{
  const race = new LegRace()
  race.onPerch(c)
  race.ready(DEPART, 0)
  race.update(DEPART + c.headStart, onPerch)
  race.update(DEPART + 310, { x: 0, y: 40, z: 2500, landed: false })
  check('the train standing at the finish first does not end the race', race.phase === 'racing' && race.trainArrived)
  race.leave()
  check('leaving at any time goes back to free flight', race.phase === 'off' && race.course === null)
}

if (failures) {
  console.log(`\n${failures} failed`)
  process.exit(1)
}
console.log('\nall passed')
