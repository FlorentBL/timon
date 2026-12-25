# plugin-pipeline-editor

Replaces the Kanban pipelines editor (slot `kanban.pipeline.editor`, the body
of the `/kanban/pipelines` page) with a plain one: the pipelines in a list,
the selected one's steps one line each, and — for a pipeline of the account,
when it holds `kanban-pipelines:manage` — its name and each step's
instructions to change, then save or discard. A built-in is duplicated first.
The product's editor comes back as soon as the plugin is removed.

The component takes no props: it reads `usePipelineEditor()` from
`@timon/ui` (client API 37). It holds no access to the daemon: the page reads
the pipelines, keeps one draft per pipeline (unsaved changes survive a change
of selection and are confirmed before the page is left), and saves them with
the version they were read at. `edit({ name, steps })` replaces the draft
whole: keep every field of a step you do not change. A refused save comes
back as `issues`, each naming its step and field; a pipeline changed
elsewhere sets `conflict`, settled by `resolveConflict()`: it reads the list
again and only then drops the draft (a failed read keeps it, to retry). What a replacement must respect is in
[Slots](../../public-docs/docs/plugins/slots.md), under
`kanban.pipeline.editor`.

The package deliberately ships no `SIGNATURE` file.
