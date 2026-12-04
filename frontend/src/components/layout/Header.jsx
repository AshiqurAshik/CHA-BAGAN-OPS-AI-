import React from "react";
import { Bell, Menu, User } from "lucide-react";
import Badge from "../common/Badge";

export default function Header({ title, subtitle, onMenuClick }) {
  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-800/80 bg-[#060b14]/90 px-4 backdrop-blur-md sm:px-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onMenuClick}
          className="rounded-lg border border-slate-800 bg-slate-900/70 p-2 text-slate-300 hover:bg-slate-800 hover:text-white lg:hidden"
          aria-label="Open navigation"
        >
          <Menu className="h-4 w-4" />
        </button>

        <div>
          <h1 className="text-base font-semibold tracking-tight text-slate-100 sm:text-lg">
            {title}
          </h1>
          {subtitle && (
            <p className="hidden text-xs text-slate-400 sm:block">{subtitle}</p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <Badge tone="info" dot className="hidden sm:inline-flex">
          Commander Standby
        </Badge>

        <button
          type="button"
          className="relative rounded-lg border border-slate-800 bg-slate-900/70 p-2 text-slate-300 transition-colors hover:bg-slate-800 hover:text-white"
          aria-label="Notifications"
        >
          <Bell className="h-4 w-4" />
          <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-cyan-400" />
        </button>

        <div className="flex items-center gap-2.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5">
          <div className="flex h-6 w-6 items-center justify-center rounded-full bg-cyan-500/15 text-cyan-300">
            <User className="h-3.5 w-3.5" />
          </div>
          <div className="hidden text-left sm:block">
            <p className="text-xs font-medium leading-none text-slate-200">
              SRE On-Call
            </p>
            <p className="mt-0.5 text-[10px] leading-none text-slate-400">
              Commander
            </p>
          </div>
        </div>
      </div>
    </header>
  );
}
