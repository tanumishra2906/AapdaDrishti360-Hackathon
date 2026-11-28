const NAV_ITEMS = [
  { id: "overview", label: "Overview", icon: "overview" },
  { id: "map", label: "Tactical Relocation Map", icon: "map" },
  { id: "rescue", label: "Recorded Footage Review", icon: "footage" },
  { id: "predictor", label: "Disaster Predictor", icon: "predictor" },
  { id: "matrix", label: "Logic & Provenance", icon: "provenance" },
];

function NavigationIcon({ name }) {
  const paths = {
    overview: <><rect x="3.5" y="3.5" width="7" height="7" rx="1" /><rect x="13.5" y="3.5" width="7" height="7" rx="1" /><rect x="3.5" y="13.5" width="7" height="7" rx="1" /><rect x="13.5" y="13.5" width="7" height="7" rx="1" /></>,
    map: <><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z" /><path d="M9 3v15m6-12v15" /></>,
    footage: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m10 9 5 3-5 3zM7 5l2 3m4-3 2 3m4-3 2 3" /></>,
    predictor: <><path d="M4 19V5m0 14h16" /><path d="m7 15 4-4 3 2 5-6" /><path d="M16 7h3v3" /></>,
    provenance: <><path d="M8 6h12M8 12h12M8 18h12" /><circle cx="4" cy="6" r=".75" /><circle cx="4" cy="12" r=".75" /><circle cx="4" cy="18" r=".75" /></>,
  };

  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

function BrandMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" fill="none">
      <path d="m16 2.8 11.4 6.6v13.2L16 29.2 4.6 22.6V9.4z" stroke="currentColor" strokeWidth="1.7" />
      <path d="m10.5 18.7 5.5-9.4 5.5 9.4z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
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
  return (
    <>
      {isOpen && (
        <button className="sidebar-backdrop" type="button" aria-label="Close navigation" onClick={onClose} />
      )}
      <aside className={`app-sidebar${isOpen ? " is-open" : ""}`}>
        <div className="sidebar-brand">
          <span className="sidebar-brand-mark"><BrandMark /></span>
          <span>AapdaDrishti<span className="sidebar-brand-number">360</span></span>
        </div>

        <nav className="sidebar-navigation" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`sidebar-nav-item${activeTab === item.id ? " is-active" : ""}`}
              aria-current={activeTab === item.id ? "page" : undefined}
              onClick={() => {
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
          <div className="sidebar-region">
            <span className="sidebar-section-label">Region</span>
            <div className="sidebar-region-options" role="group" aria-label="Select region">
              {regions.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className={`sidebar-region-option${region === item.value ? " is-selected" : ""}`}
                  aria-pressed={region === item.value}
                  onClick={() => onRegionChange(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <div className="sidebar-connectivity">
            <span className={`sidebar-status-dot${isConnected ? " is-connected" : ""}`} aria-hidden="true" />
            <span>{isConnected ? "Backend connected" : "Backend offline"}</span>
          </div>
          <div className="sidebar-sync">Last sync · {lastSyncTime}</div>
        </div>
      </aside>
    </>
  );
}
