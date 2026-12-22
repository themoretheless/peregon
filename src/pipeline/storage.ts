export interface SnapshotStorage {
  setItem(key: string, value: string): void;
}

export interface SnapshotWriter {
  /**
   * Writes a snapshot. A failed write leaves the previous one in place:
   * `setItem` is atomic, and an outdated pipeline is worth more than none.
   */
  save(snapshot: unknown): void;
}

/**
 * Reports a failure once per streak rather than on every auto-save, and again
 * only after a write has succeeded in between.
 */
export function createSnapshotWriter(
  storage: () => SnapshotStorage,
  key: string,
  onFailure: () => void,
): SnapshotWriter {
  let failing = false;
  return {
    save(snapshot) {
      try {
        storage().setItem(key, JSON.stringify(snapshot));
        failing = false;
      } catch {
        if (failing) return;
        failing = true;
        onFailure();
      }
    },
  };
}
