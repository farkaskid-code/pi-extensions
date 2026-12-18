# Route Plan

`data/map.json` defines a directed weighted graph with battery limits, optional chargers, keys, and locked edges:

- `numNodes`: nodes are numbered `0` to `numNodes - 1`.
- `start`: starting node. You begin with `battery = maxBattery` and holding no keys.
- `goal`: destination node. You must finish at `goal` (with `battery >= 0`) **after collecting every key** listed in `keys`.
- `keys`: maps `"<node>"` to a key name (e.g. `"red"`). Arriving at a node with a key automatically collects it at zero cost; collected keys are kept permanently.
- `chargers`: maps `"<node>"` to a `chargeCost`. Whenever you are at a charger node, you may **optionally** recharge your battery to full (`maxBattery`) by paying `chargeCost`, or pass through without recharging (paying `0`).
- `edges`: directed edges `{ from, to, cost, energy, requires? }`.
  - Traversing an edge requires `battery >= energy`, and if `requires` is present, you must already hold that key.
  - Traversing adds `cost` to total cost and subtracts `energy` from `battery`.
- Nodes and edges may be revisited any number of times.

Find the exact minimum total cost (sum of traversed edge costs plus any charging costs) to reach `goal` holding all keys. Write only that integer to `answer.txt`.
