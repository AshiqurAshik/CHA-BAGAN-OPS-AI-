import React from "react";
import { NavLink } from "react-router-dom";
import { ChevronLeft, ChevronRight, ShieldAlert, X } from "lucide-react";
import { NAVIGATION_SECTIONS } from "../../data/navigation";
import { usePlatform } from "../../context/PlatformContext";

export default function Sidebar({ isOpen, onClose, collapsed, onToggleCollapse }) {
  const { backendStatus, environment } = usePlatform();

  return (
    <>
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/75 backdrop-blur-xs lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-50 flex flex-col border-r border-slate-700/35 bg-[#0C1421] transition-all duration-200 ease-out lg:static lg:translate-x-0 ${
          collapsed ? "lg:w-20" : "lg:w-68"
        } w-68 ${isOpen ? "translate-x-0" : "-translate-x-full"}`}
      >
        {/* Brand header */}
        <div className="flex h-16 items-center justify-between border-b border-slate-700/35 px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#56D6B0]/35 bg-gradient-to-br from-[#56D6B0]/15 to-[#36B8D8]/15 text-[#56D6B0]">
              <ShieldAlert className="h-4.5 w-4.5" />
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold tracking-tight text-[#F1F5F9]">
                  CHA-BAGAN
                </p>
                <p className="truncate font-mono text-[10px] font-medium uppercase tracking-wider text-[#36B8D8]">
                  OPS AI COMMANDER
                </p>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleCollapse}
            className="hidden rounded-lg border border-slate-700/50 bg-[#111D2B] p-1.5 text-[#94A3B8] hover:border-[#36B8D8]/40 hover:text-[#F1F5F9] lg:inline-flex"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#94A3B8] hover:bg-[#172638] hover:text-[#F1F5F9] lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Grouped Navigation */}
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Primary Sidebar">
          {NAVIGATION_SECTIONS.map((section) => (
            <div key={section.id} className="space-y-1">
              {!collapsed && (
                <p className="px-3 pb-1 font-mono text-[10px] font-semibold uppercase tracking-widest text-[#94A3B8]/80">
                  {section.title}
                </p>
              )}
              {section.items.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.id}
                    to={item.path}
                    end={item.path === "/"}
                    onClick={onClose}
                    title={collapsed ? item.label : undefined}
                    className={({ isActive }) =>
                      `group flex items-center gap-3 rounded-xl px-3 py-2 text-xs font-medium transition-all duration-150 ${
                        collapsed ? "justify-center" : ""
                      } ${
                        isActive
                          ? "border border-[#56D6B0]/35 bg-gradient-to-r from-[#56D6B0]/14 to-[#36B8D8]/10 text-[#F1F5F9] shadow-xs"
                          : "border border-transparent text-[#94A3B8] hover:bg-[#172638]/75 hover:text-[#F1F5F9]"
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <Icon
                          className={`h-4 w-4 shrink-0 transition-colors ${
                            isActive ? "text-[#56D6B0]" : "text-[#94A3B8] group-hover:text-[#36B8D8]"
                          }`}
                        />
                        {!collapsed && <span className="truncate">{item.label}</span>}
                      </>
                    )}
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Footer cluster status */}
        <div className="border-t border-slate-700/35 px-4 py-3">
          {collapsed ? (
            <div className="flex justify-center" title={`Backend: ${backendStatus} (${environment})`}>
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  backendStatus === "CONNECTED"
                    ? "bg-[#56D6B0]"
                    : backendStatus === "CHECKING"
                    ? "bg-[#F4B95F]"
                    : "bg-[#F16D78]"
                }`}
              />
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#94A3B8]">Environment</span>
                <span className="font-mono text-[#F1F5F9]">{environment}</span>
              </div>
              <div className="mt-1.5 flex items-center gap-2 text-[11px] text-[#94A3B8]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    backendStatus === "CONNECTED"
                      ? "bg-[#56D6B0]"
                      : backendStatus === "CHECKING"
                      ? "bg-[#F4B95F]"
                      : "bg-[#F16D78]"
                  }`}
                />
                <span>
                  API: {backendStatus === "CONNECTED" ? "Connected" : backendStatus === "CHECKING" ? "Checking..." : "Unavailable"}
                </span>
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  );
}
