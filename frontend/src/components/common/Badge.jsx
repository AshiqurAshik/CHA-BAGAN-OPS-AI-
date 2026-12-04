import React from "react";

const TONE_CLASSES = {
  neutral: "bg-slate-800/75 text-[#94A3B8] border-slate-700/70",
  info: "bg-[#36B8D8]/12 text-[#36B8D8] border-[#36B8D8]/30",
  ai: "bg-[#8D83FF]/15 text-[#A9A1FF] border-[#8D83FF]/35",
  success: "bg-[#56D6B0]/12 text-[#56D6B0] border-[#56D6B0]/30",
  warning: "bg-[#F4B95F]/12 text-[#F4B95F] border-[#F4B95F]/30",
  critical: "bg-[#F16D78]/14 text-[#F16D78] border-[#F16D78]/35",
};

export default function Badge({
  children,
  tone = "neutral",
  dot = false,
  className = "",
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide ${TONE_CLASSES[tone] || TONE_CLASSES.neutral} ${className}`}
    >
      {dot && (
        <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      )}
      {children}
    </span>
  );
}
