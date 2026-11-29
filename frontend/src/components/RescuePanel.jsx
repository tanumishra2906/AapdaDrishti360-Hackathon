import { useEffect, useState } from "react";
import { api } from "../api/client";
import { PRIORITY_COLOR, PRIORITY_BG } from "./HazardZoneColor";
import ProvenanceBadge from "./ProvenanceBadge";
import LiveDroneConsole from "./LiveDroneConsole";
import {
  CASE_STATUSES,
  deduplicateCases,
  getCaseType,
  getReviewStatus,
  getUploadGroupKey,
  isMissionProtectedFromDeletion,
  matchesReviewStatusFilter,
  normalizeReviewRecords,
  normalizeReviewStatus,
} from "./aiCaseUtils";

const REVIEW_LABELS = Object.fromEntries(
  Object.values(CASE_STATUSES).map((status) => [status, status]),
);
const LOCAL_OPERATOR = "Field Officer";

function readStoredObject(key) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}

function readStoredCases(key) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function readStoredIds(key) {
  const stored = readStoredCases(key);
  return stored.filter((item) => typeof item === "string");
}

function isDemoCase(item) {
  if (item?.source_label === "AI Processed Upload") return false;
  return item?.source_label === "Demo Dataset" || item?.is_demo === true || item?.simulated === true;
}

function sameCaseRecord(left, right) {
  if (left?.case_id !== right?.case_id) return false;
  if (left?.job_id && right?.job_id) return left.job_id === right.job_id;
  return getUploadGroupKey(left) === getUploadGroupKey(right);
}

function missionMatchesCase(mission, item) {
  if (!mission?.case_id || mission.case_id !== item?.case_id) return false;
  return !mission.job_id || !item.job_id || mission.job_id === item.job_id;
}

function formatConfidence(confidence) {
  if (confidence == null || !Number.isFinite(Number(confidence))) return "Not available";
  const value = Number(confidence);
  return `${Math.round(value > 1 ? value : value * 100)}%`;
}

function formatCoordinates(lat, lon) {
  if (lat == null || lon == null || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return "Not available";
  return `${Number(lat).toFixed(6)}, ${Number(lon).toFixed(6)}`;
}

function shortCaseId(caseId) {
  if (typeof caseId !== "string" || !caseId) return "AI Candidate";
  return caseId.length > 20 ? `…${caseId.slice(-12)}` : caseId;
}

function formatProcessedAt(value) {
  if (!value) return "Processing time not available";
  if (/^\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(String(value))) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Processing time not available" : date.toLocaleString();
}

function getCaseKey(item) {
  return `${item?.job_id || "previous-upload"}::${item?.case_id || ""}`;
}

function groupCases(items, region, reviews, missions) {
  const groups = new Map();
  for (const original of items) {
    const item = {
      ...original,
      case_type: getCaseType(original),
      review_status: getReviewStatus(original, reviews, missions),
    };
    const key = getUploadGroupKey(item);
    if (!groups.has(key)) {
      const isDemo = item.source_label === "Demo Dataset";
      const isPrevious = key === "previous-upload";
      groups.set(key, {
        key,
        source_label: isDemo ? "Demo Dataset" : "AI Processed Upload",
        source_filename: isDemo ? "Demo Dataset" : isPrevious ? "Previous Upload" : item.source_filename,
        model_display_name: isDemo ? "Bundled demo dataset" : item.model_display_name || "Not available",
        region: item.region || region,
        processed_at: isPrevious || isDemo ? "" : item.processed_at,
        processed_video_url: item.processed_video_url || "",
        job_id: item.job_id || "",
        cases: [],
      });
    }
    groups.get(key).cases.push(item);
  }

  return [...groups.values()].map((group) => ({
    ...group,
    pending_count: group.cases.filter((item) => item.review_status === CASE_STATUSES.PENDING).length,
    second_review_count: group.cases.filter((item) => item.review_status === CASE_STATUSES.SECOND_REVIEW).length,
    verified_count: group.cases.filter((item) => item.review_status === CASE_STATUSES.VERIFIED).length,
    mission_created_count: group.cases.filter((item) => item.review_status === CASE_STATUSES.MISSION_CREATED).length,
    dismissed_count: group.cases.filter((item) => item.review_status === CASE_STATUSES.DISMISSED).length,
    responder_count: group.cases.filter((item) => item.review_status === CASE_STATUSES.RESPONDER).length,
    archived_count: group.cases.filter((item) => item.review_status === CASE_STATUSES.ARCHIVED).length,
  }));
}

function MetricTile({ label, value }) {
  return (
    <div className="registry-metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export default function RescuePanel({
  region,
  initialConsoleMode = "upload",
}) {
  const [subView, setSubView] = useState("drone");
  const [casesByRegion, setCasesByRegion] = useState({});
  const [loadedRegions, setLoadedRegions] = useState({});
  const [errorsByRegion, setErrorsByRegion] = useState({});
  const [reviewedCasesByRegion, setReviewedCasesByRegion] = useState({});
  const [missionsByRegion, setMissionsByRegion] = useState({});
  const [selectedCase, setSelectedCase] = useState(null);
  const [expandedUploads, setExpandedUploads] = useState({});
  const [uploadFilter, setUploadFilter] = useState("ALL");
  const [modelFilter, setModelFilter] = useState("ALL");
  const [caseTypeFilter, setCaseTypeFilter] = useState("ALL");
  const [reviewStatusFilter, setReviewStatusFilter] = useState("ALL");
  const [priorityFilter, setPriorityFilter] = useState("ALL");
  const [showArchived, setShowArchived] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupError, setCleanupError] = useState("");
  const [cleanupNotice, setCleanupNotice] = useState("");

  const cases = casesByRegion[region] || [];
  const loading = !loadedRegions[region];
  const error = errorsByRegion[region] || null;
  const missions = missionsByRegion[region] || [];
  const reviewedCases = reviewedCasesByRegion[region] || normalizeReviewRecords(
    readStoredObject(`aapda_reviews_${region}`),
    missions,
  );
  const activeCases = cases.filter((item) => (
    !item.archived && getReviewStatus(item, reviewedCases, missions) !== CASE_STATUSES.ARCHIVED
  ));
  const showArchivedCases = showArchived || reviewStatusFilter === CASE_STATUSES.ARCHIVED;
  const visibleCases = showArchivedCases ? cases : activeCases;
  const allUploadGroups = groupCases(cases, region, reviewedCases, missions);
  const uploadGroups = groupCases(visibleCases, region, reviewedCases, missions);
  const pendingCount = activeCases.filter((item) => getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.PENDING).length;
  const secondReviewCount = activeCases.filter((item) => getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.SECOND_REVIEW).length;
  const officerQueueCount = pendingCount + secondReviewCount;
  const responderCount = activeCases.filter((item) => getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.RESPONDER).length;
  const verifiedSurvivorCount = activeCases.filter((item) => (
    getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.VERIFIED
  )).length;
  const dismissedCount = activeCases.filter((item) => getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.DISMISSED).length;
  const missionCreatedCaseCount = activeCases.filter((item) => getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.MISSION_CREATED).length;
  const uploadedVideoCount = allUploadGroups.filter((group) => group.source_label === "AI Processed Upload").length;

  useEffect(() => {
    let active = true;
    api.getRescueCases(region)
      .then((data) => {
        if (!active) return;
        const missions = readStoredCases(`aapda_missions_${region}`);
        const rawReviews = readStoredObject(`aapda_reviews_${region}`);
        const reviews = normalizeReviewRecords(rawReviews, missions);
        let reviewMigrationError = null;
        if (JSON.stringify(rawReviews) !== JSON.stringify(reviews)) {
          try {
            localStorage.setItem(`aapda_reviews_${region}`, JSON.stringify(reviews));
          } catch {
            reviewMigrationError = "Existing officer reviews were loaded, but their status migration could not be saved.";
          }
        }
        const clearedDemoCaseIds = new Set(readStoredIds(`aapda_cleared_demo_case_ids_${region}`));
        const archivedDemoCaseIds = new Set(readStoredIds(`aapda_archived_demo_case_ids_${region}`));
        const savedCases = deduplicateCases(readStoredCases(`aapda_uploaded_cases_${region}`));
        const uploadedCases = savedCases
          .filter((item) => !isDemoCase(item))
          .map((item) => ({
            ...item,
            source_label: "AI Processed Upload",
            status: item.archived
              ? CASE_STATUSES.ARCHIVED
              : normalizeReviewStatus(reviews[item.case_id]?.status || item.review_status || item.status),
            review_status: item.archived
              ? CASE_STATUSES.ARCHIVED
              : normalizeReviewStatus(reviews[item.case_id]?.status || item.review_status || item.status),
          }));
        const savedDemoCases = savedCases.filter((item) => isDemoCase(item));
        const demoCasesFromApi = (Array.isArray(data) ? data : []).map((item) => {
          const savedCase = savedDemoCases.find((saved) => saved.case_id === item.case_id) || {};
          const archived = archivedDemoCaseIds.has(item.case_id) || savedCase.archived;
          const status = archived
            ? CASE_STATUSES.ARCHIVED
            : normalizeReviewStatus(reviews[item.case_id]?.status || savedCase.review_status || item.review_status || item.status);
          return {
            ...item,
            ...savedCase,
            source_label: "Demo Dataset",
            status,
            review_status: status,
            archived,
          };
        }).filter((item) => !clearedDemoCaseIds.has(item.case_id));
        const apiDemoIds = new Set(demoCasesFromApi.map((item) => item.case_id));
        const savedDemoCasesMissingFromApi = savedDemoCases
          .filter((item) => !apiDemoIds.has(item.case_id) && !clearedDemoCaseIds.has(item.case_id))
          .map((item) => {
            const archived = archivedDemoCaseIds.has(item.case_id) || item.archived;
            const status = archived
              ? CASE_STATUSES.ARCHIVED
              : normalizeReviewStatus(reviews[item.case_id]?.status || item.review_status || item.status);
            return {
              ...item,
              source_label: "Demo Dataset",
              status,
              review_status: status,
              archived,
            };
          });
        const demoCases = [...demoCasesFromApi, ...savedDemoCasesMissingFromApi];
        setCasesByRegion((previous) => ({ ...previous, [region]: [...demoCases, ...uploadedCases] }));
        setReviewedCasesByRegion((previous) => ({ ...previous, [region]: reviews }));
        setMissionsByRegion((previous) => ({ ...previous, [region]: missions }));
        setErrorsByRegion((previous) => ({ ...previous, [region]: reviewMigrationError }));
        setLoadedRegions((previous) => ({ ...previous, [region]: true }));
      })
      .catch((err) => {
        if (!active) return;
        setErrorsByRegion((previous) => ({ ...previous, [region]: err.message }));
        setLoadedRegions((previous) => ({ ...previous, [region]: true }));
      });
    return () => { active = false; };
  }, [region]);

  const appendCleanupAudits = (actions) => {
    const key = `aapda_cleanup_audit_${region}`;
    const entries = readStoredCases(key);
    const timestamp = new Date().toISOString();
    const auditEntries = actions.slice(0, 100).map(({ action, recordId }) => ({
      action,
      job_or_case_id: recordId,
      operator: LOCAL_OPERATOR,
      timestamp,
    }));
    localStorage.setItem(key, JSON.stringify([...auditEntries, ...entries].slice(0, 100)));
  };

  const commitCleanupRecords = (uploadedCases, reviews, updatedMissions, action, recordId) => {
    localStorage.setItem(`aapda_uploaded_cases_${region}`, JSON.stringify(uploadedCases));
    setCasesByRegion((previous) => ({
      ...previous,
      [region]: (() => {
        const byRecordKey = new Map(
          (previous[region] || [])
            .filter((item) => item.source_label !== "AI Processed Upload")
            .map((item) => [`${item.source_label || ""}::${getCaseKey(item)}`, item]),
        );
        for (const item of uploadedCases) {
          const normalized = {
            ...item,
            source_label: isDemoCase(item) ? "Demo Dataset" : "AI Processed Upload",
          };
          byRecordKey.set(`${normalized.source_label}::${getCaseKey(normalized)}`, normalized);
        }
        return [...byRecordKey.values()];
      })(),
    }));
    localStorage.setItem(`aapda_reviews_${region}`, JSON.stringify(reviews));
    localStorage.setItem(`aapda_missions_${region}`, JSON.stringify(updatedMissions));
    setReviewedCasesByRegion((previous) => ({ ...previous, [region]: reviews }));
    setMissionsByRegion((previous) => ({ ...previous, [region]: updatedMissions }));
    setUploadFilter("ALL");
    setSelectedCase(null);
    setExpandedUploads({});
    try {
      appendCleanupAudits(Array.isArray(action) ? action : [{ action, recordId }]);
      setCleanupError("");
    } catch {
      setCleanupError("Cleanup completed, but its local audit entry could not be saved.");
    }
  };

  const requestConfirmation = (title, message, confirmLabel, onConfirm) => {
    setCleanupError("");
    setConfirmDialog({ title, message, confirmLabel, onConfirm });
  };

  const runConfirmedCleanup = async () => {
    if (!confirmDialog || cleanupBusy) return;
    setCleanupBusy(true);
    setCleanupError("");
    try {
      const shouldClose = await confirmDialog.onConfirm();
      if (shouldClose !== false) setConfirmDialog(null);
    } catch (cleanupFailure) {
      setCleanupError(cleanupFailure.message || "Cleanup could not be completed.");
    } finally {
      setCleanupBusy(false);
    }
  };

  const archiveCase = (item, auditAction = "archive_case") => {
    try {
      const archivedAt = item.archived_at || new Date().toISOString();
      const missions = readStoredCases(`aapda_missions_${region}`);
      const reviews = normalizeReviewRecords(readStoredObject(`aapda_reviews_${region}`), missions);
      const uploadedCases = readStoredCases(`aapda_uploaded_cases_${region}`).map((storedCase) => (
        sameCaseRecord(storedCase, item)
          ? {
            ...storedCase,
            status: CASE_STATUSES.ARCHIVED,
            archived_from_status: getReviewStatus(storedCase, reviews, missions),
            archived: true,
            archived_at: archivedAt,
            archived_by: LOCAL_OPERATOR,
          }
          : storedCase
      ));
      commitCleanupRecords(
        uploadedCases,
        reviews,
        missions,
        auditAction,
        item.case_id,
      );
      setCleanupNotice(`${item.case_id} was archived. Its review and mission history were retained.`);
      return true;
    } catch (cleanupFailure) {
      setCleanupError(cleanupFailure.message || "Could not archive this case.");
      return false;
    }
  };

  const hasProtectedMission = (item, storedMissions) => storedMissions.some(
    (mission) => missionMatchesCase(mission, item) && isMissionProtectedFromDeletion(mission)
  );

  const removeCaseRecord = (item, { allowOrphan = false } = {}) => {
    const storedCases = readStoredCases(`aapda_uploaded_cases_${region}`);
    const storedMissions = readStoredCases(`aapda_missions_${region}`);
    if (hasProtectedMission(item, storedMissions)) {
      const archived = archiveCase(item, "archive_mission_linked_case");
      if (archived) {
        setCleanupNotice(`${item.case_id} is linked to protected mission history and was archived instead of deleted.`);
      }
      return archived;
    }

    const sameUploadCases = storedCases.filter((storedCase) => (
      item.job_id
        ? storedCase.job_id === item.job_id
        : getUploadGroupKey(storedCase) === getUploadGroupKey(item)
    ));
    if (item.job_id && sameUploadCases.length === 1 && !allowOrphan) {
      return api.deleteAIJob(item.job_id).then(() => removeCaseRecord(item, { allowOrphan: true })).catch((deleteFailure) => {
        if (deleteFailure.status !== 404) throw deleteFailure;
        requestConfirmation(
          "Backend job not found",
          "The processed job has expired or is unavailable. Remove this orphaned local case record anyway?",
          "Remove local case",
          () => removeCaseRecord(item, { allowOrphan: true }),
        );
        return false;
      });
    }

    const remainingCases = storedCases.filter((storedCase) => !sameCaseRecord(storedCase, item));
    const reviews = readStoredObject(`aapda_reviews_${region}`);
    const remainingCaseIds = new Set([
      ...remainingCases.map((storedCase) => storedCase.case_id),
      ...(casesByRegion[region] || []).filter(isDemoCase).map((demoCase) => demoCase.case_id),
    ]);
    if (!remainingCaseIds.has(item.case_id)) delete reviews[item.case_id];
    const updatedMissions = storedMissions.filter((mission) => (
      !missionMatchesCase(mission, item) || isMissionProtectedFromDeletion(mission)
    ));
    commitCleanupRecords(
      remainingCases,
      reviews,
      updatedMissions,
      "delete_case",
      item.job_id || item.case_id,
    );
    setCleanupNotice(item.job_id && sameUploadCases.length > 1
      ? `Case ${item.case_id} was removed from the local registry. Shared upload files remain; delete the upload to remove its video and evidence.`
      : `Case ${item.case_id} and its unprotected local review records were deleted.`);
    return true;
  };

  const deleteUpload = async (group, { allowOrphan = false, onComplete } = {}) => {
    if (!group.job_id && !allowOrphan) {
      requestConfirmation(
        "Upload job unavailable",
        "This legacy upload has no stored job ID, so the backend files cannot be located. Remove its orphaned local cases and unprotected records?",
        "Remove local records",
        () => deleteUpload(group, { allowOrphan: true, onComplete }),
      );
      return false;
    }
    if (group.job_id) {
      try {
        await api.deleteAIJob(group.job_id);
      } catch (deleteFailure) {
        if (deleteFailure.status !== 404 || allowOrphan) throw deleteFailure;
        requestConfirmation(
          "Backend job not found",
          `The backend no longer has job ${group.job_id}. Remove its orphaned local cases and unprotected records anyway?`,
          "Remove local records",
          () => deleteUpload(group, { allowOrphan: true, onComplete }),
        );
        return false;
      }
    }

    const storedCases = readStoredCases(`aapda_uploaded_cases_${region}`);
    const uploadCases = storedCases.filter((item) => (
      group.job_id ? item.job_id === group.job_id : getUploadGroupKey(item) === group.key
    ));
    const storedMissions = readStoredCases(`aapda_missions_${region}`);
    const reviews = normalizeReviewRecords(readStoredObject(`aapda_reviews_${region}`), storedMissions);
    const protectedCases = uploadCases.filter((item) => hasProtectedMission(item, storedMissions));
    const protectedRecordKeys = new Set(protectedCases.map((item) => `${item.job_id || ""}::${item.case_id}`));
    const timestamp = new Date().toISOString();
    const remainingCases = storedCases
      .filter((item) => !uploadCases.includes(item) || protectedRecordKeys.has(`${item.job_id || ""}::${item.case_id}`))
      .map((item) => protectedRecordKeys.has(`${item.job_id || ""}::${item.case_id}`)
        ? {
          ...item,
          status: CASE_STATUSES.ARCHIVED,
          archived_from_status: getReviewStatus(item, reviews, storedMissions),
          archived: true,
          archived_at: item.archived_at || timestamp,
          archived_by: LOCAL_OPERATOR,
          processed_video_url: "",
          evidence_file: "",
        }
        : item);
    const protectedCaseIds = new Set(protectedCases.map((item) => item.case_id));
    const remainingIds = new Set([
      ...remainingCases.map((item) => item.case_id),
      ...(casesByRegion[region] || []).filter(isDemoCase).map((item) => item.case_id),
    ]);
    for (const item of uploadCases) {
      if (!protectedCaseIds.has(item.case_id) && !remainingIds.has(item.case_id)) delete reviews[item.case_id];
    }
    const updatedMissions = storedMissions.filter((mission) => (
      !uploadCases.some((item) => missionMatchesCase(mission, item)) || isMissionProtectedFromDeletion(mission)
    ));

    commitCleanupRecords(
      remainingCases,
      reviews,
      updatedMissions,
      [
        { action: "delete_upload", recordId: group.job_id || group.source_filename },
        ...protectedCases.map((item) => ({ action: "archive_mission_linked_case", recordId: item.case_id })),
      ],
    );
    setCleanupNotice(
      `Upload ${group.source_filename} was deleted. ${protectedCases.length} mission-linked case(s) were archived and their mission history was retained.`,
    );
    if (onComplete) {
      const completionResult = await onComplete();
      if (completionResult === false) return false;
    }
    return true;
  };

  const archiveUpload = (group) => {
    try {
      const archivedAt = new Date().toISOString();
      const missions = readStoredCases(`aapda_missions_${region}`);
      const reviews = normalizeReviewRecords(readStoredObject(`aapda_reviews_${region}`), missions);
      const uploadedCases = readStoredCases(`aapda_uploaded_cases_${region}`).map((item) => {
        const belongsToUpload = group.job_id
          ? item.job_id === group.job_id
          : getUploadGroupKey(item) === group.key;
        return belongsToUpload
          ? {
            ...item,
            status: CASE_STATUSES.ARCHIVED,
            archived_from_status: getReviewStatus(item, reviews, missions),
            archived: true,
            archived_at: item.archived_at || archivedAt,
            archived_by: LOCAL_OPERATOR,
          }
          : item;
      });
      commitCleanupRecords(
        uploadedCases,
        reviews,
        missions,
        "archive_upload",
        group.job_id || group.source_filename,
      );
      setCleanupNotice(`Upload ${group.source_filename} was archived. Its cases and files were retained.`);
    } catch (cleanupFailure) {
      setCleanupError(cleanupFailure.message || "Could not archive this upload.");
    }
  };

  const deleteCaseWithConfirmation = (item) => {
    const protectedMission = hasProtectedMission(item, readStoredCases(`aapda_missions_${region}`));
    const storedCases = readStoredCases(`aapda_uploaded_cases_${region}`);
    const sameUploadCases = storedCases.filter((storedCase) => (
      item.job_id
        ? storedCase.job_id === item.job_id
        : getUploadGroupKey(storedCase) === getUploadGroupKey(item)
    ));
    const message = protectedMission
      ? `Case ${item.case_id} is linked to protected mission history. It will be archived instead of permanently deleted.`
      : item.job_id && sameUploadCases.length > 1
        ? `Delete case ${item.case_id} from the local registry? Other cases share this upload, so its processed video and evidence will remain.`
        : !item.job_id
          ? `No backend job ID is stored for case ${item.case_id}. Remove this orphaned local case and review record? Any unlocated output files cannot be removed.`
        : `Delete case ${item.case_id} and its unprotected review records?`;
    requestConfirmation("Delete Case", message, protectedMission ? "Archive Case" : "Delete Case", () => removeCaseRecord(item));
  };

  const deleteAllDismissedCases = () => {
    const dismissed = cases.filter((item) => (
      item.source_label === "AI Processed Upload"
      && getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.DISMISSED
    ));
    if (dismissed.length === 0) {
      setCleanupNotice("There are no dismissed AI cases to delete.");
      return;
    }

    const storedCases = readStoredCases(`aapda_uploaded_cases_${region}`);
    const storedMissions = readStoredCases(`aapda_missions_${region}`);
    const storedReviews = normalizeReviewRecords(readStoredObject(`aapda_reviews_${region}`), storedMissions);
    const dismissedKeys = new Set(dismissed.map(getCaseKey));
    const fullUploadGroups = [...new Set(dismissed.map((item) => item.job_id).filter(Boolean))]
      .map((jobId) => {
        const jobCases = storedCases.filter((item) => (
          item.job_id === jobId && item.source_label !== "Demo Dataset"
        ));
        return jobCases.length > 0 && jobCases.every((item) => dismissedKeys.has(getCaseKey(item)))
          ? groupCases(jobCases, region, storedReviews, storedMissions)[0]
          : null;
      })
      .filter(Boolean);
    const fullUploadKeys = new Set(
      fullUploadGroups.flatMap((group) => group.cases.map(getCaseKey)),
    );
    const fullProtectedCount = fullUploadGroups
      .flatMap((group) => group.cases)
      .filter((item) => hasProtectedMission(item, storedMissions)).length;
    const partialDismissed = dismissed.filter((item) => !fullUploadKeys.has(getCaseKey(item)));

    const removePartialDismissed = () => {
      if (partialDismissed.length === 0) {
        setCleanupNotice(
          `${dismissed.length - fullProtectedCount} dismissed case(s) and their fully dismissed upload files were deleted; ${fullProtectedCount} mission-linked case(s) were archived.`,
        );
        return true;
      }
      const currentCases = readStoredCases(`aapda_uploaded_cases_${region}`);
      const missions = readStoredCases(`aapda_missions_${region}`);
      const currentReviews = normalizeReviewRecords(readStoredObject(`aapda_reviews_${region}`), missions);
      const partialKeys = new Set(partialDismissed.map(getCaseKey));
      const protectedKeys = new Set(partialDismissed
        .filter((item) => hasProtectedMission(item, missions))
        .map(getCaseKey));
      const timestamp = new Date().toISOString();
      const remainingCases = currentCases
        .filter((item) => !partialKeys.has(getCaseKey(item)) || protectedKeys.has(getCaseKey(item)))
        .map((item) => protectedKeys.has(getCaseKey(item))
          ? {
            ...item,
            status: CASE_STATUSES.ARCHIVED,
            archived_from_status: getReviewStatus(item, currentReviews, missions),
            archived: true,
            archived_at: item.archived_at || timestamp,
            archived_by: LOCAL_OPERATOR,
          }
          : item);
      const remainingIds = new Set([
        ...remainingCases.map((item) => item.case_id),
        ...(casesByRegion[region] || []).filter(isDemoCase).map((item) => item.case_id),
      ]);
      for (const item of partialDismissed) {
        if (!protectedKeys.has(getCaseKey(item)) && !remainingIds.has(item.case_id)) delete currentReviews[item.case_id];
      }
      const updatedMissions = missions.filter((mission) => (
        !partialDismissed.some((item) => missionMatchesCase(mission, item)) || isMissionProtectedFromDeletion(mission)
      ));
      commitCleanupRecords(
        remainingCases,
        currentReviews,
        updatedMissions,
        partialDismissed.map((item) => ({
          action: protectedKeys.has(getCaseKey(item)) ? "archive_mission_linked_dismissed_case" : "delete_dismissed_case",
          recordId: item.case_id,
        })),
      );
      const localOnlyCount = partialDismissed.filter((item) => !item.job_id).length;
      const protectedCount = protectedKeys.size + fullProtectedCount;
      setCleanupNotice(
        `${dismissed.length - protectedCount} dismissed case(s) were deleted; ${protectedCount} mission-linked case(s) were archived.${localOnlyCount ? ` ${localOnlyCount} legacy case(s) had no job ID, so backend files could not be located.` : ""}`,
      );
      return true;
    };

    const deleteFullUploadAt = async (index = 0) => {
      if (index >= fullUploadGroups.length) return removePartialDismissed();
      return deleteUpload(fullUploadGroups[index], {
        onComplete: () => deleteFullUploadAt(index + 1),
      });
    };

    requestConfirmation(
      "Delete All Dismissed Cases",
      `Delete ${dismissed.length} dismissed AI case(s) in this region? Fully dismissed uploads are deleted through the backend; shared uploads keep their video and evidence. Cases linked to protected missions are archived instead.`,
      "Delete Dismissed Cases",
      () => deleteFullUploadAt(),
    );
  };

  const archiveAllVerifiedCases = () => {
    const verified = activeCases.filter((item) => (
      item.source_label === "AI Processed Upload"
      && getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.VERIFIED
    ));
    if (verified.length === 0) {
      setCleanupNotice("There are no verified AI cases to archive.");
      return;
    }
    requestConfirmation(
      "Archive All Verified Cases",
      `Archive all ${verified.length} verified AI case(s) in this region? Their reviews and mission history will be preserved.`,
      "Archive Verified Cases",
      () => {
        const keys = new Set(verified.map(getCaseKey));
        const archivedAt = new Date().toISOString();
        const storedMissions = readStoredCases(`aapda_missions_${region}`);
        const reviews = normalizeReviewRecords(readStoredObject(`aapda_reviews_${region}`), storedMissions);
        const uploadedCases = readStoredCases(`aapda_uploaded_cases_${region}`).map((item) => (
          keys.has(getCaseKey(item))
            ? {
              ...item,
              status: CASE_STATUSES.ARCHIVED,
              archived_from_status: getReviewStatus(item, reviews, storedMissions),
              archived: true,
              archived_at: item.archived_at || archivedAt,
              archived_by: LOCAL_OPERATOR,
            }
            : item
        ));
        commitCleanupRecords(
          uploadedCases,
          reviews,
          storedMissions,
          verified.map((item) => ({ action: "archive_verified_case", recordId: item.case_id })),
        );
        setCleanupNotice(`${verified.length} verified AI case(s) were archived.`);
        return true;
      },
    );
  };

  const clearDemoDataset = () => {
    const demoCases = cases.filter(isDemoCase);
    if (demoCases.length === 0) {
      setCleanupNotice("There are no demo dataset cases to clear.");
      return;
    }
    requestConfirmation(
      "Clear Demo Dataset",
      `Remove ${demoCases.length} explicitly marked demo case(s) from this region? AI Processed Upload cases will not be changed.`,
      "Clear Demo Dataset",
      () => {
        const missions = readStoredCases(`aapda_missions_${region}`);
        const protectedDemoCases = demoCases.filter((item) => hasProtectedMission(item, missions));
        const protectedIds = new Set(protectedDemoCases.map((item) => item.case_id));
        const removedDemoCases = demoCases.filter((item) => !protectedIds.has(item.case_id));
        const clearedIds = new Set([
          ...readStoredIds(`aapda_cleared_demo_case_ids_${region}`),
          ...removedDemoCases.map((item) => item.case_id),
        ]);
        const archivedIds = new Set([
          ...readStoredIds(`aapda_archived_demo_case_ids_${region}`),
          ...protectedIds,
        ]);
        const archivedAt = new Date().toISOString();
        const reviews = normalizeReviewRecords(readStoredObject(`aapda_reviews_${region}`), missions);
        const uploadedCases = readStoredCases(`aapda_uploaded_cases_${region}`)
          .filter((item) => !isDemoCase(item) || protectedIds.has(item.case_id))
          .map((item) => protectedIds.has(item.case_id)
            ? {
              ...item,
              status: CASE_STATUSES.ARCHIVED,
              archived_from_status: getReviewStatus(item, reviews, missions),
              archived: true,
              archived_at: item.archived_at || archivedAt,
              archived_by: LOCAL_OPERATOR,
            }
            : item);
        const uploadedIds = new Set(uploadedCases.map((item) => item.case_id));
        for (const item of removedDemoCases) {
          if (!uploadedIds.has(item.case_id) && !protectedIds.has(item.case_id)) delete reviews[item.case_id];
        }
        localStorage.setItem(`aapda_cleared_demo_case_ids_${region}`, JSON.stringify([...clearedIds]));
        localStorage.setItem(`aapda_archived_demo_case_ids_${region}`, JSON.stringify([...archivedIds]));
        commitCleanupRecords(
          uploadedCases,
          reviews,
          missions,
          [
            ...removedDemoCases.map((item) => ({ action: "clear_demo_case", recordId: item.case_id })),
            ...protectedDemoCases.map((item) => ({ action: "archive_mission_linked_demo_case", recordId: item.case_id })),
          ],
        );
        setCasesByRegion((previous) => ({
          ...previous,
          [region]: (previous[region] || [])
            .filter((item) => !isDemoCase(item) || protectedIds.has(item.case_id))
            .map((item) => protectedIds.has(item.case_id)
              ? {
                ...item,
                status: CASE_STATUSES.ARCHIVED,
                archived_from_status: getReviewStatus(item, reviews, missions),
                archived: true,
                archived_at: item.archived_at || archivedAt,
                archived_by: LOCAL_OPERATOR,
              }
              : item),
        }));
        setCleanupNotice(`${removedDemoCases.length} demo case(s) were cleared; ${protectedDemoCases.length} mission-linked demo case(s) were archived.`);
        return true;
      },
    );
  };

  const persistReviewStatuses = (reviews, missionsOverride) => {
    const regionMissions = missionsOverride || missionsByRegion[region] || readStoredCases(`aapda_missions_${region}`);
    const normalizedReviews = normalizeReviewRecords(reviews, regionMissions);
    const updatedCases = (casesByRegion[region] || []).map((item) => ({
      ...item,
      status: getReviewStatus(item, normalizedReviews, regionMissions),
      review_status: getReviewStatus(item, normalizedReviews, regionMissions),
    }));
    setCasesByRegion((previous) => ({ ...previous, [region]: updatedCases }));
    try {
      const uploadedCases = readStoredCases(`aapda_uploaded_cases_${region}`).map((item) => ({
        ...item,
        status: getReviewStatus(item, normalizedReviews, regionMissions),
        review_status: getReviewStatus(item, normalizedReviews, regionMissions),
      }));
      localStorage.setItem(`aapda_uploaded_cases_${region}`, JSON.stringify(uploadedCases));
      return true;
    } catch {
      setErrorsByRegion((previous) => ({
        ...previous,
        [region]: "Review status changed but could not be synchronized with the local case registry.",
      }));
      return false;
    }
  };

  const saveReview = (caseId, review, event) => {
    if (event) event.stopPropagation();
    const updated = normalizeReviewRecords(
      { ...reviewedCases, [caseId]: review },
      missionsByRegion[region] || readStoredCases(`aapda_missions_${region}`),
    );
    try {
      localStorage.setItem(`aapda_reviews_${region}`, JSON.stringify(updated));
      setReviewedCasesByRegion((previous) => ({ ...previous, [region]: updated }));
      if (persistReviewStatuses(updated)) {
        setErrorsByRegion((previous) => ({ ...previous, [region]: null }));
      }
    } catch {
      setErrorsByRegion((previous) => ({ ...previous, [region]: "Could not save this case review in the browser." }));
    }
  };

  const toggleReview = (caseId, event) => {
    const reviewedAt = new Date().toISOString();
    return saveReview(caseId, {
      status: CASE_STATUSES.VERIFIED,
      reviewed_at: reviewedAt,
      verified_at: reviewedAt,
      verified_by: "Field Officer",
      officer: "Field Officer",
    }, event);
  };

  const markAsResponder = (caseId, event) => saveReview(caseId, {
    status: CASE_STATUSES.RESPONDER,
    reviewed_at: new Date().toISOString(),
    officer: "Field Officer",
  }, event);

  const handleReviewsChanged = (updatedReviews) => {
    const normalized = normalizeReviewRecords(
      updatedReviews,
      missionsByRegion[region] || readStoredCases(`aapda_missions_${region}`),
    );
    setReviewedCasesByRegion((previous) => ({ ...previous, [region]: normalized }));
    persistReviewStatuses(normalized);
  };

  const handleCasesProcessed = (processedCases) => {
    const regionMissions = missionsByRegion[region] || readStoredCases(`aapda_missions_${region}`);
    const reviews = normalizeReviewRecords(readStoredObject(`aapda_reviews_${region}`), regionMissions);
    const existing = readStoredCases(`aapda_uploaded_cases_${region}`);
    const normalized = (Array.isArray(processedCases) ? processedCases : []).map((item) => ({
      ...item,
      source_label: "AI Processed Upload",
      case_type: getCaseType(item),
      status: getReviewStatus(item, reviews, regionMissions),
      review_status: getReviewStatus(item, reviews, regionMissions),
    }));
    const uploadedOnly = deduplicateCases([...existing, ...normalized]);
    setCasesByRegion((previous) => ({
      ...previous,
      [region]: [
        ...(previous[region] || []).filter((item) => item.source_label !== "AI Processed Upload"),
        ...uploadedOnly,
      ],
    }));
    try {
      localStorage.setItem(`aapda_uploaded_cases_${region}`, JSON.stringify(uploadedOnly));
    } catch {
      setErrorsByRegion((previous) => ({
        ...previous,
        [region]: "AI cases were detected but could not be saved to this browser's case registry.",
      }));
    }
  };

  const handleCaseDispatched = (mission) => {
    setMissionsByRegion((previous) => {
      const current = previous[region] || readStoredCases(`aapda_missions_${region}`);
      if (current.some((item) => item.mission_id === mission.mission_id)) return previous;
      return { ...previous, [region]: [mission, ...current] };
    });
  };

  const handleMissionsChanged = (updatedMissions) => {
    setMissionsByRegion((previous) => ({ ...previous, [region]: updatedMissions }));
    const updatedReviews = normalizeReviewRecords(
      readStoredObject(`aapda_reviews_${region}`),
      updatedMissions,
    );
    setReviewedCasesByRegion((previous) => ({ ...previous, [region]: updatedReviews }));
    persistReviewStatuses(updatedReviews, updatedMissions);
  };

  const uploadOptions = uploadGroups.map((group) => [group.key, group.source_filename]);
  const modelOptions = [...new Set(visibleCases.map((item) => item.model_display_name || (item.source_label === "Demo Dataset" ? "Bundled demo dataset" : "Not available")))];
  const caseTypeOptions = [...new Set(visibleCases.map(getCaseType))];
  const priorityOptions = [...new Set(visibleCases.map((item) => item.priority_label || "Not available"))];
  const filteredCases = visibleCases.filter((item) => {
    const group = getUploadGroupKey(item);
    const model = item.model_display_name || (item.source_label === "Demo Dataset" ? "Bundled demo dataset" : "Not available");
    if (uploadFilter !== "ALL" && group !== uploadFilter) return false;
    if (modelFilter !== "ALL" && model !== modelFilter) return false;
    if (caseTypeFilter !== "ALL" && getCaseType(item) !== caseTypeFilter) return false;
    if (!matchesReviewStatusFilter(item, reviewStatusFilter, reviewedCases, missions)) return false;
    if (priorityFilter !== "ALL" && (item.priority_label || "Not available") !== priorityFilter) return false;
    return true;
  });
  const visibleGroups = groupCases(filteredCases, region, reviewedCases, missions);
  const activeUploadedCaseCount = activeCases.filter((item) => item.source_label === "AI Processed Upload").length;
  const archivedCaseCount = cases.filter((item) => (
    getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.ARCHIVED
  )).length;
  const anyUploadedCases = cases.some((item) => item.source_label === "AI Processed Upload");

  return (
    <div style={{ padding: "8px 0", maxWidth: "1440px", margin: "0 auto", color: "var(--text-body)" }}>
      <div className="rescue-subview-nav">
        <button type="button" onClick={() => setSubView("drone")} aria-pressed={subView === "drone"}>
          Recorded Footage Review
        </button>
        <button type="button" onClick={() => setSubView("registry")} aria-pressed={subView === "registry"}>
          Detected Case Registry <span className="registry-nav-badge">{officerQueueCount}</span>
        </button>
      </div>

      {subView === "drone" ? (
        <LiveDroneConsole
          key={region}
          region={region}
          initialMode={initialConsoleMode}
          onCasesProcessed={handleCasesProcessed}
          onReviewsChanged={handleReviewsChanged}
          onCaseDispatched={handleCaseDispatched}
          onMissionsChanged={handleMissionsChanged}
        />
      ) : (
        <div>
          <div className="registry-review-banner">
            <div>
              <div className="eyebrow">Officer review required · Human verification protocol</div>
              <strong>AI detections are estimates — verify a case before dispatch</strong>
              <p>Detection does not confirm a potential survivor. Coordinates and people counts are estimates; the system never deploys personnel autonomously.</p>
            </div>
            <ProvenanceBadge source="Demo Dataset + AI Processed Upload" type="estimated" style={{ fontSize: "0.78rem", padding: "4px 12px" }} />
          </div>

          <div className="registry-metrics">
            <MetricTile label="Uploaded Videos" value={uploadedVideoCount} />
            <MetricTile label="Pending Officer Review" value={pendingCount} />
            <MetricTile label="Second Review" value={secondReviewCount} />
            <MetricTile label="Verified Potential Survivors" value={verifiedSurvivorCount} />
            <MetricTile label="Rescue Personnel" value={responderCount} />
            <MetricTile label="Dismissed" value={dismissedCount} />
            <MetricTile label="Mission Created Cases" value={missionCreatedCaseCount} />
            <MetricTile label="Archived" value={archivedCaseCount} />
            <MetricTile label="Missions Created" value={missions.length} />
          </div>

          <div className="registry-cleanup-toolbar">
            <div className="registry-bulk-actions">
              <button type="button" onClick={clearDemoDataset}>Clear Demo Dataset</button>
              <button type="button" onClick={deleteAllDismissedCases}>Delete All Dismissed Cases</button>
              <button type="button" onClick={archiveAllVerifiedCases}>Archive All Verified Cases</button>
            </div>
            <label className="registry-show-archived">
              <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
              Show archived ({archivedCaseCount})
            </label>
          </div>

          {(cleanupNotice || cleanupError) && (
            <div className={`registry-cleanup-message${cleanupError ? " is-error" : ""}`} role={cleanupError ? "alert" : "status"}>
              {cleanupError || cleanupNotice}
            </div>
          )}

          <div className="registry-filters" aria-label="Case registry filters">
            <label>Upload
              <select value={uploadFilter} onChange={(event) => setUploadFilter(event.target.value)}>
                <option value="ALL">All uploads</option>
                {uploadOptions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label>Model
              <select value={modelFilter} onChange={(event) => setModelFilter(event.target.value)}>
                <option value="ALL">All models</option>
                {modelOptions.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
            <label>Case type
              <select value={caseTypeFilter} onChange={(event) => setCaseTypeFilter(event.target.value)}>
                <option value="ALL">All case types</option>
                {caseTypeOptions.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
            <label>Review status
              <select value={reviewStatusFilter} onChange={(event) => setReviewStatusFilter(event.target.value)}>
                <option value="ALL">All statuses</option>
                {Object.values(CASE_STATUSES).map((status) => <option key={status} value={status}>{REVIEW_LABELS[status]}</option>)}
              </select>
            </label>
            <label>Priority
              <select value={priorityFilter} onChange={(event) => setPriorityFilter(event.target.value)}>
                <option value="ALL">All priorities</option>
                {priorityOptions.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
          </div>

          {loading && <div className="registry-empty">Loading detected cases…</div>}
          {error && <div role="alert" className="registry-error">{error}</div>}
          {!loading && activeUploadedCaseCount === 0 && !showArchivedCases && (
            <div className="registry-empty">
              {anyUploadedCases ? "No active AI cases for this region." : "No stored AI cases for this region."}
            </div>
          )}
          {!loading && visibleGroups.length === 0 && (activeUploadedCaseCount > 0 || showArchivedCases) && (
            <div className="registry-empty">No cases match these filters.</div>
          )}

          <div className="registry-upload-groups">
            {visibleGroups.map((group) => (
              <section className="registry-upload-group" key={group.key}>
                <div className="registry-upload-header">
                  <button
                    type="button"
                    className="registry-group-toggle"
                    aria-expanded={Boolean(expandedUploads[group.key])}
                    onClick={() => setExpandedUploads((previous) => ({ ...previous, [group.key]: !previous[group.key] }))}
                  >
                    <span className="registry-group-heading">
                      <strong>{group.source_filename}</strong>
                      <span>{group.model_display_name} · {group.region} · {formatProcessedAt(group.processed_at)}</span>
                    </span>
                    <span className="registry-group-counts">
                      <span>{group.cases.length} cases</span>
                      <span>{group.pending_count} pending</span>
                      <span>{group.second_review_count} second review</span>
                      <span>{group.verified_count} verified</span>
                      <span>{group.mission_created_count} mission created</span>
                      <span>{group.dismissed_count} dismissed</span>
                      <span>{group.responder_count} rescue personnel</span>
                      <span>{group.archived_count} archived</span>
                    </span>
                  </button>
                  {group.source_label === "AI Processed Upload" && (
                    <div className="registry-upload-actions">
                      <button
                        type="button"
                        onClick={() => archiveUpload(group)}
                        disabled={group.cases.every((item) => getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.ARCHIVED)}
                      >
                        {group.cases.every((item) => getReviewStatus(item, reviewedCases, missions) === CASE_STATUSES.ARCHIVED) ? "Archived" : "Archive Upload"}
                      </button>
                      <button
                        type="button"
                        onClick={() => requestConfirmation(
                          "Delete Upload and Cases",
                          `Delete ${group.source_filename} and its ${cases.filter((item) => group.job_id ? item.job_id === group.job_id : getUploadGroupKey(item) === group.key).length} associated case(s)? The processed video and evidence files will also be removed. Mission-linked cases will be archived and verified mission history retained.`,
                          "Delete Upload and Cases",
                          () => deleteUpload(group),
                        )}
                      >
                        Delete Upload and Cases
                      </button>
                      {group.processed_video_url && (
                        <a href={api.getAIOutputUrl(group.processed_video_url)} target="_blank" rel="noreferrer">View Processed Video</a>
                      )}
                    </div>
                  )}
                </div>
                {expandedUploads[group.key] && <div className="registry-group-cases">
                  {group.cases.map((item) => {
                    const status = getReviewStatus(item, reviewedCases, missions);
                    const statusClass = status.toLowerCase().replace(/[^a-z0-9]+/g, "-");
                    const isResponder = status === CASE_STATUSES.RESPONDER;
                    const isVerified = status === CASE_STATUSES.VERIFIED;
                    const isMissionCreated = status === CASE_STATUSES.MISSION_CREATED;
                    const isSelected = selectedCase && getCaseKey(selectedCase) === getCaseKey(item);
                    const priorityColor = PRIORITY_COLOR[item.priority_label] || "var(--text-muted)";
                    const priorityBg = PRIORITY_BG[item.priority_label] || "var(--bg-secondary)";
                    const sourceVideo = item.source_filename || "Previous Upload";
                    const model = item.model_display_name || (item.source_label === "Demo Dataset" ? "Bundled demo dataset" : "Not available");
                    const timestamp = item.evidence_timestamp || item.timestamp || item.captured_at || item.frame_timestamp || "Not available";
                    const review = reviewedCases[item.case_id] || {};
                    const trackLabel = item.track_ids?.length
                      ? item.track_ids.join(", ")
                      : item.track_id ?? "Not available";
                    const telemetry = item.coordinate_source === "uploaded_drone_telemetry"
                      ? "Available — provided with upload"
                      : item.coordinate_source
                        ? "Unavailable — coordinates are simulated"
                        : "Not reported";

                    return (
                      <article className={`registry-case-card${isSelected ? " is-selected" : ""}${item.archived ? " is-archived" : ""}`} key={getCaseKey(item)}>
                        <button
                          type="button"
                          className="registry-case-select"
                          aria-expanded={Boolean(isSelected)}
                          onClick={() => setSelectedCase(isSelected ? null : item)}
                        >
                          <span className="registry-case-title">
                            <strong>{shortCaseId(item.case_id)}</strong>
                            <span>{item.case_type || getCaseType(item)}</span>
                          </span>
                          <span className="registry-case-meta">
                            <span>{sourceVideo}</span>
                            <span>{model}</span>
                            <span>{isResponder ? "Excluded as responder" : `${item.people_count ?? "—"} people`}</span>
                            <span>{formatConfidence(item.confidence)} confidence</span>
                            <span className="registry-priority" style={{ color: priorityColor, background: priorityBg }}>
                              {item.priority_label || "Priority unavailable"}{item.priority_score != null ? ` · ${item.priority_score}` : ""}
                            </span>
                            <span>{timestamp}</span>
                          </span>
                          <span className={`registry-review-status status-${statusClass}`}>{REVIEW_LABELS[status] || status}</span>
                        </button>
                        {isSelected && (
                          <div className="registry-case-details">
                            <div><strong>Source video:</strong> {sourceVideo}</div>
                            <div><strong>Analysis model:</strong> {model}</div>
                            <div><strong>Track ID(s):</strong> {trackLabel}</div>
                            <div><strong>Observed:</strong> {item.frames_observed != null ? `${item.frames_observed} frames · ${formatConfidence(item.confidence)} confidence` : "Stable tracking details unavailable for this older case."}</div>
                            <div><strong>First seen:</strong> {formatProcessedAt(item.first_seen)}</div>
                            <div><strong>Last seen:</strong> {formatProcessedAt(item.last_seen)}</div>
                            <div><strong>Why promoted:</strong> {item.qualification_summary || "Qualification summary was not recorded for this older case."}</div>
                            <div><strong>People count:</strong> {item.people_count ?? "Not available"}</div>
                            <div><strong>Confidence:</strong> {formatConfidence(item.confidence)}</div>
                            <div><strong>Current status:</strong> {REVIEW_LABELS[status] || status}</div>
                            <div><strong>Action pending:</strong> {status === CASE_STATUSES.VERIFIED
                              ? "Select a rescue unit in Recorded Footage Review to create a mission."
                              : status === CASE_STATUSES.MISSION_CREATED
                                ? "A mission has already been created for this case."
                                : status === CASE_STATUSES.RESPONDER
                                  ? "Dispatch is disabled for Rescue Personnel."
                                  : status === CASE_STATUSES.DISMISSED
                                    ? "This case was dismissed."
                                    : "Officer review is required."}</div>
                            <div><strong>Estimated coordinates:</strong> {formatCoordinates(item.estimated_lat, item.estimated_lon)}</div>
                            <div><strong>Error radius:</strong> {item.error_radius_m != null ? `±${item.error_radius_m} m` : "Not available"}</div>
                            <div><strong>Coordinate source:</strong> {item.coordinate_source || item.location_source || "Not available"}</div>
                            <div><strong>Drone telemetry:</strong> {telemetry}</div>
                            <div><strong>Analysis mode:</strong> {item.analysis_mode || item.disaster_type || "Not available"}</div>
                            <div><strong>Job ID:</strong> {item.job_id || "Not available"}</div>
                            <div><strong>Evidence timestamp:</strong> {timestamp}</div>
                            {(review.officer || review.reviewed_at) && (
                              <div><strong>Reviewed by:</strong> {review.officer || "Not available"} · {formatProcessedAt(review.reviewed_at)}</div>
                            )}
                            {item.archived && <div><strong>Archived:</strong> {formatProcessedAt(item.archived_at)} · {item.archived_by || "Field Officer"}</div>}
                            {status === CASE_STATUSES.ARCHIVED && item.archived_from_status && (
                              <div><strong>Previous status:</strong> {item.archived_from_status}</div>
                            )}
                            {status === CASE_STATUSES.DISMISSED && (review.reason || review.dismissal_reason) && (
                              <div><strong>Dismissal reason:</strong> {review.reason || review.dismissal_reason}</div>
                            )}
                            <div className="registry-case-actions">
                              <button
                                type="button"
                                onClick={(event) => toggleReview(item.case_id, event)}
                                disabled={isVerified || isResponder || isMissionCreated || status === CASE_STATUSES.ARCHIVED}
                              >
                                {isVerified ? "Verified Potential Survivor" : "Verify as Potential Survivor"}
                              </button>
                              <button
                                type="button"
                                onClick={(event) => markAsResponder(item.case_id, event)}
                                disabled={isResponder || isMissionCreated || status === CASE_STATUSES.ARCHIVED}
                              >
                                {isResponder ? "Marked as Rescue Personnel" : "Mark as Rescue Personnel"}
                              </button>
                              {item.source_label === "AI Processed Upload" && (
                                <>
                                  <button type="button" onClick={() => archiveCase(item)} disabled={status === CASE_STATUSES.ARCHIVED}>
                                    {status === CASE_STATUSES.ARCHIVED ? "Archived" : "Archive Case"}
                                  </button>
                                  <button type="button" onClick={() => deleteCaseWithConfirmation(item)}>Delete Case</button>
                                </>
                              )}
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>}
              </section>
            ))}
          </div>
        </div>
      )}
      {confirmDialog && (
        <div className="registry-confirm-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !cleanupBusy) setConfirmDialog(null);
        }}>
          <section className="registry-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="registry-confirm-title">
            <h3 id="registry-confirm-title">{confirmDialog.title}</h3>
            <p>{confirmDialog.message}</p>
            {cleanupError && <div role="alert" className="registry-error">{cleanupError}</div>}
            <div>
              <button type="button" onClick={() => setConfirmDialog(null)} disabled={cleanupBusy}>Cancel</button>
              <button
                type="button"
                className={/delete|remove|clear/i.test(confirmDialog.confirmLabel) ? "is-destructive" : "is-safe"}
                onClick={runConfirmedCleanup}
                disabled={cleanupBusy}
              >
                {cleanupBusy ? "Working…" : confirmDialog.confirmLabel}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
