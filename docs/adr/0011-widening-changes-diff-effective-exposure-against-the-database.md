# Widening Changes diff effective exposure against the database

Sync finds Widening Changes per Environment by comparing Desired Access with Applied Access, never by comparing config text. Desired Access is the Project Config resolved against the real database's base-table columns in `information_schema.COLUMNS`: either unrestricted, or a set of `(table, column, full|obfuscated)` that actually exist. Names match exactly, case-sensitively, so a misspelt entry can only hide data. Applied Access is read from the database (ADR 0002): the Agent User's grants give the mode, and the Safe Schema's view columns give the column set. Access Levels are ordered hidden < obfuscated < full < unrestricted, and a desired column that is absent from Applied Access, or at a lower level there, is widening.

So the approval covers real exposure on a real database. A `globalColumnAllowlist` edit shows up as the concrete table columns it reaches. A column that was allowlisted but missing from the database, and appears later, needs approval even though the config didn't change. A new Environment, or one pointed at a different server, has nothing applied, so all of its exposure is widening. An edit that changes nothing in the database needs no approval.

Whether an applied column is full or obfuscated exists only in the view's `VIEW_DEFINITION`, which MySQL stores rewritten. Sync reads each view as a whole: its columns count as full only if the entire definition is bare column references to the same-named table in exactly MySQL's rewritten form, and as obfuscated only if it is exactly Sync's keyed hash expression (ADR 0003); otherwise every column of the view counts as hidden. Reading per view avoids parsing SQL expressions in the select list. More generally, any applied state Sync can't read, such as an invalid view, counts as the lowest level. Misreading can then only cause an extra approval prompt, never a silent widening.

The comparison only decides what needs approval. Applying always makes the Safe Schema exactly match a target: first the narrowed target, each column at the lower of its Desired and Applied Access, then Desired Access once approved. Views not in the target are dropped and views that differ from it are recreated, so a view Sync can't read is always rebuilt rather than kept.

## Considered Options

- **Diff against the last approved config** (rejected): needs a stored copy the agent could tamper with (ADR 0002), and misses columns that appear in the database later.
- **A manifest view listing each column's mode** (rejected): a claim about the views rather than the views themselves; an interrupted Sync could leave it saying obfuscated where a column is full.
- **Diff only the column set and rebuild every view** (rejected): can't see obfuscated -> full.
- **Apply only the columns whose level changed** (rejected): a view Sync can't read counts as hidden, so when the config also hides it nothing changes and the view stays readable.
- **Allow the database's own views on the Column Allowlist** (rejected): a view runs with its definer's privileges, so it can expose data from other schemas.
- **Match names case-insensitively** (rejected): on a server with case-sensitive table names, one entry could expose two tables.

## Consequences

- Narrowing rows apply first and at once; the widening rows get one yes/no per Environment, and a rejection leaves them at their applied level.
- Changes in MySQL's view rewriting across versions cause spurious prompts until Sync's parser is updated; Testcontainers tests per supported version catch them.
- A half-finished Sync re-prompts for columns that were already approved.
- Narrowing replaces views one at a time while the Agent User keeps its grant on the Safe Schema, so a query running alongside Sync can still read a column for the moment until its view is replaced. Revoking the grant around every narrowing would make those queries fail instead; the window is accepted as no wider than the access the agent had a moment before.
- Changing an Environment's `database` on the same server trips the ownership check (ADR 0010), because it looks the same as a second project.
- TLS and port settings aren't exposure, so changing them is never a Widening Change.
