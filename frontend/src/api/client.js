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
  getRouteGeometry: (region, village) => request(region, `/routes/${village}/geometry`),
  getVillageBoundaries: (region) => request(region, "/villages/boundaries"),
  getSiteBoundaries: (region) => request(region, "/sites/boundaries"),
  createAIJob: (formData) =>
    aiRequest("/ai/jobs", {
      method: "POST",
      body: formData,
    }),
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
      } catch {
        // Try the next configured API host.
      }
    }
    throw new Error("Drone check backend unavailable.");
  },
};
