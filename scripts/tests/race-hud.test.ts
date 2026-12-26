/**
 * The race HUD's words and numbers in Node: the clock, the split, the
 * count, the results' lines and the arcs' paths. Run with `npm run test:bird`.
 */
import { arcPath, failReason, medalLabel, raceDate, FINISH_MARK, finishLabel, finishMarkAt, raceClock, raceLead, raceNotice, raceShowing, raceSplit, raceTopLine, raceStartLabel, resultMargin, resultSplit, startHint } from '../../app/data/race'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

check('the clock shows minutes, seconds and tenths', raceClock(287.34) === '4:47.3' && raceClock(62.05) === '1:02.1' && raceClock(9.96) === '0:10.0', `${raceClock(287.34)} ${raceClock(62.05)} ${raceClock(9.96)}`)
check('no time shows as a dash', raceClock(NaN) === '-')
check('the split is signed with tenths, a minus sign behind', raceSplit(2.34) === '+2.3 s' && raceSplit(-4.06) === '−4.1 s' && raceSplit(0.02) === '0.0 s')
check('the head start reads in tenths of a kilometre', raceLead(1380) === 'The train has a 1.4 km head start' && raceLead(950) === 'The train has a 1.0 km head start' && raceLead(147) === 'The train has a 150 m head start' && raceLead(NaN) === '', raceLead(1380))
check('a train still at the station says so', raceLead(2) === 'The train is leaving the station' && raceLead(40) === 'The train has a 40 m head start')
check('the notice shows for the first seconds of the race only', raceNotice({ phase: 'racing', time: 1, lead: 1380 }) !== '' && raceNotice({ phase: 'racing', time: 6, lead: 1380 }) === '' && raceNotice({ phase: 'finished', time: 1, lead: 1380 }) === '')
check('the race HUD shows from ready to the results, not on the card or in free flight', raceShowing('ready') && raceShowing('failed') && !raceShowing('perch') && !raceShowing('off'))
check('the results split says ahead or the train won', resultSplit({ split: 3.21 }) === '3.2 s ahead of the train' && resultSplit({ split: -4.2 }) === 'The train won by 4.2 s')
check('the margin to the next medal rounds up', resultMargin({ nextMedal: 'gold', nextMargin: 0.72 }) === '0.8 s from gold' && resultMargin({ nextMedal: '', nextMargin: NaN }) === '')
check('a failed leg says why', failReason('landed') === 'Landed short of the finish' && failReason('early') === 'Left the perch before the drop')
check('the top line is the split while racing', raceTopLine({ phase: 'racing', split: -1.5, trainArrived: false, time: 100, bronze: 363 }) === '−1.5 s')
check('once the train is in it says since when', raceTopLine({ phase: 'racing', split: -1, trainArrived: true, time: 367.2, bronze: 363 }) === 'The train came in 4.2 s ago')
check('an open race start on the map names its leg and best medal', raceStartLabel({ from: 'Ospizio Bernina', to: 'Alp Grüm', open: true, medal: 'silver' }) === 'Race Ospizio Bernina to Alp Grüm, best silver. Start here' && raceStartLabel({ from: 'A', to: 'B', open: true, medal: '' }) === 'Race A to B. Start here')
check('a closed one says how it opens', raceStartLabel({ from: 'Alp Grüm', to: 'Cavaglia', open: false, medal: '' }) === 'Race Alp Grüm to Cavaglia: opens with a bronze on the leg before')
check('near a start perch the hint names the finish and the landing key', startHint('Ospizio Bernina', 'E') === 'Race to Ospizio Bernina: land on the glowing mast (E)' && startHint('', 'E') === '')
check('nothing at the top outside the race', raceTopLine({ phase: 'perch', split: NaN, trainArrived: false, time: 0, bronze: 363 }) === '')
check('a medal icon is spoken by name', medalLabel('silver') === 'Silver medal' && medalLabel('') === 'No medal yet')
check('a saved run shows its day', raceDate(Date.UTC(2026, 9, 11, 12)) === '11 Oct 2026' && raceDate(NaN) === '', raceDate(Date.UTC(2026, 9, 11, 12)))
check('an empty arc draws nothing', arcPath(80, 6, 58, 10, 62, 0) === '')
const left = arcPath(80, 6, 58, 10, 62, 1)
const right = arcPath(80, 6, 58, -10, -62, 1)
const end = (p: string) => p.split(' ').slice(-2).map(Number)
check('stamina sweeps left and flow right, mirrored', end(left)[0]! < 80 && end(right)[0]! > 80 && Math.abs(end(left)[0]! + end(right)[0]! - 160) < 0.05, `${left} | ${right}`)

{
  const over = finishMarkAt(0.3, 0.4, true, 1)
  const high = finishMarkAt(0.5, 0.02, true, 1)
  const behind = finishMarkAt(0.7, 0.4, false, -1)
  check('the finish mark sits over the gate when it is ahead', over.left === 0.3 && over.top === 0.4 && !over.edge)
  check('kept inside its band when the gate is high in the view', high.top === FINISH_MARK.top && high.edge)
  check('behind the eye, it rests on the horizon at the side the gate lies toward', behind.left === FINISH_MARK.left && behind.top === FINISH_MARK.horizon && behind.edge)
  check('it reads the finish station and its distance', finishLabel('Ospizio Bernina', 1234) === 'Ospizio Bernina · 1.2 km' && finishLabel('Ospizio Bernina', 434) === 'Ospizio Bernina · 430 m', finishLabel('Ospizio Bernina', 434))
}

if (failures) {
  console.log(`\n${failures} failed`)
  process.exit(1)
}
console.log('\nall passed')
