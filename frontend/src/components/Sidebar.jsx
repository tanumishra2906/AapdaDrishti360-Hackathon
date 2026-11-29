import { useRef } from "react";

const NAV_ITEMS = [
  { id: "overview", label: "Dashboard", icon: "dashboard" },
  { id: "rescue", label: "Live Drone Feed", icon: "drone" },
  { id: "map", label: "Dispatch", icon: "dispatch" },
  { id: "predictor", label: "Resources", icon: "resources" },
  { id: "matrix", label: "Analytics", icon: "analytics" },
  { id: "settings", label: "Settings", icon: "settings" },
];

function NavigationIcon({ name }) {
  const paths = {
    dashboard: (
      <>
        <path d="m3 10 9-7 9 7" />
        <path d="M5 9v11h14V9M9 20v-6h6v6" />
      </>
    ),
    drone: (
      <>
        <path d="m8 10-3-2-2 2 3 2m10-2 3-2 2 2-3 2M8 14l-3 2-2-2 3-2m10 2 3 2 2-2-3-2" />
        <path d="M9 10h6l1 5H8zM10 18h4" />
      </>
    ),
    dispatch: (
      <>
        <path d="M3 7h11v11H3zM14 11h4l3 3v4h-7z" />
        <circle cx="7.5" cy="19" r="1.5" />
        <circle cx="17.5" cy="19" r="1.5" />
      </>
    ),
    resources: (
      <>
        <path d="m12 3 9 5-9 5-9-5 9-5Z" />
        <path d="M3 8v9l9 5 9-5V8M12 13v9" />
      </>
    ),
    analytics: (
      <>
        <path d="M3 3v18h18" />
        <path d="M18 17V9m-5 8V5m-5 12v-4" />
      </>
    ),
    settings: (
      <>
        <path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" />
        <path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7-.2.1a8 8 0 0 1-1.4.8l-.2.1-.3 1.8h-2.8l-.3-1.8-.2-.1a8 8 0 0 1-1.4-.8l-.2-.1-1.7.7-1.4-2.4 1.4-1.1.1-.2a8 8 0 0 1 0-1.6l-.1-.2-1.4-1.1 1.4-2.4 1.7.7.2-.1a8 8 0 0 1 1.4-.8l.2-.1.3-1.8h2.8l.3 1.8.2.1a8 8 0 0 1 1.4.8l.2.1 1.7-.7 1.4 2.4-1.4 1.1-.1.2a8 8 0 0 1 0 1.6Z" />
      </>
    ),
  };

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  );
}

function BrandMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" fill="none">
      <circle cx="16" cy="16" r="12" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="16" cy="16" r="6" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="16" cy="16" r="1.7" fill="currentColor" />
      <path d="M16 2v5m14 9h-5M16 30v-5M2 16h5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export default function Sidebar({
  activeTab,
  onNavigate,
  regions,
  region,
  onRegionChange,
  isConnected,
  lastSyncTime,
  isOpen,
  onClose,
}) {
  const regionSelectRef = useRef(null);

  return (
    <>
      {isOpen && (
        <button className="sidebar-backdrop" type="button" aria-label="Close navigation" onClick={onClose} />
      )}
      <aside className={`app-sidebar${isOpen ? " is-open" : ""}`}>
        <div className="sidebar-brand">
          <span className="sidebar-brand-mark"><BrandMark /></span>
          <span className="sidebar-brand-name">AapdaDrishti</span>
          <span className="sidebar-brand-number">360</span>
        </div>

        <nav className="sidebar-navigation" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`sidebar-nav-item${activeTab === item.id ? " is-active" : ""}`}
              aria-current={activeTab === item.id ? "page" : undefined}
              onClick={() => {
                if (item.id === "settings") {
                  regionSelectRef.current?.focus();
                  return;
                }
                onNavigate(item.id);
                onClose();
              }}
            >
              <NavigationIcon name={item.icon} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <label className="sidebar-region" htmlFor="sidebar-region-select">
            <span className="sidebar-section-label">Operational region</span>
            <select
              id="sidebar-region-select"
              ref={regionSelectRef}
              className="sidebar-region-select"
              value={region}
              onChange={(event) => onRegionChange(event.target.value)}
            >
              {regions.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </label>
          <div className="sidebar-connectivity">
            <span className={`sidebar-status-dot${isConnected ? " is-connected" : ""}`} aria-hidden="true" />
            <span>{isConnected ? "Operation Online" : "Backend Offline"}</span>
          </div>
          <div className="sidebar-sync">Last sync: {lastSyncTime}</div>
        </div>
      </aside>
    </>
  );
}
