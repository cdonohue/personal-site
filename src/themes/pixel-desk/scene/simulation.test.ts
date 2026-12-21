import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneSimulation, type SimulationDurations } from './simulation.ts'
import { DEFAULT_VALUES, type ToggleValues } from './toggles.ts'

const durations: SimulationDurations = {
  characterHasTag: () => true,
  characterTagDuration: () => 270,
  powerTagDuration: () => 100,
}

const values = (next: Partial<ToggleValues> = {}): ToggleValues => ({
  ...DEFAULT_VALUES,
  ...next,
})

const simulation = (
  next: Partial<ToggleValues> = {},
  reducedMotion = false,
  random?: () => number,
) =>
  new SceneSimulation({
    values: values(next),
    reducedMotion,
    timeZone: 'UTC',
    now: new Date('2026-01-01T12:00:00Z'),
    durations,
    random,
  })

/** Step at 60fps until `until` holds, returning every frame on the way. */
const run = (
  scene: SceneSimulation,
  from: number,
  until: (frame: ReturnType<SceneSimulation['step']>) => boolean,
  state = values(),
) => {
  const frames = []
  for (let time = from; time < from + 20_000; time += 16) {
    const frame = { time, ...scene.step(time, new Date('2026-01-01T12:00:00Z'), state) }
    frames.push(frame)
    if (until(frame)) return frames
  }
  throw new Error('the scene never got there')
}

const skewOf = (frame: { deskLegs: { left: number; right: number } }) =>
  Math.abs(frame.deskLegs.left - frame.deskLegs.right)

test('cable power owns a complete monitor transition in either direction', () => {
  const scene = simulation()
  const state = values()

  scene.toggleCable(0, 'present')
  assert.deepEqual(scene.step(0, new Date('2026-01-01T12:00:00Z'), state).monitor, {
    phase: 'turning-off',
    elapsed: 0,
  })
  assert.equal(scene.step(99, new Date('2026-01-01T12:00:00Z'), state).monitor.phase, 'turning-off')
  assert.equal(scene.step(100, new Date('2026-01-01T12:00:00Z'), state).monitor.phase, 'off')

  scene.toggleCable(100, 'present')
  assert.equal(scene.step(100, new Date('2026-01-01T12:00:00Z'), state).monitor.phase, 'turning-on')
  assert.equal(scene.step(200, new Date('2026-01-01T12:00:00Z'), state).monitor.phase, 'lit')
})

test('the unplug reaction waits before starting and then uses sprite timing', () => {
  const scene = simulation()
  const state = values()

  scene.toggleCable(0, 'present')
  assert.equal(scene.step(319, new Date('2026-01-01T12:00:00Z'), state).characterOneShot, undefined)
  assert.deepEqual(scene.step(320, new Date('2026-01-01T12:00:00Z'), state).characterOneShot, {
    tag: 'surprised',
    elapsed: 0,
  })
  assert.equal(scene.step(590, new Date('2026-01-01T12:00:00Z'), state).characterOneShot, undefined)
})

test('an empty reduced-motion room moves the desk without moving the chair', () => {
  const scene = simulation({ presence: 'away' }, true)
  const state = values({ presence: 'away' })

  scene.toggleDesk(0, 'away')
  const frame = scene.step(0, new Date('2026-01-01T12:00:00Z'), state)

  assert.equal(frame.posture, 'standing')
  assert.equal(frame.deskOffset, 14)
  assert.equal(frame.chairShift, 0)
  assert.equal(frame.characterOneShot, undefined)
})

test('an unplugged desk ignores its raise and lower control', () => {
  const scene = simulation({}, true)
  const state = values()

  scene.toggleCable(0, 'present')
  assert.equal(scene.toggleDesk(0, 'present'), false)
  const frame = scene.step(0, new Date('2026-01-01T12:00:00Z'), state)

  assert.equal(frame.powered, false)
  assert.equal(frame.posture, 'seated')
  assert.equal(frame.deskOffset, 0)
})

test('power loss pauses an active desk movement until power returns', () => {
  const scene = simulation()
  const state = values()

  scene.toggleDesk(0, 'present')
  const moving = scene.step(100, new Date('2026-01-01T12:00:00Z'), state)
  assert.ok(moving.deskOffset > 0)

  scene.toggleCable(100, 'present')
  const paused = scene.step(600, new Date('2026-01-01T12:00:00Z'), state)
  assert.equal(paused.powered, false)
  assert.equal(paused.deskOffset, moving.deskOffset)

  scene.toggleCable(600, 'present')
  const resumed = scene.step(601, new Date('2026-01-01T12:00:00Z'), state)
  assert.equal(resumed.powered, true)
  assert.ok(resumed.deskOffset > paused.deskOffset)
})

test('standing choreography begins with the person and then the chair', () => {
  const scene = simulation()
  const state = values()

  scene.toggleDesk(0, 'present')
  assert.deepEqual(scene.step(0, new Date('2026-01-01T12:00:00Z'), state).characterOneShot, {
    tag: 'stand-up',
    elapsed: 0,
  })
  assert.equal(scene.step(149, new Date('2026-01-01T12:00:00Z'), state).chairOneShot, undefined)
  assert.deepEqual(scene.step(150, new Date('2026-01-01T12:00:00Z'), state).chairOneShot, {
    tag: 'shove',
    elapsed: 0,
  })
})

test('a desk given no dice never jams', () => {
  const scene = simulation()

  scene.toggleDesk(0, 'present')
  const frames = run(scene, 0, (frame) => frame.deskOffset === 14)

  assert.ok(frames.every((frame) => skewOf(frame) === 0))
})

test('a jammed leg stalls, holds the desk crooked, then catches up', () => {
  // Jam, on the left leg, as early as it can bite.
  const scene = simulation({}, false, () => 0)

  scene.toggleDesk(0, 'present')
  const crooked = run(scene, 0, (frame) => skewOf(frame) >= 5)
  const stalled = crooked.at(-1)!
  assert.ok(stalled.deskLegs.left < stalled.deskLegs.right)
  assert.equal(stalled.deskOffset, stalled.deskLegs.right)
  assert.ok(stalled.deskOffset < 14)

  // Cut out: neither leg moves while it sits there.
  const held = scene.step(stalled.time + 500, new Date('2026-01-01T12:00:00Z'), values())
  assert.deepEqual(held.deskLegs, stalled.deskLegs)

  const levelled = run(scene, stalled.time + 500, (frame) => skewOf(frame) === 0)
  assert.ok(levelled.at(-1)!.time - stalled.time < 2500)

  const arrived = run(scene, levelled.at(-1)!.time, (frame) => frame.deskOffset === 14).at(-1)!
  assert.deepEqual(arrived.deskLegs, { left: 14, right: 14 })
  assert.equal(arrived.posture, 'standing')
})

test('either leg can be the one that jams, in either direction', () => {
  // Chance passes, then the leg roll picks the right.
  const rolls = [0, 0.9, 0]
  const scene = simulation({}, false, () => rolls.shift() ?? 1)
  scene.setPosture('standing', 'present')

  scene.toggleDesk(0, 'present')
  const stalled = run(scene, 0, (frame) => skewOf(frame) >= 5).at(-1)!
  // Lowering, so the stuck leg is the one left up in the air.
  assert.ok(stalled.deskLegs.right > stalled.deskLegs.left)

  const settled = run(scene, stalled.time, (frame) => frame.deskOffset === 0).at(-1)!
  assert.deepEqual(settled.deskLegs, { left: 0, right: 0 })
})

test('a jam waits out a power cut rather than clearing behind it', () => {
  const scene = simulation({}, false, () => 0)

  scene.toggleDesk(0, 'present')
  const stalled = run(scene, 0, (frame) => skewOf(frame) >= 5).at(-1)!

  scene.toggleCable(stalled.time, 'present')
  scene.toggleCable(stalled.time + 5000, 'present')
  const back = scene.step(stalled.time + 5000, new Date('2026-01-01T12:00:00Z'), values())
  assert.deepEqual(back.deskLegs, stalled.deskLegs)
})

test('reduced motion never jams', () => {
  const scene = simulation({}, true, () => 0)

  scene.toggleDesk(0, 'present')
  const frame = scene.step(0, new Date('2026-01-01T12:00:00Z'), values())

  assert.deepEqual(frame.deskLegs, { left: 14, right: 14 })
})
