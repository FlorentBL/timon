/** The keys that ask for a context menu from the keyboard. */
export function isMenuKey(event: Pick<KeyboardEvent, 'key' | 'shiftKey'>): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

/**
 * Keyboard of a focused canvas node: the menu keys open the node's own menu
 * under it, Enter and Space its chat. The event is consumed, so the page
 * menu, which listens on the window, leaves it alone.
 */
export function onNodeKey(event: KeyboardEvent, node: Element, actions: { menu(x: number, y: number): void; open(): void }): void {
  if (event.defaultPrevented) return;
  if (isMenuKey(event)) {
    event.preventDefault();
    const rect = node.getBoundingClientRect();
    actions.menu(rect.left + rect.width / 2, rect.bottom);
    return;
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    actions.open();
  }
}
