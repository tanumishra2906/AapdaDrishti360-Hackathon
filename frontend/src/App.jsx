// src/App.jsx
import { useState, useEffect, useCallback, useRef } from "react";
import { api } from "./api/client";
import { NO_VERIFIED_HAZARD_LAYER_MESSAGE } from "./disasterTypes";
import MapView from "./components/MapView";
import RouteDrawer from "./components/RouteDrawer";
import RescuePanel from "./components/RescuePanel";
import DisasterPredictor from "./components/DisasterPredictor";
import DisasterTypeSelector from "./components/DisasterTypeSelector";
import ErrorBoundary from "./components/ErrorBoundary";
import AppShell from "./components/AppShell";
import OverviewPage from "./components/OverviewPage";
import "./theme.css";


const REGIONS = [
  {
    value: "uttarakhand",
    label: "Uttarakhand",
    district: "Himalayan Landslide & Cloudburst Corridor (Rudraprayag)",
    icon: "⛰️",
  },
  {
    value: "odisha",
    label: "Odisha",
    district: "Coastal Cyclone & Inundation Belt (Puri)",
    icon: "🌊",
  },
];

export default function App() {
  const [region, setRegion] = useState("uttarakhand");
  const [activeTab, setActiveTab] = useState("overview");
  const [startDemoOnRescue, setStartDemoOnRescue] = useState(false);
  const [villages, setVillages] = useState([]);
  const [sites, setSites] = useState([]);
  const [hazardZones, setHazardZones] = useState(null);
  const [disasterTypes, setDisasterTypes] = useState([]);
  const [disasterType, setDisasterType] = useState(null);
  const [hazardLoading, setHazardLoading] = useState(false);
  const [hazardError, setHazardError] = useState(null);
  const [villageBoundaries, setVillageBoundaries] = useState(null);
  const [siteBoundaries, setSiteBoundaries] = useState(null);
  const [selectedVillage, setSelectedVillage] = useState(null);
  const [routeGeometry, setRouteGeometry] = useState(null);
  const [routeScores, setRouteScores] = useState(null);
  const [routeError, setRouteError] = useState(null);
  const [recommendation, setRecommendation] = useState(null);
  const [suitability, setSuitability] = useState(null);
  const [suitabilityError, setSuitabilityError] = useState(null);
  const [roadConditions, setRoadConditions] = useState([]);
  const [selectedRoadConditionId, setSelectedRoadConditionId] = useState(null);

  useEffect(() => {
    if (activeTab === "rescue" && startDemoOnRescue) {
      setStartDemoOnRescue(false);
    }
  }, [activeTab, startDemoOnRescue]);

  // Live status & ops telemetry
  const [isConnected, setIsConnected] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState(new Date().toLocaleTimeString());
  const [rescueCount, setRescueCount] = useState(0);
  const [replanEvent, setReplanEvent] = useState(null);
  const regionLoadSequence = useRef(0);
  const routeLoadSequence = useRef(0);

  // Live health ping to FastAPI
  useEffect(() => {
    let isMounted = true;
    const verifyBackend = async () => {
      const isLive = await api.checkHealth();
      if (isMounted) {
        setIsConnected(isLive);
        if (isLive) {
          setLastSyncTime(new Date().toLocaleTimeString());
        }
      }
    };
    verifyBackend();
    const interval = setInterval(verifyBackend, 3000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, []);

  // Load all region base data. State is updated only after the requests settle.
  useEffect(() => {
    const loadSequence = ++regionLoadSequence.current;
    Promise.all([
      api.getDisasterTypes(region),
      api.getVillages(region).catch(() => []),
      api.getSites(region).catch(() => []),
      api.getVillageBoundaries(region).catch(() => null),
      api.getSiteBoundaries(region).catch(() => null),
      api.getRescueCases(region).catch(() => []),
      api.getRoadConditions(region).catch(() => []),
    ])
      .then(([catalog, vData, sData, vbData, sbData, rCases, conditions]) => {
        if (loadSequence !== regionLoadSequence.current) return;

        const availableTypes = catalog?.available_disaster_types || [];
        const defaultType = catalog?.default_disaster_type || availableTypes[0]?.value || null;
        setVillages(vData || []);
        setSites(sData || []);
        setDisasterTypes(availableTypes);
        setDisasterType(defaultType);
        setHazardLoading(Boolean(defaultType));
        setVillageBoundaries(vbData);
        setSiteBoundaries(sbData);
        setRescueCount(rCases?.length || 0);
        setRoadConditions(conditions || []);
        setSelectedRoadConditionId(conditions?.[0]?.detection_id || null);
        setLastSyncTime(new Date().toLocaleTimeString());
      })
      .catch((error) => {
        if (loadSequence !== regionLoadSequence.current) return;
        console.error("Failed to load region data:", error);
        setDisasterTypes([]);
        setDisasterType(null);
        setHazardError(NO_VERIFIED_HAZARD_LAYER_MESSAGE);
      });
  }, [region]);

  // Load only the selected verified hazard layer. Stale responses are ignored.
  useEffect(() => {
    let cancelled = false;

    if (!disasterType) {
      return () => {
        cancelled = true;
      };
    }

    api.getRedZones(region, disasterType)
      .then((data) => {
        if (cancelled) return;
        setHazardZones(data);
        setHazardError(
          data?.features?.length ? null : NO_VERIFIED_HAZARD_LAYER_MESSAGE,
        );
      })
      .catch((error) => {
        if (cancelled) return;
        console.error("Failed to load selected hazard layer:", error);
        setHazardZones(null);
        setHazardError(NO_VERIFIED_HAZARD_LAYER_MESSAGE);
      })
      .finally(() => {
        if (!cancelled) setHazardLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [region, disasterType]);

  // Refresh routes, geometry, and recommendation
  const refreshRoutesAndRecommendation = useCallback(async (currentVillage) => {
    const loadSequence = ++routeLoadSequence.current;
    if (!currentVillage) return;
    try {
      const [geom, scores, rec] = await Promise.all([
        api.getRouteGeometry(region, currentVillage).catch(() => null),
        api.getRoutes(region, currentVillage, disasterType),
        api.getRecommendation(region, currentVillage, disasterType).catch(() => null),
      ]);
      if (loadSequence !== routeLoadSequence.current) return;
      setRouteGeometry(geom);
      setRouteScores(scores);
      setRecommendation(rec);
    } catch (e) {
      if (loadSequence !== routeLoadSequence.current) return;
      setRouteError(e.message);
      setRouteGeometry(null);
      setRouteScores(null);
      setRecommendation(null);
    }
  }, [region, disasterType]);

  useEffect(() => {
    if (!selectedVillage) return undefined;
    const loadSequence = ++routeLoadSequence.current;
    let cancelled = false;

    Promise.all([
      api.getRouteGeometry(region, selectedVillage).catch(() => null),
      api.getRoutes(region, selectedVillage, disasterType),
      api.getRecommendation(region, selectedVillage, disasterType).catch(() => null),
    ])
      .then(([geom, scores, rec]) => {
        if (cancelled || loadSequence !== routeLoadSequence.current) return;
        setRouteGeometry(geom);
        setRouteScores(scores);
        setRecommendation(rec);
      })
      .catch((error) => {
        if (cancelled || loadSequence !== routeLoadSequence.current) return;
        setRouteError(error.message);
        setRouteGeometry(null);
        setRouteScores(null);
        setRecommendation(null);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedVillage, region, disasterType]);

  // Load suitability
  useEffect(() => {
    if (!selectedVillage) return;
    api.getSuitability(region, selectedVillage)
      .then(setSuitability)
      .catch((e) => {
        setSuitabilityError(e.message);
        setSuitability(null);
      });
  }, [selectedVillage, region]);

  // Manual verification handler
  const handleVerify = async (site, status) => {
    try {
      const previousTopSite = recommendation?.recommended_site;
      await api.setVerification(region, selectedVillage, site, status, "Verified via AapdaDrishti Console");
      
      const [newScores, newRec] = await Promise.all([
        api.getRoutes(region, selectedVillage, disasterType),
        api.getRecommendation(region, selectedVillage, disasterType).catch(() => null),
      ]);
      setRouteScores(newScores);
      setRecommendation(newRec);

      if (status === "verified_blocked" && site === previousTopSite && newRec && newRec.recommended_site !== previousTopSite) {
        setReplanEvent({
          blockedSite: site,
          newTarget: newRec.recommended_site,
          newScore: newRec.route_feasibility_score,
          timestamp: new Date().toLocaleTimeString(),
        });
      }
    } catch (e) {
      console.error("Verification failed:", e);
    }
  };

  const refreshRoadConditions = useCallback(async (preferredConditionId = null) => {
    const conditions = await api.getRoadConditions(region).catch(() => []);
    setRoadConditions(conditions || []);
    setSelectedRoadConditionId((current) => {
      const preferred = preferredConditionId || current;
      return conditions.some((item) => item.detection_id === preferred)
        ? preferred
        : conditions[0]?.detection_id || null;
    });
    return conditions;
  }, [region]);

  const handleRoadConditionsChanged = useCallback(async (condition) => {
    await refreshRoadConditions(condition?.detection_id || null);
    await refreshRoutesAndRecommendation(selectedVillage);
  }, [refreshRoadConditions, refreshRoutesAndRecommendation, selectedVillage]);

  const handleRoadConditionLocation = useCallback(async (detectionId, lat, lon) => {
    const updated = await api.setRoadConditionLocation(region, detectionId, lat, lon);
    await refreshRoadConditions(updated?.detection_id || detectionId);
    return updated;
  }, [region, refreshRoadConditions]);

  const handleRoadConditionStatus = useCallback(async (
    detectionId,
    verificationStatus,
    availabilityStatus,
  ) => {
    const updated = await api.updateRoadCondition(
      region,
      detectionId,
      verificationStatus,
      availabilityStatus,
    );
    await refreshRoadConditions(updated?.detection_id || detectionId);
    return updated;
  }, [region, refreshRoadConditions]);

  const handleSelectVillage = (village) => {
    routeLoadSequence.current += 1;
    setSelectedVillage(village);
    setRouteGeometry(null);
    setRouteScores(null);
    setRecommendation(null);
    setRouteError(null);
    setSuitability(null);
    setSuitabilityError(null);
  };

  const handleDisasterTypeChange = (nextDisasterType) => {
    routeLoadSequence.current += 1;
    setDisasterType(nextDisasterType);
    setHazardZones(null);
    setHazardError(null);
    setHazardLoading(true);
    setRouteScores(null);
    setRecommendation(null);
    setRouteError(null);
    setReplanEvent(null);
  };

  const handleRegionChange = (nextRegion) => {
    if (nextRegion === region) return;
    regionLoadSequence.current += 1;
    routeLoadSequence.current += 1;
    setSelectedVillage(null);
    setVillages([]);
    setSites([]);
    setVillageBoundaries(null);
    setSiteBoundaries(null);
    setRouteGeometry(null);
    setRouteScores(null);
    setRecommendation(null);
    setRouteError(null);
    setSuitability(null);
    setSuitabilityError(null);
    setReplanEvent(null);
    setDisasterTypes([]);
    setDisasterType(null);
    setHazardZones(null);
    setHazardError(null);
    setHazardLoading(false);
    setRescueCount(0);
    setRoadConditions([]);
    setSelectedRoadConditionId(null);
    setRegion(nextRegion);
  };

  const currentRegionMeta = REGIONS.find((r) => r.value === region) || REGIONS[0];
  const selectedDisasterMeta = disasterTypes.find((item) => item.value === disasterType) || null;
  const incidentContext = selectedDisasterMeta
    ? {
        region: currentRegionMeta.label,
        disasterType: selectedDisasterMeta.label,
        dataset: selectedDisasterMeta.dataset,
        lastUpdated: selectedDisasterMeta.last_updated,
        status: selectedDisasterMeta.status,
      }
    : null;
  const totalPopAtRisk = villages.reduce((acc, v) => acc + (v.population || 0), 0);
  const handleOpenDemo = () => {
    setStartDemoOnRescue(true);
    setActiveTab("rescue");
  };

  return (
    <AppShell
      activeTab={activeTab}
      onNavigate={setActiveTab}
      regions={REGIONS}
      region={region}
      onRegionChange={handleRegionChange}
      isConnected={isConnected}
      lastSyncTime={lastSyncTime}
    >
      <main
        className={`app-main${activeTab === "map" ? " app-main--map" : ""}`}
        style={{
          display: "flex",
          flexDirection: "column",
          overflow: activeTab === "map" ? "hidden" : "auto",
          padding: activeTab === "overview" ? 0 : activeTab === "map" ? "10px 18px" : "18px 24px",
        }}
      >
        {activeTab === "overview" && (
          <OverviewPage
            isConnected={isConnected}
            onOpenMap={() => setActiveTab("map")}
            onOpenFootage={() => setActiveTab("rescue")}
            onOpenPredictor={() => setActiveTab("predictor")}
            onOpenAnalytics={() => setActiveTab("matrix")}
            onOpenDemo={handleOpenDemo}
          />
        )}
        {/* VIEW 01: TACTICAL RELOCATION MAP */}
        {activeTab === "map" && (
          <div style={{ height: "100%", display: "flex", flexDirection: "column", gap: "10px", minHeight: 0 }}>
            {/* Top Compact KPI Ribbon */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px", flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "14px", flexWrap: "wrap", minWidth: 0 }}>
                <div style={{ minWidth: "220px" }}>
                  <h2 style={{ fontFamily: "var(--font-display)", fontSize: "1.25rem", fontWeight: 700, margin: 0, color: "var(--text-headline)" }}>
                    {currentRegionMeta.label} Evacuation Corridors
                  </h2>
                  <span style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>
                    {currentRegionMeta.district}
                  </span>
                </div>
                <DisasterTypeSelector
                  options={disasterTypes}
                  value={disasterType || ""}
                  onChange={handleDisasterTypeChange}
                  context={incidentContext}
                  disabled={disasterTypes.length === 0}
                />
              </div>

              {/* 4 Mini KPI Readouts */}
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <MiniKpi label="Monitored" value={villages.length} color="var(--accent-blue)" />
                <MiniKpi label="Pop at Risk" value={totalPopAtRisk.toLocaleString()} color="var(--red-zone)" />
                <MiniKpi label="Safe Sites" value={sites.length} color="var(--safe)" />
                <MiniKpi label="Detected Cases" value={rescueCount} color="var(--warning)" />
              </div>
            </div>

            {/* Map + RouteDrawer Grid (Fits 100% remaining height) */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 410px",
                gap: "14px",
                flex: 1,
                minHeight: 0,
                height: "100%",
              }}
              className="map-workspace-grid"
            >
              {/* Left: Full-Height Map */}
              <div style={{ height: "100%", minHeight: 0, position: "relative" }}>
                <ErrorBoundary>
                  <MapView
                    region={region}
                    villages={villages}
                    sites={sites}
                    hazardZones={hazardZones}
                    disasterType={disasterType}
                    disasterLabel={selectedDisasterMeta?.label}
                    hazardLoading={hazardLoading}
                    hazardUnavailableMessage={hazardError}
                    villageBoundaries={villageBoundaries}
                    siteBoundaries={siteBoundaries}
                    routeGeometry={routeGeometry}
                    routeScores={routeScores}
                    recommendation={recommendation}
                    selectedVillage={selectedVillage}
                    onSelectVillage={handleSelectVillage}
                    roadConditions={roadConditions}
                    selectedRoadConditionId={selectedRoadConditionId}
                    onSelectRoadCondition={setSelectedRoadConditionId}
                    onSetRoadConditionLocation={handleRoadConditionLocation}
                    onUpdateRoadCondition={handleRoadConditionStatus}
                  />
                </ErrorBoundary>
              </div>

              {/* Right: Full-Height Internal-Scrolling RouteDrawer */}
              <div style={{ height: "100%", minHeight: 0, overflow: "hidden" }}>
                <ErrorBoundary>
                  <RouteDrawer
                    region={region}
                    village={selectedVillage}
                    disasterType={disasterType}
                    villages={villages}
                    onSelectVillage={handleSelectVillage}
                    routeScores={routeScores}
                    recommendation={recommendation}
                    suitability={suitability}
                    suitabilityError={suitabilityError}
                    error={routeError}
                    replanEvent={replanEvent}
                    onDismissReplan={() => setReplanEvent(null)}
                    onVerify={handleVerify}
                    onRoadConditionAnalyzed={handleRoadConditionsChanged}
                  />
                </ErrorBoundary>
              </div>
            </div>
          </div>
        )}

        {/* VIEW 02: DETECTED CASE REVIEW & RESCUE COORDINATION */}
        {activeTab === "rescue" && (
          <div style={{ maxWidth: "1440px", margin: "0 auto", width: "100%" }}>
            <div style={{ marginBottom: "16px" }}>
              <div className="eyebrow" style={{ color: "var(--red-zone)", marginBottom: "2px" }}>
                Post-Disaster AI Search & Rescue
              </div>
              <h2 style={{ fontFamily: "var(--font-display)", fontSize: "1.6rem", fontWeight: 700, margin: 0, color: "var(--text-headline)" }}>
                Drone Footage AI Review &amp; Rescue Coordination
              </h2>
              <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)", margin: "4px 0 0" }}>
                Upload recorded drone footage, review AI detections and create a rescue mission after human verification.
              </p>
            </div>
            <ErrorBoundary>
              <RescuePanel
                key={region}
                region={region}
                initialConsoleMode={startDemoOnRescue ? "demo" : "upload"}
              />
            </ErrorBoundary>
          </div>
        )}

        {/* VIEW 03: DISASTER PREDICTOR & SPHERE INVENTORY LOGISTICS */}
        {activeTab === "predictor" && (
          <div style={{ maxWidth: "1680px", margin: "0 auto", width: "100%" }}>
            <ErrorBoundary>
              <DisasterPredictor
                region={region}
                villages={villages}
                sites={sites}
                hazardZones={hazardZones}
                disasterType={disasterType}
                disasterLabel={selectedDisasterMeta?.label}
                hazardLoading={hazardLoading}
                hazardUnavailableMessage={hazardError}
                villageBoundaries={villageBoundaries}
                siteBoundaries={siteBoundaries}
                routeGeometry={routeGeometry}
                routeScores={routeScores}
                recommendation={recommendation}
                selectedVillage={selectedVillage}
                onSelectVillage={handleSelectVillage}
              />
            </ErrorBoundary>
          </div>
        )}

        {/* VIEW 04: LOGIC & PROVENANCE MATRIX */}
        {activeTab === "matrix" && (
          <div style={{ maxWidth: "1440px", margin: "0 auto", width: "100%" }}>
            <div style={{ marginBottom: "16px" }}>
              <div className="eyebrow" style={{ color: "var(--accent-blue)", marginBottom: "2px" }}>
                Transparency & Decision Audit
              </div>
              <h2 style={{ fontFamily: "var(--font-display)", fontSize: "1.6rem", fontWeight: 700, margin: 0, color: "var(--text-headline)" }}>
                Methodology, Formulas & Data Provenance Lineage
              </h2>
              <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)", margin: "4px 0 0" }}>
                All algorithmic decisions adhere to explainable multi-criteria weighting. Real-time re-routing failovers are triggered when critical corridor segments are compromised.
              </p>
            </div>

            {/* Provenance Table */}
            <div style={{ background: "#FFFFFF", border: "1px solid var(--border)", borderRadius: "var(--radius-lg)", padding: "20px", boxShadow: "var(--shadow-sm)" }}>
              <h3 style={{ fontFamily: "var(--font-display)", fontSize: "1.1rem", margin: "0 0 12px" }}>
                Data Source Lineage & Estimation Disclosure
              </h3>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.8rem", textAlign: "left" }}>
                  <thead>
                    <tr style={{ background: "var(--bg-secondary)", borderBottom: "1px solid var(--border)" }}>
                      <th style={{ padding: "10px 12px" }}>Dataset Layer</th>
                      <th style={{ padding: "10px 12px" }}>Source Authority</th>
                      <th style={{ padding: "10px 12px" }}>Lineage Type</th>
                      <th style={{ padding: "10px 12px" }}>Visual Representation</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px 12px" }}><strong>Village Population</strong></td>
                      <td style={{ padding: "10px 12px" }}>Census of India 2011 Handbooks</td>
                      <td style={{ padding: "10px 12px" }}><span style={{ color: "var(--safe)", fontWeight: 700 }}>Ground Truth</span></td>
                      <td style={{ padding: "10px 12px" }}>Solid Circle Markers</td>
                    </tr>
                    <tr style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px 12px" }}><strong>Hazard Corridors</strong></td>
                      <td style={{ padding: "10px 12px" }}>Geological Survey of India (GSI)</td>
                      <td style={{ padding: "10px 12px" }}><span style={{ color: "var(--safe)", fontWeight: 700 }}>Government Historical Data</span></td>
                      <td style={{ padding: "10px 12px" }}>Shaded Red/Orange Corridors</td>
                    </tr>
                    <tr style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px 12px" }}><strong>Surveyed Boundaries</strong></td>
                      <td style={{ padding: "10px 12px" }}>OpenStreetMap (OSM) Surveyed Footprints</td>
                      <td style={{ padding: "10px 12px" }}><span style={{ color: "var(--safe)", fontWeight: 700 }}>Measured Geospatial Polygon</span></td>
                      <td style={{ padding: "10px 12px" }}>Solid Polygon Boundary</td>
                    </tr>
                    <tr style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px 12px" }}><strong>Estimated Buffers</strong></td>
                      <td style={{ padding: "10px 12px" }}>AapdaDrishti 1.0 km Buffer Extrapolation</td>
                      <td style={{ padding: "10px 12px" }}><span style={{ color: "var(--warning)", fontWeight: 700 }}>Algorithmically Estimated</span></td>
                      <td style={{ padding: "10px 12px" }}><strong>Dashed Border Line</strong></td>
                    </tr>
                    <tr>
                      <td style={{ padding: "10px 12px" }}><strong>AI-Detected Cases</strong></td>
                      <td style={{ padding: "10px 12px" }}>Recorded footage model inference</td>
                      <td style={{ padding: "10px 12px" }}><span style={{ color: "var(--warning)", fontWeight: 700 }}>Inferred Telemetry</span></td>
                      <td style={{ padding: "10px 12px" }}>Target Reticle + Error Radius (±m)</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </main>

    </AppShell>
  );
}

function MiniKpi({ label, value, color }) {
  return (
    <div
      style={{
        background: "#FFFFFF",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        padding: "3px 10px",
        display: "flex",
        alignItems: "center",
        gap: "6px",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      <span style={{ fontSize: "0.68rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>{label}:</span>
      <strong style={{ fontSize: "0.82rem", color: color || "var(--text-headline)", fontFamily: "var(--font-display)" }}>{value}</strong>
    </div>
  );
}
