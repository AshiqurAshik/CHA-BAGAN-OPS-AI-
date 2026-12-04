import React from "react";

const VARIANT_CLASSES = {
  primary:
    "bg-[#56D6B0]/15 text-[#56D6B0] border border-[#56D6B0]/35 hover:bg-[#56D6B0]/25 hover:border-[#56D6B0]/60",
  secondary:
    "bg-[#172638] text-[#F1F5F9] border border-slate-700/70 hover:bg-[#1e3148] hover:border-[#36B8D8]/40",
  ai:
    "bg-[#8D83FF]/15 text-[#B4AEFF] border border-[#8D83FF]/35 hover:bg-[#8D83FF]/25 hover:border-[#8D83FF]/60",
  danger:
    "bg-[#F16D78]/15 text-[#F16D78] border border-[#F16D78]/35 hover:bg-[#F16D78]/25 hover:border-[#F16D78]/60",
  ghost:
    "bg-transparent text-[#94A3B8] border border-transparent hover:bg-[#172638]/80 hover:text-[#F1F5F9]",
};

const SIZE_CLASSES = {
  sm: "px-2.5 py-1.5 text-xs",
  md: "px-3.5 py-2 text-xs sm:text-sm",
  lg: "px-4 py-2.5 text-sm",
};

export default function Button({
  children,
  variant = "secondary",
  size = "md",
  className = "",
  type = "button",
  ...props
}) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#36B8D8]/60 disabled:opacity-45 disabled:pointer-events-none ${VARIANT_CLASSES[variant] || VARIANT_CLASSES.secondary} ${SIZE_CLASSES[size] || SIZE_CLASSES.md} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
