export const NO_VERIFIED_HAZARD_LAYER_MESSAGE =
  "No verified hazard layer is currently available for this disaster type.";

export const DISASTER_TYPE_META = Object.freeze({
  cyclone: Object.freeze({ label: "Cyclone", color: "#7C3AED" }),
  storm_surge: Object.freeze({ label: "Flood / Storm Surge", color: "#0284C7" }),
  coastal_erosion: Object.freeze({ label: "Coastal Erosion", color: "#0D9488" }),
  landslide: Object.freeze({ label: "Landslide", color: "#DC2626" }),
  cloudburst: Object.freeze({ label: "Cloudburst", color: "#EA580C" }),
});

export function getDisasterTypeMeta(disasterType) {
  return DISASTER_TYPE_META[disasterType] || {
    label: String(disasterType || "Unknown")
      .split("_")
      .filter(Boolean)
      .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
      .join(" "),
    color: "#64748B",
  };
}

function featureProperties(hazardZones) {
  return (hazardZones?.features || [])
    .map((feature) => feature?.properties || {})
    .filter((properties) => properties.hazard_type);
}

export function deriveDisasterTypes(hazardZones) {
  const counts = new Map();

  featureProperties(hazardZones).forEach((properties) => {
    const value = properties.hazard_type;
    if (!DISASTER_TYPE_META[value]) return;
    counts.set(value, (counts.get(value) || 0) + 1);
  });

  return [...counts.entries()].map(([value, featureCount]) => ({
    value,
    label: DISASTER_TYPE_META[value].label,
    color: DISASTER_TYPE_META[value].color,
    featureCount,
  }));
}

export function getDefaultDisasterType(disasterTypes) {
  return disasterTypes?.[0]?.value || null;
}

export function filterHazardsByDisasterType(hazardZones, disasterType) {
  const collection = hazardZones?.type === "FeatureCollection"
    ? hazardZones
    : { type: "FeatureCollection", features: [] };

  if (!disasterType) return collection;

  return {
    ...collection,
    features: (collection.features || []).filter(
      (feature) => feature?.properties?.hazard_type === disasterType,
    ),
  };
}

function isActiveFeature(feature) {
  const properties = feature?.properties || {};
  const searchableText = `${properties.name || ""} ${properties.source || ""}`.toLowerCase();
  return searchableText.includes("ongoing") || searchableText.includes("active");
}

export function buildIncidentContext({ region, disasterType, hazardZones }) {
  const filtered = filterHazardsByDisasterType(hazardZones, disasterType);
  const features = filtered.features || [];
  const years = features
    .map((feature) => Number(feature?.properties?.year))
    .filter(Number.isFinite)
    .sort((left, right) => left - right);

  let dataset = "No mapped incidents";
  if (features.length === 1) {
    const properties = features[0]?.properties || {};
    dataset = [properties.name, properties.year].filter(Boolean).join(" · ");
  } else if (features.length > 1) {
    const yearLabel = years.length > 0
      ? years[0] === years[years.length - 1]
        ? String(years[0])
        : `${years[0]}–${years[years.length - 1]}`
      : "Year not supplied";
    dataset = `${features.length} incidents · ${yearLabel}`;
  }

  return {
    region,
    disasterType: getDisasterTypeMeta(disasterType).label,
    dataset,
    lastUpdated: "Not supplied",
    status: features.some(isActiveFeature) ? "Active" : "Historical",
  };
}
