/**
 * Every world system the engine runs, in update order. A system's `init`,
 * `update` and `tick` run in this order, and `dispose` in reverse.
 */
import type { BindingInputs, SystemBinding } from '../binding'
import { audioBinding } from './audio'
import { birdBinding } from './bird'
import { buildingsBinding } from './buildings'
import { cableCarsBinding } from './cablecars'
import { camerasBinding } from './cameras'
import { driveBinding } from './drive'
import { flightBinding } from './flight'
import { foliageBinding } from './foliage'
import { lifeBinding } from './life'
import { missionsBinding } from './missions'
import { mountainShadowBinding } from './mountain-shadow'
import { peaksBinding } from './peaks'
import { photoBinding } from './photo'
import { raceBinding } from './race'
import { roadsBinding } from './roads'
import { terrainBinding } from './terrain'
import { trackBinding } from './track'
import { trainsBinding } from './trains'
import { underwaterBinding } from './underwater'
import { waterBinding } from './water'
import { waterfallsBinding } from './waterfalls'
import { weatherBinding } from './weather'

export { flightFocus } from './flight'

export function createBindings(inputs: BindingInputs): SystemBinding[] {
  const flight = flightBinding(inputs)
  const trains = trainsBinding(inputs)
  const cables = cableCarsBinding(inputs)
  const life = lifeBinding(inputs)
  const missions = missionsBinding(inputs, trains.system, life.system)
  let exitDrive: (() => void) | null = null
  let enterEagleCamera: (() => void) | null = null
  const bird = birdBinding(flight.system, trains.system, cables.system, inputs.options.eagle, () => enterEagleCamera?.())
  const weather = weatherBinding(inputs)
  const roads = roadsBinding(inputs)
  const cameras = camerasBinding(inputs, flight.system, trains.system, cables.system, () => exitDrive?.(), bird.exitEagle)
  enterEagleCamera = () => {
    exitDrive?.()
    cameras.system.select('fly')
    flight.system.park(false)
  }
  const drive = driveBinding(
    inputs,
    flight.system,
    cameras.system,
    bird.exitEagle,
    (id, vx, vz, yawRate) => roads.system.bumpVehicle(id, vx, vz, yawRate),
    (x, z, active) => life.system.setCarHazard(x, z, active),
  )
  exitDrive = drive.exitDrive
  return [
    // Moves the camera in free flight.
    flight,
    // Moves the trains; culled against the view of the frame before.
    trains,
    // Moves the cable car cabins; culled against the view of the frame before.
    cables,
    // Moves the camera in every other view, from this frame's train and cabin positions, so every later system sees this frame's view.
    cameras,
    // Car driving mode; takes over the camera when active, after cameras so it wins cleanly.
    drive,
    // Takes the camera over in photo mode, after the cameras placed it, so every later system sees the framed view.
    photoBinding(inputs, flight.system, missions.system),
    // Writes this frame's light, haze and wind into the frame uniforms, and places the rain round this frame's view.
    weather,
    // Streams round the camera the flight just moved.
    terrainBinding(inputs),
    // Follows the ground the terrain draws, through `groundChanged`.
    waterBinding(),
    // Reads this frame's camera and light: the lake under the eye, the view under water, the life on the beds.
    underwaterBinding(),
    // Sets the falls on the ground the terrain draws, through `groundChanged`.
    waterfallsBinding(),
    // Bakes from the sun direction the weather wrote and the heights the terrain committed.
    mountainShadowBinding(),
    // Rebuilds the track on the ground the terrain draws, through `groundChanged`, and cuts the tunnel mouths out of it.
    trackBinding(),
    // Lays the villages out on the heights the terrain committed, once their data streams in, and adds the roofs to the floor.
    buildingsBinding(inputs),
    // Rebuilds the road bodies on the ground the terrain draws, through `groundChanged`, and drives the cars.
    roads,
    // Places on the ground the terrain has drawn by now.
    foliageBinding(inputs),
    // Animals and people, placed once the whole heightmap, forests, houses and streets are in.
    life,
    // Checks the view against the postcard spots and the animals, and takes a shot after the frame is drawn.
    missions,
    // Places the boards over the summits in this frame's view.
    peaksBinding(inputs),
    // The golden eagle; draws nothing until shown.
    bird,
    // The race leg, on the eagle just flown; moves the train clock for the next frame.
    raceBinding(bird.system, trains.system, weather.system),
    // Hears this frame's trains and view, and the barks, bells and thunder sent above.
    audioBinding(inputs, trains.system, bird.system, drive.system),
  ]
}
