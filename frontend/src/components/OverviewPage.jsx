import "./OverviewPage.css";

function LandingIcon({ name }) {
  const icons = {
    monitor: (
      <>
        <circle cx="12" cy="12" r="8" />
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v3M12 19v3M2 12h3m14 0h3" />
      </>
    ),
    drone: (
      <>
        <path d="m8 10-3-2-2 2 3 2m10-2 3-2 2 2-3 2M8 14l-3 2-2-2 3-2m10 2 3 2 2-2-3-2" />
        <path d="M9 10h6l1 5H8zM10 18h4" />
      </>
    ),
    risk: (
      <>
        <path d="m10.3 3.9-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3.1l-8-14a2 2 0 0 0-3.4 0Z" />
        <path d="M12 9v4m0 4h.01" />
      </>
    ),
    resources: (
      <>
        <path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z" />
        <circle cx="12" cy="10" r="2.5" />
      </>
    ),
    analytics: (
      <>
        <path d="M3 3v18h18" />
        <path d="M18 17V9m-5 8V5m-5 12v-4" />
      </>
    ),
    arrow: <path d="M5 12h14m-7-7 7 7-7 7" />,
    play: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="m10 8 6 4-6 4z" />
      </>
    ),
    bell: (
      <>
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
        <path d="M10 21h4" />
      </>
    ),
  };

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icons[name]}
    </svg>
  );
}

export default function OverviewPage({
  isConnected,
  onOpenMap,
  onOpenFootage,
  onOpenPredictor,
  onOpenAnalytics,
  onOpenDemo,
}) {
  const features = [
    { label: "Real-Time Monitoring", icon: "monitor", onClick: onOpenMap },
    { label: "Drone Surveillance", icon: "drone", onClick: onOpenFootage },
    { label: "Risk Prediction", icon: "risk", onClick: onOpenPredictor },
    { label: "Resource Management", icon: "resources", onClick: onOpenPredictor },
    { label: "Data Analytics", icon: "analytics", onClick: onOpenAnalytics },
  ];

  return (
    <section className="overview-page" aria-label="Dashboard overview">
      <div className="overview-hero">
        <div className="overview-top-controls" role="group" aria-label="Account controls">
          <span className="overview-notification" role="img" aria-label="Notifications">
            <LandingIcon name="bell" />
          </span>
          <span className="overview-avatar" role="img" aria-label="User avatar, SJ">SJ</span>
        </div>

        <div className="overview-copy">
          <p className={`overview-status${isConnected ? " is-online" : " is-offline"}`}>
            <span className="overview-status-dot" aria-hidden="true" />
            {isConnected ? "Real-Time Monitoring" : "Backend Offline"}
          </p>
          <h1>
            <span>Smarter Response.</span>
            <span>Safer <span className="overview-accent">Tomorrow.</span></span>
          </h1>
          <p className="overview-description">
            AI-powered disaster management with
            <br />
            real-time insights and drone surveillance.
          </p>
          <div className="overview-actions">
            <button type="button" className="overview-button overview-button-primary" onClick={onOpenMap}>
              <span>View Dashboard</span>
              <LandingIcon name="arrow" />
            </button>
            <button type="button" className="overview-button overview-button-secondary" onClick={onOpenDemo}>
              <LandingIcon name="play" />
              <span>Watch Demo</span>
            </button>
          </div>
        </div>
      </div>

      <nav className="overview-feature-nav" aria-label="Dashboard features">
        {features.map((feature) => (
          <button
            className="overview-feature-card"
            key={feature.label}
            type="button"
            onClick={feature.onClick}
          >
            <LandingIcon name={feature.icon} />
            <span>{feature.label}</span>
            <LandingIcon name="arrow" />
          </button>
        ))}
      </nav>

      <div className="overview-bottom-space" aria-hidden="true">
        <div className="overview-divider" />
      </div>
    </section>
  );
}
