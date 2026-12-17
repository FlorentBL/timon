---
type: fixed
---
A code index watcher that crashes as soon as it starts is no longer restarted every two minutes forever: Timon waits longer after each restart, stops after five, and the project's index line then says the watcher keeps crashing, with its last error.
