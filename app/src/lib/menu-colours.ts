/**
 * A picto in a menu item never keeps a colour of its own once the item is
 * hovered, focused or highlighted. The item changes its background and its
 * text there, and `--accent` is the primary colour in every theme: a picto
 * left in `text-muted-foreground` or `text-primary` turns unreadable.
 *
 * Either the picto carries no text colour and inherits the item's, or it adds
 * these variants to its resting colour. They read the item's state, so the
 * item carries `group` (`MenuActionItem` and the `DropdownMenu*` items of
 * `components/ui/` do). `ui-style-rules.test.ts` guards it.
 */
export const MENU_FOLLOWS = 'group-hover:text-current group-focus:text-current group-data-[highlighted]:text-current group-data-[state=open]:text-current';

/** A dimmed picto or a secondary text of a menu item: grey at rest, the item's colour with it. */
export const MENU_DIMMED = `text-muted-foreground ${MENU_FOLLOWS}`;
