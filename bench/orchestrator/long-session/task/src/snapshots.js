export function createSnapshotStore(limit = 3) {
  const snapshots = [];
  return {
    add(label, data) {
      const snapshot = {
        id: `snap_${snapshots.length + 1}`,
        label,
        data: JSON.parse(JSON.stringify(data)),
        createdAt: new Date().toISOString(),
      };
      snapshots.push(snapshot);
      return snapshot;
    },
    list() {
      return [...snapshots];
    },
    restore(id) {
      const snapshot = snapshots.find((entry) => entry.id === id);
      if (!snapshot) throw new Error("Snapshot not found");
      return JSON.parse(JSON.stringify(snapshot.data));
    },
  };
}
