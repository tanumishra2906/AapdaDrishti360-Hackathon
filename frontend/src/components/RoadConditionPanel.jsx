import { useState } from "react";
import { api } from "../api/client";

const LOCATION_REQUIRED_MESSAGE = "Obstruction detected — location verification required.";
const NO_ALTERNATIVE_MESSAGE = "No verified safe alternative route available.";

function formatCategory(value) {
  return String(value || "Visible road obstruction")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function metric(value, suffix = "") {
  const number = Number(value);
  return Number.isFinite(number) ? `${number.toFixed(1)}${suffix}` : "Not available";
}

export default function RoadConditionPanel({
  conditions = [],
  selectedId,
  onSelect,
  isLocating,
  onBeginLocation,
  onCancelLocation,
  onUpdate,
  actionError,
}) {
  const [busyAction, setBusyAction] = useState("");
  const condition = conditions.find((item) => item.detection_id === selectedId) || conditions[0];
  if (!condition) return null;

  const route = condition.route_recalculation?.suggested_route;
  const routeMessage = condition.route_recalculation?.message;
  const isConfirmed = condition.verification_status === "confirmed";

  const update = async (verificationStatus, availabilityStatus) => {
    setBusyAction(verificationStatus);
    try {
      await onUpdate?.(condition.detection_id, verificationStatus, availabilityStatus);
    } finally {
      setBusyAction("");
    }
  };

  return (
    <aside className="road-condition-panel" aria-label="Active drone-detected road condition">
      <div className="road-condition-panel-heading">
        <div>
          <div className="eyebrow">DYNAMIC ROAD CONDITION</div>
          <strong>{formatCategory(condition.category)}</strong>
        </div>
        <span className={`road-condition-status is-${condition.availability_status}`}>
          {condition.availability_status}
        </span>
      </div>

      {conditions.length > 1 && (
        <select
          value={condition.detection_id}
          onChange={(event) => onSelect?.(event.target.value)}
          className="road-condition-select"
          aria-label="Select road-condition incident"
        >
          {conditions.map((item) => (
            <option key={item.detection_id} value={item.detection_id}>
              {formatCategory(item.category)} · {item.source_filename}
            </option>
          ))}
        </select>
      )}

      <p className="road-condition-reason">{condition.reason}</p>
      <div className="road-condition-metrics">
        <span><small>Confidence</small>{Math.round(Number(condition.confidence || 0) * 100)}%</span>
        <span><small>AI status</small>{condition.verification_status}</span>
        <span><small>Severity</small>{condition.severity || "unknown"}</span>
        <span><small>Road segment</small>{condition.road_segment?.name || "Unmatched"}</span>
        <span><small>Detected</small>{condition.detected_at ? new Date(condition.detected_at).toLocaleString() : "Not available"}</span>
        <span><small>Location source</small>{condition.location_source?.replaceAll("_", " ") || "Manual verification required"}</span>
      </div>

      {!condition.road_segment && (
        <div className="road-condition-warning">
          {condition.location_message || LOCATION_REQUIRED_MESSAGE}
          {condition.road_match_message && <small>{condition.road_match_message}</small>}
          <button type="button" onClick={isLocating ? onCancelLocation : onBeginLocation}>
            {isLocating ? "Cancel map selection" : "Select road location on map"}
          </button>
          {isLocating && <small>Click the affected road segment on the map.</small>}
        </div>
      )}

      {route ? (
        <div className="road-condition-route-card">
          <div className="road-condition-route-title">AI-Suggested Alternative Route</div>
          <strong>{route.village} → {route.site}</strong>
          <div className="road-condition-route-grid">
            <span><small>Original status</small>{route.original_route_status}</span>
            <span><small>Alternative distance</small>{metric(route.alternative_distance_km, " km")}</span>
            <span><small>Travel time</small>{metric(route.alternative_travel_time_min, " min")}</span>
            <span><small>Added distance / time</small>+{metric(route.additional_distance_km, " km")} / +{metric(route.additional_travel_time_min, " min")}</span>
          </div>
          {route.hazard_warning && <p className="road-condition-hazard-warning">{route.hazard_warning}</p>}
          <small>Route remains advisory until reviewed by an operator. No vehicle is dispatched automatically.</small>
        </div>
      ) : condition.road_segment && (
        <div className="road-condition-no-route">
          {routeMessage || NO_ALTERNATIVE_MESSAGE}
        </div>
      )}

      {condition.evidence_reference && (
        <a
          href={api.getAIOutputUrl(condition.evidence_reference)}
          target="_blank"
          rel="noreferrer"
          className="road-condition-evidence"
        >
          <img src={api.getAIOutputUrl(condition.evidence_reference)} alt="Drone evidence for road obstruction" />
          <span>Open detection evidence</span>
        </a>
      )}

      {(actionError) && <p className="road-condition-action-error" role="alert">{actionError}</p>}
      <div className="road-condition-actions">
        {!isConfirmed && condition.road_segment && (
          <button
            type="button"
            className="is-confirm"
            disabled={Boolean(busyAction)}
            onClick={() => update("confirmed", condition.availability_status)}
          >
            {busyAction === "confirmed" ? "Saving…" : "Confirm condition & route review"}
          </button>
        )}
        <button
          type="button"
          className="is-clear"
          disabled={Boolean(busyAction)}
          onClick={() => update("cleared", "cleared")}
        >
          {busyAction === "cleared" ? "Clearing…" : "Mark road cleared"}
        </button>
      </div>
    </aside>
  );
}
