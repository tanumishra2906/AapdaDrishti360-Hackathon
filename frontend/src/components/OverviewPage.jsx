import { useState } from "react";

export default function OverviewPage({ onOpenMap, onOpenFootage }) {
  const [imageAvailable, setImageAvailable] = useState(true);

  return (
    <section className={`overview-hero${imageAvailable ? " has-image" : " image-unavailable"}`}>
      {imageAvailable && (
        <img
          className="overview-hero-image"
          src="/images/landing-disaster.jpg"
          alt=""
          onError={() => setImageAvailable(false)}
        />
      )}
      <div className="overview-copy">
        <p className="overview-status">Disaster Response Coordination</p>
        <h1>
          <span className="overview-accent">Predict Risk.</span>
          <span>Plan Evacuation.</span>
          <span>Accelerate Rescue.</span>
        </h1>
        <p className="overview-description">
          AapdaDrishti360 connects evacuation planning, drone-footage review and relief estimation in one operational workflow.
        </p>
        <div className="overview-actions">
          <button type="button" className="overview-button overview-button-primary" onClick={onOpenMap}>
            Open Tactical Map
          </button>
          <button type="button" className="overview-button overview-button-secondary" onClick={onOpenFootage}>
            Review Drone Footage
          </button>
        </div>
      </div>
    </section>
  );
}
