import React from "react";

export default function Card({
  children,
  title,
  subtitle,
  action,
  variant = "default",
  className = "",
  bodyClassName = "",
}) {
  const shellClass =
    variant === "holographic"
      ? "sre-holo-card"
      : variant === "elevated"
      ? "sre-elevated"
      : "sre-card";

  return (
    <section className={`${shellClass} transition-colors duration-200 ${className}`}>
      {(title || subtitle || action) && (
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-700/35 px-5 py-4">
          <div className="min-w-0">
            {title && (
              <h2 className="text-sm font-semibold tracking-tight text-[#F1F5F9]">
                {title}
              </h2>
            )}
            {subtitle && (
              <p className="mt-0.5 text-xs text-[#94A3B8]">{subtitle}</p>
            )}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      <div className={`p-5 ${bodyClassName}`}>{children}</div>
    </section>
  );
}
