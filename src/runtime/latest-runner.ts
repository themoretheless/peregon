/**
 * Runs one task at a time. Requests that arrive during a run collapse into a
 * single follow-up, so quick edits never queue up work nobody will look at.
 */
export function createLatestRunner(task: () => Promise<void>): () => Promise<void> {
  let active: Promise<void> | null = null;
  let requested = false;

  const drain = async () => {
    try {
      while (requested) {
        requested = false;
        await task();
      }
    } finally {
      active = null;
    }
  };

  return () => {
    requested = true;
    active ??= drain();
    return active;
  };
}

const MIN_PAUSE_MS = 80;
const MAX_PAUSE_MS = 480;

/** Waits longer before a run when the previous one was slow. */
export const editPause = (lastRunMs: number): number =>
  Math.min(MAX_PAUSE_MS, Math.max(MIN_PAUSE_MS, lastRunMs));
