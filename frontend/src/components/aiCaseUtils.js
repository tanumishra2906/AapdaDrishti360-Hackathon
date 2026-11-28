export const CASE_STATUSES = Object.freeze({
  AI_CANDIDATE: "AI Candidate",
  PENDING: "Pending Officer Review",
  SECOND_REVIEW: "Second Review",
  VERIFIED: "Verified Potential Survivor",
  RESPONDER: "Rescue Personnel",
  DISMISSED: "Dismissed",
  MISSION_CREATED: "Mission Created",
  ARCHIVED: "Archived",
});

export const MISSION_STATUSES = Object.freeze({
  AUTHORIZED: "Authorized",
  IN_TRANSIT: "In Transit",
  REACHED_TARGET: "Reached Target",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
});

const ACTIVE_MISSION_STATUSES = new Set([
  MISSION_STATUSES.AUTHORIZED,
  MISSION_STATUSES.IN_TRANSIT,
  MISSION_STATUSES.REACHED_TARGET,
]);

const MISSION_TRANSITIONS = Object.freeze({
  [MISSION_STATUSES.AUTHORIZED]: [MISSION_STATUSES.IN_TRANSIT, MISSION_STATUSES.CANCELLED],
  [MISSION_STATUSES.IN_TRANSIT]: [MISSION_STATUSES.REACHED_TARGET, MISSION_STATUSES.CANCELLED],
  [MISSION_STATUSES.REACHED_TARGET]: [MISSION_STATUSES.COMPLETED, MISSION_STATUSES.CANCELLED],
  [MISSION_STATUSES.COMPLETED]: [],
  [MISSION_STATUSES.CANCELLED]: [],
});

const REVIEW_STATUS_ALIASES = Object.freeze({
  "ai candidate": CASE_STATUSES.AI_CANDIDATE,
  pending: CASE_STATUSES.PENDING,
  "pending officer review": CASE_STATUSES.PENDING,
  second_review: CASE_STATUSES.SECOND_REVIEW,
  "second review": CASE_STATUSES.SECOND_REVIEW,
  verified: CASE_STATUSES.VERIFIED,
  "verified potential survivor": CASE_STATUSES.VERIFIED,
  responder: CASE_STATUSES.RESPONDER,
  "rescue personnel": CASE_STATUSES.RESPONDER,
  dismissed: CASE_STATUSES.DISMISSED,
  mission_created: CASE_STATUSES.MISSION_CREATED,
  "mission created": CASE_STATUSES.MISSION_CREATED,
  archived: CASE_STATUSES.ARCHIVED,
});

export function missionMatchesCase(mission, item) {
  return mission?.case_id === item?.case_id
    && (!mission.job_id || !item.job_id || mission.job_id === item.job_id);
}

export function normalizeMissions(missions, operator = "Field Officer") {
  if (!Array.isArray(missions)) return [];
  return missions.filter((mission) => mission && typeof mission === "object").map((mission) => {
    const oldStatus = String(mission.status || "").trim();
    const status = Object.values(MISSION_STATUSES).includes(oldStatus)
      ? oldStatus
      : oldStatus.toLowerCase() === "completed"
        ? MISSION_STATUSES.COMPLETED
        : oldStatus.toLowerCase() === "cancelled" || oldStatus.toLowerCase() === "canceled"
          ? MISSION_STATUSES.CANCELLED
          : MISSION_STATUSES.AUTHORIZED;
    const createdAt = mission.created_at || mission.creation_time || mission.status_updated_at || "";
    const statusUpdatedAt = mission.status_updated_at || createdAt;
    const statusHistory = Array.isArray(mission.status_history) && mission.status_history.length
      ? mission.status_history
      : [{ status, timestamp: statusUpdatedAt, operator: mission.officer || mission.authorizing_officer || operator }];
    return {
      ...mission,
      source_filename: mission.source_filename || mission.source_video || "",
      target_type: mission.target_type || mission.case_type || "Potential Survivor",
      officer: mission.officer || mission.authorizing_officer || operator,
      authorizing_officer: mission.authorizing_officer || mission.officer || operator,
      created_at: createdAt,
      creation_time: mission.creation_time || createdAt,
      eta: mission.eta ?? mission.estimated_eta_minutes,
      estimated_eta_minutes: mission.estimated_eta_minutes ?? mission.eta,
      status,
      status_updated_at: statusUpdatedAt,
      status_history: statusHistory,
    };
  });
}

export function hasActiveMissionForCase(missions, item) {
  return missions.some((mission) => missionMatchesCase(mission, item)
    && ACTIVE_MISSION_STATUSES.has(mission.status));
}

export function hasMissionForCase(missions, item) {
  return missions.some((mission) => missionMatchesCase(mission, item)
    && mission.status !== MISSION_STATUSES.CANCELLED);
}

export function isMissionProtectedFromDeletion(mission) {
  const status = String(mission?.status || "").trim().toLowerCase();
  return [
    "active",
    "authorized",
    "in transit",
    "reached target",
    "completed",
    "verified",
    "mission created",
    "dispatched",
    "en route",
    "en_route",
    "in_progress",
    "in progress",
    "ongoing",
  ].includes(status) || status.includes("completed");
}

export function getReviewAfterMissionCancellation(mission, operator = "Field Officer") {
  const previousReview = mission?.review_before_mission || {};
  return {
    ...previousReview,
    status: mission?.review_status_before_mission || previousReview.status || CASE_STATUSES.VERIFIED,
    officer: previousReview.officer || mission?.officer || mission?.authorizing_officer || operator,
    reviewed_at: previousReview.reviewed_at || mission?.created_at || mission?.creation_time,
  };
}

export function createMissionRecord({
  caseItem,
  job,
  unit,
  officer,
  review = {},
  region,
  createdAt = new Date().toISOString(),
  missionId = `MISSION-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
}) {
  const status = MISSION_STATUSES.AUTHORIZED;
  return {
    mission_id: missionId,
    job_id: caseItem.job_id || job?.job_id,
    case_id: caseItem.case_id,
    source_filename: caseItem.source_filename || job?.source_filename || "",
    target_type: caseItem.case_type || getCaseType(caseItem),
    estimated_lat: caseItem.estimated_lat,
    estimated_lon: caseItem.estimated_lon,
    coordinate_source: caseItem.coordinate_source || job?.coordinate_source || "",
    selected_rescue_unit: unit.name,
    officer,
    authorizing_officer: officer,
    created_at: createdAt,
    creation_time: createdAt,
    eta: unit.etaMin,
    estimated_eta_minutes: unit.etaMin,
    status,
    status_updated_at: createdAt,
    status_history: [{ status, timestamp: createdAt, operator: officer }],
    review_status_before_mission: review.status || CASE_STATUSES.VERIFIED,
    review_before_mission: review,
    region,
  };
}

export function transitionMission(mission, nextStatus, operator, timestamp = new Date().toISOString(), cancellationReason = "") {
  if (!MISSION_TRANSITIONS[mission?.status]?.includes(nextStatus)) {
    throw new Error(`Cannot transition mission from ${mission?.status || "unknown"} to ${nextStatus}.`);
  }
  const reason = String(cancellationReason || "").trim();
  if (nextStatus === MISSION_STATUSES.CANCELLED && !reason) {
    throw new Error("A cancellation reason is required.");
  }
  return {
    ...mission,
    status: nextStatus,
    status_updated_at: timestamp,
    ...(nextStatus === MISSION_STATUSES.CANCELLED ? { cancellation_reason: reason } : {}),
    status_history: [
      ...(Array.isArray(mission.status_history) ? mission.status_history : []),
      { status: nextStatus, timestamp, operator },
    ],
  };
}

export function normalizeReviewStatus(status) {
  const key = String(status || "").trim().toLowerCase();
  return REVIEW_STATUS_ALIASES[key] || CASE_STATUSES.PENDING;
}

export function normalizeReviewRecords(records, missions = []) {
  if (!records || typeof records !== "object" || Array.isArray(records)) return {};

  return Object.fromEntries(Object.entries(records).map(([caseId, record]) => {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      return [caseId, { status: CASE_STATUSES.PENDING }];
    }

    const originalStatus = String(record.status || "");
    const knownStatus = REVIEW_STATUS_ALIASES[originalStatus.trim().toLowerCase()];
    const normalized = {
      ...record,
      status: knownStatus === CASE_STATUSES.AI_CANDIDATE
        ? CASE_STATUSES.PENDING
        : knownStatus || CASE_STATUSES.PENDING,
    };
    if (originalStatus && !knownStatus) normalized.legacy_status = originalStatus;

    const mission = missions.find((item) => (
      item?.case_id === caseId
      && !["cancelled", "canceled"].includes(String(item.status || "").trim().toLowerCase())
    ));
    if (mission && normalized.status !== CASE_STATUSES.ARCHIVED) {
      if (normalized.status !== CASE_STATUSES.MISSION_CREATED) {
        normalized.previous_status = normalized.status;
      }
      normalized.status = CASE_STATUSES.MISSION_CREATED;
      normalized.mission_id = normalized.mission_id || mission.mission_id;
      normalized.verified_at = normalized.verified_at || normalized.reviewed_at;
    }
    return [caseId, normalized];
  }));
}

export function getReviewStatus(item, reviews, missions = []) {
  if (item?.archived || item?.status === CASE_STATUSES.ARCHIVED) return CASE_STATUSES.ARCHIVED;
  if (hasMissionForCase(missions, item)) return CASE_STATUSES.MISSION_CREATED;
  return normalizeReviewStatus(
    reviews?.[item?.case_id]?.status || item?.review_status || item?.status,
  );
}

export function getOfficerReviewQueue(items, reviews, missions = []) {
  return items.filter((item) => [
    CASE_STATUSES.PENDING,
    CASE_STATUSES.SECOND_REVIEW,
  ].includes(getReviewStatus(item, reviews, missions)));
}

export function matchesReviewStatusFilter(item, status, reviews, missions = []) {
  if (status === "ALL") return true;
  if (status === CASE_STATUSES.AI_CANDIDATE) {
    return !item?.archived && (item?.candidate_status || item?.status) === CASE_STATUSES.AI_CANDIDATE;
  }
  return getReviewStatus(item, reviews, missions) === status;
}

export function canDispatchCase(item, reviews, missions = []) {
  return getReviewStatus(item, reviews, missions) === CASE_STATUSES.VERIFIED
    && !hasMissionForCase(missions, item);
}

export function hasDismissalReason(reason) {
  return Boolean(String(reason || "").trim());
}

export function getCaseType(item) {
  if (item?.case_type) return item.case_type;
  if (Number(item?.people_count) > 0) return "Potential Survivor";

  const disasterType = String(item?.disaster_type || item?.analysis_mode || "").toLowerCase();
  const hazardFlags = Array.isArray(item?.hazard_flags) ? item.hazard_flags.join(" ").toLowerCase() : "";
  if (disasterType === "fire" || /fire|smoke/.test(hazardFlags)) return "Fire / Smoke Hazard";
  if (disasterType === "flood") return "Flood Hazard";
  return "AI Candidate";
}

export function getUploadGroupKey(item) {
  if (item?.source_label === "Demo Dataset") return "demo-dataset";
  if (!item?.source_filename || !item?.processed_at) return "previous-upload";
  return item.job_id
    ? `job:${item.job_id}`
    : `upload:${item.source_filename}:${item.processed_at}`;
}

export function enrichDetectedCases(detectedCases, job, { sourceFilename, analysisMode, region, reviews }) {
  const processedAt = job.processed_at || job.completed_at || new Date().toISOString();
  const selectedMode = job.disaster_type || analysisMode;
  const selectedFilename = job.source_filename || sourceFilename || "Previous Upload";
  return (Array.isArray(detectedCases) ? detectedCases : []).map((detectedCase) => {
    const normalizedStatus = normalizeReviewStatus(
      reviews?.[detectedCase.case_id]?.status
        || detectedCase.review_status
        || detectedCase.status,
    );
    const reviewStatus = normalizedStatus === CASE_STATUSES.AI_CANDIDATE
      ? CASE_STATUSES.PENDING
      : normalizedStatus;
    return {
      ...detectedCase,
      job_id: job.job_id,
      source_filename: detectedCase.source_filename || selectedFilename,
      model_display_name: job.model_display_name || detectedCase.model_display_name,
      analysis_mode: selectedMode,
      region,
      processed_at: job.processed_at || processedAt,
      processed_video_url: job.processed_video_url || "",
      case_type: getCaseType({ ...detectedCase, disaster_type: selectedMode }),
      status: reviewStatus,
      review_status: reviewStatus,
      candidate_status: detectedCase.candidate_status || CASE_STATUSES.AI_CANDIDATE,
      disaster_type: selectedMode,
      coordinate_source: detectedCase.coordinate_source || job.coordinate_source,
      source_label: "AI Processed Upload",
    };
  });
}

export function deduplicateCases(items) {
  const casesByKey = new Map();
  for (const item of items) {
    const key = `${item?.job_id || "previous-upload"}::${item?.case_id || ""}`;
    casesByKey.set(key, item);
  }
  return [...casesByKey.values()];
}
