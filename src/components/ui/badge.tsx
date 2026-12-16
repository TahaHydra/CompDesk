import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const badgeVariants = cva(
    "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
    {
        variants: {
            variant: {
                default: "border-transparent bg-primary text-primary-foreground hover:bg-primary/80",
                secondary: "border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80",
                destructive: "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/80",
                outline: "text-foreground",
                warning: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-300",
                active: "border-emerald-200 bg-emerald-50 text-emerald-800 before:bg-emerald-500 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300 dark:before:bg-emerald-400",
                inactive: "border-yellow-300 bg-yellow-50 text-yellow-900 before:bg-yellow-500 dark:border-yellow-400/25 dark:bg-yellow-400/10 dark:text-yellow-300 dark:before:bg-yellow-400",
            },
        },
        compoundVariants: [
            { variant: ["active", "inactive"], className: "gap-1.5 before:h-1.5 before:w-1.5 before:shrink-0 before:rounded-full" },
        ],
        defaultVariants: { variant: "default" },
    }
)

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> { }

function Badge({ className, variant, ...props }: BadgeProps) {
    return <div className={cn(badgeVariants({ variant }), className)} {...props} />
}

export { Badge, badgeVariants }
