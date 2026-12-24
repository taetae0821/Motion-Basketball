export interface Stage {
  /** horizontal distance from player to the rim center, meters */
  distance: number
  /** makes needed to clear the stage */
  required: number
  /** attempts allowed in the stage before game over */
  maxAttempts: number
}

export const STAGES: Stage[] = [
  { distance: 2.5, required: 3, maxAttempts: 10 },
  { distance: 3.5, required: 3, maxAttempts: 10 },
  { distance: 4.6, required: 3, maxAttempts: 10 }, // free-throw line
  { distance: 5.8, required: 3, maxAttempts: 12 },
  { distance: 6.75, required: 3, maxAttempts: 12 }, // three-point line
  { distance: 8.0, required: 3, maxAttempts: 15 },
]

export type ChallengeStatus = 'playing' | 'gameOver' | 'complete'

export interface ChallengeState {
  stage: number
  stageMakes: number
  stageAttempts: number
  totalMakes: number
  totalAttempts: number
  score: number
  streak: number
  status: ChallengeStatus
}

export type ChallengeEvent = 'make' | 'miss' | 'stageUp' | 'gameOver' | 'complete'

export function initialChallenge(): ChallengeState {
  return {
    stage: 0,
    stageMakes: 0,
    stageAttempts: 0,
    totalMakes: 0,
    totalAttempts: 0,
    score: 0,
    streak: 0,
    status: 'playing',
  }
}

/** Points for a make: grows with the stage, plus a small streak bonus. */
export function pointsFor(stage: number, streak: number): number {
  return (stage + 1) * 10 + Math.min(streak, 5) * 2
}

export function recordShot(
  s: ChallengeState,
  made: boolean,
  stages: Stage[] = STAGES,
): { state: ChallengeState; event: ChallengeEvent } {
  if (s.status !== 'playing') return { state: s, event: s.status === 'complete' ? 'complete' : 'gameOver' }
  const stage = stages[s.stage]
  const next: ChallengeState = {
    ...s,
    stageAttempts: s.stageAttempts + 1,
    totalAttempts: s.totalAttempts + 1,
  }
  if (made) {
    next.stageMakes++
    next.totalMakes++
    next.score += pointsFor(s.stage, s.streak)
    next.streak++
  } else {
    next.streak = 0
  }

  if (next.stageMakes >= stage.required) {
    if (s.stage + 1 >= stages.length) return { state: { ...next, status: 'complete' }, event: 'complete' }
    return {
      state: { ...next, stage: s.stage + 1, stageMakes: 0, stageAttempts: 0 },
      event: 'stageUp',
    }
  }
  const remainingNeeded = stage.required - next.stageMakes
  const remainingAttempts = stage.maxAttempts - next.stageAttempts
  if (remainingAttempts < remainingNeeded) return { state: { ...next, status: 'gameOver' }, event: 'gameOver' }
  return { state: next, event: made ? 'make' : 'miss' }
}

export const successRate = (s: ChallengeState): number =>
  s.totalAttempts === 0 ? 0 : s.totalMakes / s.totalAttempts
