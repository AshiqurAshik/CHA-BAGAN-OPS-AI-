import React from "react";

export default function Card({
  children,
  title,
  subtitle,
  action,
  className = "",
  bodyClassName = "",
}) {
  return (
    <section
      className={`rounded-xl border border-slate-800/90 bg-[#0b1220] shadow-sm ${className}`}
    >
      {(title || subtitle || action) && (
        <div className="flex items-start justify-between gap-4 border-b border-slate-800/80 px-5 py-4">
          <div>
            {title && (
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                {title}
              </h2>
            )}
            {subtitle && (
              <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>
            )}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      <div className={`p-5 ${bodyClassName}`}>{children}</div>
    </section>
  );
}
