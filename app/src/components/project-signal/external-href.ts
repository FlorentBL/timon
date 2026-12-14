/**
 * An address outside the app (`https:`, `http:`) opens in a new tab; one of
 * the app moves the page. Anything else (`javascript:`, `data:`…) is not
 * external either: it never gets a tab of its own.
 */
export const external = (href: string): boolean => /^https?:\/\//i.test(href);
