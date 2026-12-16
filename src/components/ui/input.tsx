import * as React from "react"
import { cn } from "@/lib/utils"

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> { }

/**
 * A search box is never a login or identity field. These hints keep password managers (Bitwarden,
 * 1Password, LastPass, Dashlane) and the browser from offering saved logins in it.
 */
const SEARCH_FIELD_HINTS = {
    autoComplete: "off",
    "data-bwignore": "true",
    "data-1p-ignore": "true",
    "data-lpignore": "true",
    "data-form-type": "other",
} as const

const Input = React.forwardRef<HTMLInputElement, InputProps>(
    ({ className, type, ...props }, ref) => {
        return (
            <input
                type={type}
                className={cn(
                    "flex h-9 w-full rounded-md max-md:min-h-10 border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 transition-colors",
                    className
                )}
                ref={ref}
                {...(type === "search" ? SEARCH_FIELD_HINTS : {})}
                {...props}
            />
        )
    }
)
Input.displayName = "Input"

export { Input }
