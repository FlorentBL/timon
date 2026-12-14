# plugin-project-signal

Adds a **CI** line to every project of the Projects view (slot
`project.signal`): on the project's card and in its panel, the state of the
last build on one row, then a re-run and a link to the build at its right.
A failed build is reported as a problem: it turns the project's health dot
red, becomes the card's main action, and adds a box to the "To do" band with
one gesture that re-runs the build of every project in it.

The CI is fake: each project's state is drawn from its slug, and a re-run
passes after a second and a half. A real plugin reads its CI the same way, from
one shared store, since the line is painted for every project and may be
mounted hidden, for a project off screen, only so that its problems count.

The component takes no props: it reads `useProjectSignal()` from `@timon/ui`
(client API 24) — the `project`, the `mode` (`card` or `panel`), whether the
project is `asleep`, and `report(problems)`, called from an effect. It paints
one `ProjectSignalLine` with its `ProjectSignalAction`s, or `null` when it has
nothing to say about the project.

What a line must respect is in [Slots](../../public-docs/docs/plugins/slots.md),
under `project.signal`.

The package deliberately ships no `SIGNATURE` file.
