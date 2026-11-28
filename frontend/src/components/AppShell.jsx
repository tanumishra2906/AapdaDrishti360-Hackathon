import { useEffect, useState } from "react";
import Sidebar from "./Sidebar";
import "./AppShell.css";

function MenuIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  );
}

export default function AppShell({
  activeTab,
  onNavigate,
  regions,
  region,
  onRegionChange,
  isConnected,
  lastSyncTime,
  children,
}) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setIsSidebarOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, []);

  return (
    <div className="app-shell">
      <Sidebar
        activeTab={activeTab}
        onNavigate={onNavigate}
        regions={regions}
        region={region}
        onRegionChange={onRegionChange}
        isConnected={isConnected}
        lastSyncTime={lastSyncTime}
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
      />
      <div className="app-workspace">
        <header className="mobile-app-header">
          <button
            type="button"
            className="mobile-menu-button"
            aria-label="Open navigation"
            aria-expanded={isSidebarOpen}
            onClick={() => setIsSidebarOpen(true)}
          >
            <MenuIcon />
          </button>
          <span>AapdaDrishti<span className="mobile-brand-number">360</span></span>
        </header>
        {children}
      </div>
    </div>
  );
}
