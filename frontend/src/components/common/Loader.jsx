import React from "react";

export default function Loader({ label = "Loading...", className = "" }) {
  return (
    <div className={`flex items-center gap-2.5 text-xs text-slate-400 ${className}`}>
      <span
        className="h-4 w-4 animate-spin rounded-full border-2 border-slate-700 border-t-cyan-400"
        aria-hidden="true"
      />
      <span>{label}</span>
    </div>
  );
}
