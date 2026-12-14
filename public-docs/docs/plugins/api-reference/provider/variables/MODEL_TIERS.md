
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: MODEL\_TIERS

> `const` **MODEL\_TIERS**: readonly \[`"flagship"`, `"mid"`, `"small"`\]

How a model ranks inside its own provider's range. The automatic quota fallback
keeps the calibre of the work it moves: a flagship falls back
on a flagship of another backend, never on a small model by accident.
