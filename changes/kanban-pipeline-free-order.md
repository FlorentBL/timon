---
type: added
---
A Kanban pipeline of your own can now order its steps freely: a part may hold several steps of one kind (two reviews in a row), any of a step's ways out may lead back to an earlier step, each loop stopping at the round and visit limits of its steps (shown on the canvas, beside the arrows back) and then handing the job to its pilot, and a doc step may come before the terminal step or be it; saving checks that every step can be reached and that the chain can still end. Pipelines saved and jobs started before keep running as they were written.
