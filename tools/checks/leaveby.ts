// "Leave by" texts and remind_to_leave requests; the logic is in ../leaveby.ts.
import { checkLeaveBy } from '../leaveby.ts'
import type { Check } from './types.ts'

export default {
  name: 'leave-by',
  order: 145,
  enabled: cfg => cfg.google.enabled,
  run({ state, log }) {
    // Async (Google lookups); changes to state are saved on the next tick.
    return checkLeaveBy((state.leaveBy ??= { estimates: {}, fired: {} }), log)
  },
} satisfies Check
