"use client"

import * as React from "react"

import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { MENU_DIMMED } from "@/lib/menu-colours"
import { cn } from "@/lib/utils"

export type MenuActionItemProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** The picto before the label, an icon element. It needs no colour of its own. */
  icon?: React.ReactNode
}

/**
 * Set by a Radix menu that paints plugin entries (a workspace's menu on the
 * Agents canvas): there, an entry has to be one of the menu's own items, or
 * the arrow keys skip it and choosing it leaves the menu open.
 */
export const MenuActionItemInRadixMenu = React.createContext(false)

function Picto({ icon }: { icon: React.ReactNode }) {
  if (icon == null || icon === false) return null
  return <span aria-hidden="true" className={cn("grid size-4 shrink-0 place-items-center [&>svg]:size-4", MENU_DIMMED)}>{icon}</span>
}

/**
 * One entry of a menu built by hand (`role="menu"` owned by the caller, which
 * also moves the focus): the Agents page menu and the entries plugins add to
 * it. Inside a Radix menu that says so (`MenuActionItemInRadixMenu`), the same
 * entry becomes one of that menu's items and takes their look; a Radix menu of
 * the product's own keeps using `DropdownMenuItem`.
 */
const MenuActionItem = React.forwardRef<HTMLButtonElement, MenuActionItemProps>(
  ({ className, icon, children, type = "button", onClick, disabled, ...props }, ref) => {
    const inRadixMenu = React.useContext(MenuActionItemInRadixMenu)
    if (inRadixMenu) {
      // The item lends the button its role, focus, highlight and look; the
      // button's own `onClick` runs before the item's, which closes the menu.
      return (
        <DropdownMenuItem asChild disabled={disabled}>
          <button ref={ref} type={type} onClick={onClick} disabled={disabled} className={cn("w-full text-start", className)} {...props}>
            <Picto icon={icon} />
            {children}
          </button>
        </DropdownMenuItem>
      )
    }
    return (
      <button
        ref={ref}
        type={type}
        role="menuitem"
        tabIndex={-1}
        onClick={onClick}
        disabled={disabled}
        className={cn(
          "group flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm outline-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground disabled:pointer-events-none disabled:opacity-50",
          className
        )}
        {...props}
      >
        <Picto icon={icon} />
        {children}
      </button>
    )
  }
)
MenuActionItem.displayName = "MenuActionItem"

export { MenuActionItem }
