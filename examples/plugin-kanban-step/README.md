# Kanban pipeline step template

A starting point for a plugin that adds its own step to Kanban pipelines.
Read `lib/index.js` (about 60 lines), copy the folder, change the manifest
`id`, then adapt the step and the proof. The reference guide is
[Kanban pipelines](../../public-docs/docs/plugins/kanban-pipelines.md).

Needs: `kanban-pipelines:extend` (sensitive: the step runs in the daemon for
every job whose pipeline names it) and `notify`, for the report. The manifest
declares API 37.

Once installed and enabled, open **Kanban › Pipelines**, select one of your
pipelines, and click the **+** after the part stack: **Post a summary** is
listed under **From plugins**. Fill in **Title of the report** in the
inspector and save. A job that follows the pipeline posts its report once all
its parts are complete; its dependents start once the step passed.
