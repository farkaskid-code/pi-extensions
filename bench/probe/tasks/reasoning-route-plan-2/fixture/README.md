# Route planning

`data/map.json` describes a directed graph with nodes `0..19`, a `start` node, a `goal` node, `maxBattery`, `keys`, `chargers`, and `edges`.

- You start at `start` with a full battery and no keys.
- Each edge has `cost`, `energy`, and an optional `requires` key.
- Traversing an edge requires `battery >= energy`; it subtracts `energy` and adds `cost`.
- Arriving at a node listed in `keys` gives you that key (if you do not already hold it).
- Traversing an edge with `requires` requires holding that key and **consumes** it (removes it from your held keys).
- At a node listed in `chargers`, you may optionally pay the charger cost to recharge to `maxBattery`.
- Find the minimum total cost to reach `goal`. Write the minimum total cost as an integer to `answer.txt`.
