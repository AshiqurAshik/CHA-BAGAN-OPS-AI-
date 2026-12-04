import React from "react";

const TONE_CLASSES = {
  neutral: "bg-slate-800/90 text-slate-300 border-slate-700/80",
  info: "bg-cyan-500/10 text-cyan-300 border-cyan-500/25",
  success: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25",
  warning: "bg-amber-500/10 text-amber-300 border-amber-500/25",
  critical: "bg-rose-500/10 text-rose-300 border-rose-500/25",
};

export default function Badge({
  children,
  tone = "neutral",
  dot = false,
  className = "",
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE_CLASSES[tone] || TONE_CLASSES.neutral} ${className}`}
    >
      {dot && (
        <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      )}
      {children}
    </span>
  );
}
