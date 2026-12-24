const matches = (pathname: string | null, route: string): boolean =>
  pathname === route || (route !== '/' && (pathname?.startsWith(route + '/') ?? false));

/** An entry is lit on its own route and on the routes it declares as aliases,
 *  never on a route below it that has an entry of its own (`exceptRoutes`). */
export function isNavItemActive(
  pathname: string | null,
  href: string,
  activeRoutes: readonly string[] = [],
  exceptRoutes: readonly string[] = [],
): boolean {
  if (exceptRoutes.some((route) => matches(pathname, route))) return false;
  return [href, ...activeRoutes].some((route) => matches(pathname, route));
}
