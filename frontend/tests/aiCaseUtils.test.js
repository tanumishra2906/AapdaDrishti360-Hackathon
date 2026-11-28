import assert from "node:assert/strict";
import test from "node:test";
import {
  CASE_STATUSES,
  MISSION_STATUSES,
  canDispatchCase,
  createMissionRecord,
  enrichDetectedCases,
  getReviewAfterMissionCancellation,
  getOfficerReviewQueue,
  getReviewStatus,
  hasActiveMissionForCase,
  hasDismissalReason,
  isMissionProtectedFromDeletion,
  matchesReviewStatusFilter,
  normalizeMissions,
  normalizeReviewRecords,
  transitionMission,
} from "../src/components/aiCaseUtils.js";

test("legacy review codes migrate without losing officer evidence", () => {
  const reviews = normalizeReviewRecords({
    caseA: { status: "verified", officer: "Field Officer", reviewed_at: "2026-01-01T10:00:00Z" },
    caseB: { status: "second_review" },
    caseC: { status: "dismissed", dismissal_reason: "No person visible" },
  });

  assert.equal(reviews.caseA.status, CASE_STATUSES.VERIFIED);
  assert.equal(reviews.caseA.officer, "Field Officer");
  assert.equal(reviews.caseA.reviewed_at, "2026-01-01T10:00:00Z");
  assert.equal(reviews.caseB.status, CASE_STATUSES.SECOND_REVIEW);
  assert.equal(reviews.caseC.status, CASE_STATUSES.DISMISSED);
  assert.equal(reviews.caseC.dismissal_reason, "No person visible");
});

test("an existing mission migrates a verified review to Mission Created", () => {
  const [review] = Object.values(normalizeReviewRecords(
    { caseA: { status: "verified", officer: "Field Officer", reviewed_at: "2026-01-01T10:00:00Z" } },
    [{ mission_id: "mission-1", case_id: "caseA" }],
  ));

  assert.equal(review.status, CASE_STATUSES.MISSION_CREATED);
  assert.equal(review.previous_status, CASE_STATUSES.VERIFIED);
  assert.equal(review.verified_at, "2026-01-01T10:00:00Z");
  assert.equal(review.mission_id, "mission-1");
});

test("only pending and second-review cases enter the officer queue", () => {
  const cases = Object.values(CASE_STATUSES).map((status) => ({
    case_id: status,
    status,
    archived: status === CASE_STATUSES.ARCHIVED,
    candidate_status: CASE_STATUSES.AI_CANDIDATE,
  }));
  const reviews = Object.fromEntries(cases.map((item) => [item.case_id, { status: item.status }]));
  const queue = getOfficerReviewQueue(cases, reviews);

  assert.deepEqual(queue.map((item) => item.case_id), [
    CASE_STATUSES.PENDING,
    CASE_STATUSES.SECOND_REVIEW,
  ]);
});

test("registry status filters cover every lifecycle state", () => {
  const cases = Object.values(CASE_STATUSES).map((status) => ({
    case_id: status,
    status,
    candidate_status: CASE_STATUSES.AI_CANDIDATE,
    archived: status === CASE_STATUSES.ARCHIVED,
  }));
  const reviews = Object.fromEntries(cases.map((item) => [item.case_id, { status: item.status }]));

  for (const status of Object.values(CASE_STATUSES)) {
    const item = cases.find((candidate) => (
      status === CASE_STATUSES.AI_CANDIDATE
        ? candidate.candidate_status === status
        : getReviewStatus(candidate, reviews) === status
    ));
    assert.ok(item, `missing test case for ${status}`);
    assert.equal(matchesReviewStatusFilter(item, status, reviews), true, status);
  }
});

test("dispatch requires a verified case and is blocked after mission creation", () => {
  const item = { case_id: "caseA", job_id: "jobA" };
  assert.equal(canDispatchCase(item, { caseA: { status: CASE_STATUSES.PENDING } }), false);
  assert.equal(canDispatchCase(item, { caseA: { status: CASE_STATUSES.SECOND_REVIEW } }), false);
  assert.equal(canDispatchCase(item, { caseA: { status: CASE_STATUSES.RESPONDER } }), false);
  assert.equal(canDispatchCase(item, { caseA: { status: CASE_STATUSES.DISMISSED } }), false);
  assert.equal(canDispatchCase(item, { caseA: { status: CASE_STATUSES.VERIFIED } }), true);
  assert.equal(canDispatchCase(item, { caseA: { status: CASE_STATUSES.VERIFIED } }, [
    { case_id: "caseA", job_id: "jobA", mission_id: "mission-1" },
  ]), false);
});

test("legacy mission records migrate without losing identifiers or timestamps", () => {
  const [mission] = normalizeMissions([{
    mission_id: "mission-old",
    case_id: "caseA",
    job_id: "jobA",
    creation_time: "2026-01-01T10:00:00Z",
    estimated_eta_minutes: 14,
    status: "Mission Created",
  }]);

  assert.equal(mission.status, MISSION_STATUSES.AUTHORIZED);
  assert.equal(mission.created_at, "2026-01-01T10:00:00Z");
  assert.equal(mission.eta, 14);
  assert.deepEqual(mission.status_history, [{
    status: MISSION_STATUSES.AUTHORIZED,
    timestamp: "2026-01-01T10:00:00Z",
    operator: "Field Officer",
  }]);
});

test("a verified case creates a complete authorized mission record", () => {
  const caseItem = {
    case_id: "caseA",
    job_id: "jobA",
    source_filename: "assam.mp4",
    case_type: "Potential Survivor",
    estimated_lat: 20.25,
    estimated_lon: 85.8,
    coordinate_source: "uploaded_drone_telemetry",
  };
  const review = { status: CASE_STATUSES.VERIFIED, officer: "Field Officer", verified_at: "verified-at" };
  assert.equal(canDispatchCase(caseItem, { caseA: { status: CASE_STATUSES.PENDING } }), false);
  assert.equal(canDispatchCase(caseItem, { caseA: review }), true);

  const mission = createMissionRecord({
    caseItem,
    job: { job_id: "jobA", source_filename: "fallback.mp4" },
    unit: { name: "Rescue Unit 12", etaMin: 14 },
    officer: "Field Officer",
    review,
    region: "odisha",
    createdAt: "created-at",
    missionId: "mission-1",
  });

  assert.deepEqual({
    mission_id: mission.mission_id,
    case_id: mission.case_id,
    job_id: mission.job_id,
    source_filename: mission.source_filename,
    target_type: mission.target_type,
    estimated_lat: mission.estimated_lat,
    estimated_lon: mission.estimated_lon,
    coordinate_source: mission.coordinate_source,
    selected_rescue_unit: mission.selected_rescue_unit,
    officer: mission.officer,
    created_at: mission.created_at,
    eta: mission.eta,
    status: mission.status,
    status_updated_at: mission.status_updated_at,
  }, {
    mission_id: "mission-1",
    case_id: "caseA",
    job_id: "jobA",
    source_filename: "assam.mp4",
    target_type: "Potential Survivor",
    estimated_lat: 20.25,
    estimated_lon: 85.8,
    coordinate_source: "uploaded_drone_telemetry",
    selected_rescue_unit: "Rescue Unit 12",
    officer: "Field Officer",
    created_at: "created-at",
    eta: 14,
    status: MISSION_STATUSES.AUTHORIZED,
    status_updated_at: "created-at",
  });
  assert.equal(mission.status_history[0].operator, "Field Officer");
});

test("mission status transitions preserve a timestamped operator timeline", () => {
  const authorized = {
    mission_id: "mission-1",
    status: MISSION_STATUSES.AUTHORIZED,
    status_history: [{ status: MISSION_STATUSES.AUTHORIZED, timestamp: "t0", operator: "Officer A" }],
  };
  const inTransit = transitionMission(authorized, MISSION_STATUSES.IN_TRANSIT, "Officer B", "t1");
  const reached = transitionMission(inTransit, MISSION_STATUSES.REACHED_TARGET, "Officer C", "t2");
  const completed = transitionMission(reached, MISSION_STATUSES.COMPLETED, "Officer D", "t3");

  assert.equal(completed.status, MISSION_STATUSES.COMPLETED);
  assert.equal(completed.status_updated_at, "t3");
  assert.deepEqual(completed.status_history.map((entry) => entry.status), [
    MISSION_STATUSES.AUTHORIZED,
    MISSION_STATUSES.IN_TRANSIT,
    MISSION_STATUSES.REACHED_TARGET,
    MISSION_STATUSES.COMPLETED,
  ]);
  assert.deepEqual(completed.status_history.map((entry) => entry.operator), [
    "Officer A",
    "Officer B",
    "Officer C",
    "Officer D",
  ]);
  assert.throws(() => transitionMission(completed, MISSION_STATUSES.CANCELLED, "Officer E", "t4", "reason"), /Cannot transition/);
});

test("mission cancellation requires a reason and restores saved officer review", () => {
  const mission = {
    mission_id: "mission-1",
    case_id: "caseA",
    job_id: "jobA",
    status: MISSION_STATUSES.IN_TRANSIT,
    review_status_before_mission: CASE_STATUSES.VERIFIED,
    review_before_mission: { status: CASE_STATUSES.VERIFIED, officer: "Field Officer", reviewed_at: "verified-at" },
  };
  assert.throws(() => transitionMission(mission, MISSION_STATUSES.CANCELLED, "Field Officer", "cancelled-at"), /reason is required/);

  const cancelled = transitionMission(mission, MISSION_STATUSES.CANCELLED, "Field Officer", "cancelled-at", "Weather unsafe");
  const restoredReview = getReviewAfterMissionCancellation(cancelled);
  assert.equal(cancelled.cancellation_reason, "Weather unsafe");
  assert.equal(cancelled.status_history.at(-1).operator, "Field Officer");
  assert.equal(restoredReview.status, CASE_STATUSES.VERIFIED);
  assert.equal(restoredReview.officer, "Field Officer");
  assert.equal(restoredReview.reviewed_at, "verified-at");
  assert.equal(canDispatchCase({ case_id: "caseA", job_id: "jobA" }, { caseA: restoredReview }, [cancelled]), true);
  assert.equal(
    normalizeReviewRecords({ caseA: restoredReview }, [cancelled]).caseA.status,
    CASE_STATUSES.VERIFIED,
  );
});

test("only active mission statuses count toward duplicate active dispatch checks", () => {
  const item = { case_id: "caseA", job_id: "jobA" };
  assert.equal(hasActiveMissionForCase([{ ...item, status: MISSION_STATUSES.AUTHORIZED }], item), true);
  assert.equal(hasActiveMissionForCase([{ ...item, status: MISSION_STATUSES.IN_TRANSIT }], item), true);
  assert.equal(hasActiveMissionForCase([{ ...item, status: MISSION_STATUSES.COMPLETED }], item), false);
  assert.equal(hasActiveMissionForCase([{ ...item, status: MISSION_STATUSES.CANCELLED }], item), false);
  assert.equal(canDispatchCase(item, { caseA: { status: CASE_STATUSES.VERIFIED } }, [
    { ...item, status: MISSION_STATUSES.AUTHORIZED },
  ]), false);
  assert.equal(canDispatchCase(item, { caseA: { status: CASE_STATUSES.VERIFIED } }, [
    { ...item, status: MISSION_STATUSES.COMPLETED },
  ]), false);
  assert.equal(hasActiveMissionForCase([{
    case_id: "caseA",
    job_id: "another-job",
    status: MISSION_STATUSES.AUTHORIZED,
  }], item), false);
  assert.equal(canDispatchCase(item, { caseA: { status: CASE_STATUSES.VERIFIED } }, [
    { ...item, status: MISSION_STATUSES.CANCELLED },
  ]), true);
});

test("active and completed mission cases are protected from permanent deletion", () => {
  for (const status of [
    MISSION_STATUSES.AUTHORIZED,
    MISSION_STATUSES.IN_TRANSIT,
    MISSION_STATUSES.REACHED_TARGET,
    MISSION_STATUSES.COMPLETED,
    "Mission Created",
  ]) {
    assert.equal(isMissionProtectedFromDeletion({ status }), true, status);
  }
  assert.equal(isMissionProtectedFromDeletion({ status: MISSION_STATUSES.CANCELLED }), false);
});

test("dismissal reason must contain non-whitespace text", () => {
  assert.equal(hasDismissalReason("  "), false);
  assert.equal(hasDismissalReason("No person visible"), true);
});

test("completed job enrichment exposes stable candidate metadata and queues it for review", () => {
  const [item] = enrichDetectedCases([{
    case_id: "jobA-CASE-001",
    status: CASE_STATUSES.AI_CANDIDATE,
    track_id: 17,
    first_seen: "00:00:02.000",
    last_seen: "00:00:06.000",
    frames_observed: 18,
    confidence: 0.91,
    people_count: 1,
    evidence_timestamp: "00:00:04.500",
    qualification_summary: "Observed across at least 18 frames.",
  }], {
    job_id: "jobA",
    disaster_type: "flood",
    source_filename: "assam.mp4",
    model_display_name: "Flood model",
    processed_at: "2026-01-01T10:00:00Z",
  }, {
    sourceFilename: "fallback.mp4",
    region: "odisha",
    reviews: {},
  });

  assert.equal(item.status, CASE_STATUSES.PENDING);
  assert.equal(item.candidate_status, CASE_STATUSES.AI_CANDIDATE);
  assert.equal(item.source_filename, "assam.mp4");
  assert.equal(item.track_id, 17);
  assert.equal(item.frames_observed, 18);
  assert.equal(item.case_type, "Potential Survivor");
  assert.equal(item.processed_at, "2026-01-01T10:00:00Z");
  assert.equal(getOfficerReviewQueue([item], {})[0], item);
});
