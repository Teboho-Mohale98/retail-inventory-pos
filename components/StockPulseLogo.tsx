import React from "react";
import { cn } from "@/lib/utils";

/** StockPulse mark: a heartbeat line on a rounded square. */
export function StockPulseLogo({ className }: { className?: string }) {
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center rounded-[25%] bg-[#0B1622] text-[#3EE08F]", className)}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" className="h-[70%] w-[70%]" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 12h4l3-8 4 16 3-8h6" />
      </svg>
    </span>
  );
}
