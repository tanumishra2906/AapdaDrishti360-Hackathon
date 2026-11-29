// api/client.js
import fallbackData from "./mockData.json";
import {
  buildIncidentContext,
  deriveDisasterTypes,
  filterHazardsByDisasterType,
  getDefaultDisasterType,
} from "../disasterTypes";
const ENV_URL = import.meta.env.VITE_API_URL || "https://aapdadrishti360.onrender.com";

const HOST_CANDIDATES = ENV_URL
  ? [ENV_URL.replace(/\/$/, "")]
  : ["http://127.0.0.1:8000", "http://localhost:8000"];

let workingBase = HOST_CANDIDATES[0];

// Render free tier can take 30-60 s to wake up, so allow longer when using a remote URL
const HEALTH_TIMEOUT_MS = ENV_URL ? 60000 : 1200;

async function fetchWithFallback(urlPath, options = {}) {
  const bases = [workingBase, ...HOST_CANDIDATES.filter((b) => b !== workingBase)];
  for (const base of bases) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
      const res = await fetch(`${base}${urlPath}`, {
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        signal: controller.signal,
        ...options,
      });
      clearTimeout(timeout);
      const ct = res.headers.get("content-type") || "";
      if (res.ok && ct.includes("application/json")) {
        workingBase = base;
        return res;
      }
    } catch {
      // Try the next configured API host.
    }
  }
  throw new Error("Backend connection unreachable.");
}

async function request(region, path, options = {}) {
  const cacheKey = `aapda_${region}_${path}`;
  try {
    const res = await fetchWithFallback(`/${region}${path}`, options);
    const data = await res.json();
    try {
      localStorage.setItem(cacheKey, JSON.stringify(data));
    } catch {
      // Browser storage is optional.
    }
    return data;
  } catch (err) {
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) return JSON.parse(cached);
    } catch {
      // Fall through to the embedded dataset.
    }

    // Fallback to embedded ground-truth dataset. Query parsing keeps the
    // selected-disaster behavior identical online and offline.
    const regData = fallbackData[region] || fallbackData["uttarakhand"] || fallbackData["rudraprayag"];
    const parsedPath = new URL(path, "https://aapdadrishti.local");
    const pathname = parsedPath.pathname;
    const disasterType = parsedPath.searchParams.get("disaster_type");

    if (pathname === "/villages") return regData?.villages || [];
    if (pathname === "/sites") return regData?.sites || [];
    if (pathname === "/disaster-types") {
      const hazardZones = regData?.redZones || { type: "FeatureCollection", features: [] };
      const regionLabel = region === "odisha" || region === "puri" ? "Odisha" : "Uttarakhand";
      const availableDisasterTypes = deriveDisasterTypes(hazardZones).map((item) => {
        const context = buildIncidentContext({
          region: regionLabel,
          disasterType: item.value,
          hazardZones,
        });
        return {
          value: item.value,
          label: item.label,
          color: item.color,
          feature_count: item.featureCount,
          dataset: context.dataset,
          last_updated: context.lastUpdated,
          status: context.status,
        };
      });
      return {
        region,
        default_disaster_type: getDefaultDisasterType(availableDisasterTypes),
        available_disaster_types: availableDisasterTypes,
      };
    }
    if (pathname === "/red-zones") {
      const hazardZones = regData?.redZones || { type: "FeatureCollection", features: [] };
      return disasterType
        ? filterHazardsByDisasterType(hazardZones, disasterType)
        : hazardZones;
    }
    if (pathname === "/villages/boundaries") return regData?.villageBoundaries || null;
    if (pathname === "/sites/boundaries") return regData?.siteBoundaries || null;
    if (pathname === "/rescue-cases") return regData?.rescueCases || [];
    if (pathname === "/road-conditions") return [];

    throw err;
  }
}

function withDisasterType(path, disasterType) {
  if (!disasterType) return path;
  return `${path}?disaster_type=${encodeURIComponent(disasterType)}`;
}

async function aiRequest(path, options = {}) {
  const base = workingBase || HOST_CANDIDATES[0];
  const res = await fetch(`${base}${path}`, {
    headers: { Accept: "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.detail || `AI request failed (${res.status}).`);
    error.status = res.status;
    throw error;
  }
  return data;
}

function aiUploadRequest(formData, onUploadProgress) {
  const base = workingBase || HOST_CANDIDATES[0];
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `${base}/ai/jobs`);
    request.setRequestHeader("Accept", "application/json");
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onUploadProgress?.(Math.round((event.loaded / event.total) * 100));
      }
    });
    request.addEventListener("load", () => {
      let data = {};
      try {
        data = JSON.parse(request.responseText || "{}");
      } catch {
        data = {};
      }
      if (request.status >= 200 && request.status < 300) {
        workingBase = base;
        resolve(data);
        return;
      }
      const error = new Error(data.detail || `AI request failed (${request.status}).`);
      error.status = request.status;
      reject(error);
    });
    request.addEventListener("error", () => reject(new Error("AI upload backend is unreachable.")));
    request.addEventListener("abort", () => reject(new Error("AI upload was cancelled.")));
    request.send(formData);
  });
}

export const api = {
  checkHealth: async () => {
    for (const base of HOST_CANDIDATES) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 1200);
        const res = await fetch(`${base}/`, {
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        clearTimeout(timeout);
        const ct = res.headers.get("content-type") || "";
        if (res.ok && ct.includes("application/json")) {
          const data = await res.json();
          if (data && data.project === "AapdaDrishti 360") {
            workingBase = base;
            return true;
          }
        }
      } catch {
        // Continue probing configured API hosts.
      }
    }
    return false;
  },

  getVillages: (region) => request(region, "/villages"),
  getDisasterTypes: (region) => request(region, "/disaster-types"),
  getRedZones: (region, disasterType) =>
    request(region, withDisasterType("/red-zones", disasterType)),
  getSites: (region) => request(region, "/sites"),
  getSuitability: (region, village) => request(region, `/suitability/${village}`),
  getRoutes: (region, village, disasterType) =>
    request(region, withDisasterType(`/routes/${village}`, disasterType)),
  getRecommendation: (region, village, disasterType) =>
    request(region, withDisasterType(`/recommendation/${village}`, disasterType)),
  getRescueCases: (region) => request(region, "/rescue-cases"),
  getRoadConditions: (region, activeOnly = true) =>
    request(region, `/road-conditions?active_only=${activeOnly ? "true" : "false"}`),
  setRoadConditionLocation: (region, detectionId, lat, lon, selectedBy = "Field Operator") =>
    request(region, `/road-conditions/${encodeURIComponent(detectionId)}/location`, {
      method: "POST",
      body: JSON.stringify({ lat, lon, selected_by: selectedBy }),
    }),
  updateRoadCondition: (
    region,
    detectionId,
    verificationStatus,
    availabilityStatus,
    updatedBy = "Field Operator",
  ) => request(region, `/road-conditions/${encodeURIComponent(detectionId)}`, {
    method: "PATCH",
    body: JSON.stringify({
      verification_status: verificationStatus,
      availability_status: availabilityStatus,
      updated_by: updatedBy,
    }),
  }),
  getRouteGeometry: (region, village) => request(region, `/routes/${village}/geometry`),
  getVillageBoundaries: (region) => request(region, "/villages/boundaries"),
  getSiteBoundaries: (region) => request(region, "/sites/boundaries"),
  createAIJob: (formData) =>
    aiRequest("/ai/jobs", {
      method: "POST",
      body: formData,
    }),
  createRoadObstructionJob: ({
    region,
    village,
    site,
    disasterType,
    mediaFile,
    baseLat,
    baseLon,
    onUploadProgress,
  }) => {
    const formData = new FormData();
    formData.append("video", mediaFile);
    formData.append("disaster_type", "road_obstruction");
    formData.append("region", region);
    formData.append("corridor_village", village);
    formData.append("corridor_site", site);
    formData.append("corridor_id", `${region}:${village}:${site}`);
    if (disasterType) formData.append("route_disaster_type", disasterType);
    if (baseLat !== "" && baseLat != null) formData.append("base_lat", String(baseLat));
    if (baseLon !== "" && baseLon != null) formData.append("base_lon", String(baseLon));
    return aiUploadRequest(formData, onUploadProgress);
  },
  getAIJob: (jobId) => aiRequest(`/ai/jobs/${encodeURIComponent(jobId)}`),
  deleteAIJob: (jobId) => aiRequest(`/ai/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" }),
  getAIOutputUrl: (path) => new URL(path, workingBase || HOST_CANDIDATES[0]).toString(),
  setVerification: (region, village, site, status, note = "") =>
    request(region, "/verification", {
      method: "POST",
      body: JSON.stringify({ village, site, status, note }),
    }),

  runDroneCheck: async (region, village, site, lat, lon, videoFile) => {
    const formData = new FormData();
    formData.append("village", village);
    formData.append("site", site);
    formData.append("lat", lat);
    formData.append("lon", lon);
    formData.append("video", videoFile);

    let lastError = null;
    for (const base of HOST_CANDIDATES) {
      try {
        const res = await fetch(`${base}/${region}/verification/drone-check`, {
          method: "POST",
          body: formData,
        });
        const ct = res.headers.get("content-type") || "";
        if (res.ok && ct.includes("application/json")) {
          workingBase = base;
          return res.json();
        }
        const data = ct.includes("application/json") ? await res.json().catch(() => ({})) : {};
        lastError = new Error(data.detail || `Drone check failed (${res.status}).`);
      } catch (error) {
        lastError = error;
        // Try the next configured API host.
      }
    }
    throw lastError || new Error("Drone check backend unavailable.");
  },
};
