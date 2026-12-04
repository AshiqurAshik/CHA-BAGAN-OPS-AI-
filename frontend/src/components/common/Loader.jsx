import React from "react";

export default function Loader({ label = "Loading...", variant = "spinner", className = "" }) {
  if (variant === "shimmer") {
    return (
      <div className={`space-y-3 ${className}`} aria-label={label}>
        <div className="sre-shimmer h-4 w-1/3 rounded bg-[#172638]" />
        <div className="sre-shimmer h-16 w-full rounded-lg bg-[#172638]" />
        <div className="sre-shimmer h-10 w-2/3 rounded-lg bg-[#172638]" />
      </div>
    );
  }

  return (
    <div className={`flex items-center gap-2.5 text-xs text-[#94A3B8] ${className}`}>
      <span
        className="h-4 w-4 animate-spin rounded-full border-2 border-[#172638] border-t-[#56D6B0]"
        aria-hidden="true"
      />
      <span>{label}</span>
    </div>
  );
}
