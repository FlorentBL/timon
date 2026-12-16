---
type: added
---
A secret can now end on a date (`timon secret set NAME --expires 2027-01-31`): after it, no mission, brokered call or plugin receives it, and the attempt shows in its journal. Backend reservations became a separate condition (`--only-backend`), `global` is now called `everyone` and `agent:plugin:<id>` is `plugin:<id>` (the old names still work), and `timon secret effective` shows who receives what.
