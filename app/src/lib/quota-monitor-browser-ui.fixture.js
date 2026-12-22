export { AnchoredPopover } from '../components/anchored-popover';
export { cn } from './utils';
export const getLocale = () => 'en';
export const createTranslator = (messages) => (key, vars = {}) =>
  (messages.en[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''));
export const onAccountChange = () => () => {};
export const BrandMark = () => null;
export const Tile = () => null;
export const Input = () => null;
export const Switch = () => null;
