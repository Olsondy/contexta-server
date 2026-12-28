/** The mark of one Turn: a moon while it is open, a drawn glyph once it has ended. */
export type MoonMode = 'thinking' | 'working' | 'waiting' | 'done' | 'failed' | 'stopped'

export type Moon = {
  mode: MoonMode
  /** 0 is full and PI is new; the lit side wanes up to PI and waxes after it. */
  phase: number
  angle: number
  /** Opacity of the disc, 0 to 1. */
  disc: number
  /** How much of the end glyph is drawn, 0 to 1. */
  glyph: number
  /** Seconds spent in the current mode. */
  held: number
}

const TAU = Math.PI * 2
const PERIOD = 2
const BREATH = PERIOD * 1.4
/** Breathing stops on the half moon: nothing is running while the operator decides. */
const BREATHING_SECONDS = BREATH * 2.5
const HALF_MOON = -Math.PI / 2

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const approach = (dt: number, rate: number) => 1 - Math.exp(-dt * rate)
const nearestTurn = (value: number) => Math.round(value / TAU) * TAU

export function moonHasEnded(mode: MoonMode) {
  return mode === 'done' || mode === 'failed' || mode === 'stopped'
}

/** The resting picture of a mode: used for history, reduced motion and the first render. */
export function stillMoon(mode: MoonMode): Moon {
  const ended = moonHasEnded(mode)
  return {
    mode,
    phase: HALF_MOON,
    angle: 0,
    disc: ended ? 0 : 1,
    glyph: ended ? 1 : 0,
    held: BREATHING_SECONDS + 1,
  }
}

/** Changing mode never restarts the moon: phase and angle carry over. */
export function setMoonMode(moon: Moon, mode: MoonMode): Moon {
  if (moon.mode === mode) return moon
  return { ...moon, mode, held: 0, glyph: moonHasEnded(mode) ? 0 : moon.glyph }
}

export function moonIsStill(moon: Moon) {
  if (moonHasEnded(moon.mode)) return moon.disc === 0 && moon.glyph === 1
  return moon.mode === 'waiting' && moon.disc === 1 && moon.held > BREATHING_SECONDS + 0.9
}

export function stepMoon(moon: Moon, dt: number): Moon {
  const next = { ...moon, held: moon.held + dt }
  if (moonHasEnded(moon.mode)) {
    next.disc = clamp(moon.disc - dt / 0.13)
    if (next.disc === 0) next.glyph = clamp(moon.glyph + dt / 0.24)
    return next
  }
  next.disc = clamp(moon.disc + dt / 0.13)
  if (next.disc === 1) next.glyph = 0
  if (moon.mode === 'waiting') {
    const breathed = Math.min(next.held, BREATHING_SECONDS)
    const target = HALF_MOON * (0.5 - 0.5 * Math.cos((breathed / BREATH) * TAU))
    next.phase += (target + nearestTurn(moon.phase - target) - moon.phase) * approach(dt, 7)
    next.angle += (nearestTurn(moon.angle) - moon.angle) * approach(dt, 5)
    return next
  }
  next.phase += (dt / PERIOD) * TAU
  if (moon.mode === 'working') next.angle += (dt / (PERIOD * 3)) * TAU
  else next.angle += (nearestTurn(moon.angle) - moon.angle) * approach(dt, 3)
  return next
}

/** The lit part of a disc with radius `r`, centred on 0,0. */
export function litMoonPath(phase: number, r: number) {
  const p = ((phase % TAU) + TAU) % TAU
  const outer = p > Math.PI ? 1 : 0
  const inner = Math.cos(p) > 0 ? outer : 1 - outer
  const rx = Math.max(0.001, Math.abs(Math.cos(p)) * r).toFixed(3)
  return `M0 ${-r}A${r} ${r} 0 0 ${outer} 0 ${r}A${rx} ${r} 0 0 ${inner} 0 ${-r}Z`
}
