import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const badge = cva("inline-flex shrink-0 items-center whitespace-nowrap gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", {
  variants: {
    tone: {
      neutral: "bg-muted text-muted-foreground",
      ok: "bg-green-50 text-green-700 ring-1 ring-green-200",
      warn: "bg-amber-50 text-amber-700 ring-1 ring-amber-200",
      danger: "bg-red-50 text-red-700 ring-1 ring-red-200",
      info: "bg-blue-50 text-blue-700 ring-1 ring-blue-200",
      hot: "bg-orange-50 text-orange-700 ring-1 ring-orange-200",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export function Badge({ className, tone, ...p }: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badge>) {
  return <span className={cn(badge({ tone }), className)} {...p} />;
}
