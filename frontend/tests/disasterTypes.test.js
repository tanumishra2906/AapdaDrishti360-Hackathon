import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  NO_VERIFIED_HAZARD_LAYER_MESSAGE,
  buildIncidentContext,
  deriveDisasterTypes,
  filterHazardsByDisasterType,
  getDefaultDisasterType,
} from "../src/disasterTypes.js";

const mockData = JSON.parse(
  readFileSync(new URL("../src/api/mockData.json", import.meta.url), "utf8"),
);

test("derives only verified Odisha disaster types in dataset order", () => {
  const types = deriveDisasterTypes(mockData.odisha.redZones);

  assert.deepEqual(
    types.map(({ value, label, featureCount }) => ({ value, label, featureCount })),
    [
      { value: "cyclone", label: "Cyclone", featureCount: 1 },
      { value: "storm_surge", label: "Flood / Storm Surge", featureCount: 1 },
      { value: "coastal_erosion", label: "Coastal Erosion", featureCount: 1 },
    ],
  );
});

test("derives only verified Uttarakhand disaster types", () => {
  const types = deriveDisasterTypes(mockData.uttarakhand.redZones);

  assert.deepEqual(
    types.map(({ value, label, featureCount }) => ({ value, label, featureCount })),
    [
      { value: "landslide", label: "Landslide", featureCount: 3 },
      { value: "cloudburst", label: "Cloudburst", featureCount: 2 },
    ],
  );
  assert.equal(types.some(({ value }) => value === "glof"), false);
  assert.equal(types.some(({ value }) => value === "flood"), false);
  assert.equal(types.some(({ value }) => value === "compound_event"), false);
});

test("defaults to the first actual regional hazard layer", () => {
  assert.equal(
    getDefaultDisasterType(deriveDisasterTypes(mockData.odisha.redZones)),
    "cyclone",
  );
  assert.equal(
    getDefaultDisasterType(deriveDisasterTypes(mockData.uttarakhand.redZones)),
    "landslide",
  );
  assert.equal(getDefaultDisasterType([]), null);
});

test("filters GeoJSON without retaining unrelated hazard polygons", () => {
  const filtered = filterHazardsByDisasterType(
    mockData.uttarakhand.redZones,
    "cloudburst",
  );

  assert.equal(filtered.type, "FeatureCollection");
  assert.equal(filtered.features.length, 2);
  assert.deepEqual(
    [...new Set(filtered.features.map((feature) => feature.properties.hazard_type))],
    ["cloudburst"],
  );

  const unavailable = filterHazardsByDisasterType(
    mockData.uttarakhand.redZones,
    "glof",
  );
  assert.deepEqual(unavailable.features, []);
  assert.equal(
    NO_VERIFIED_HAZARD_LAYER_MESSAGE,
    "No verified hazard layer is currently available for this disaster type.",
  );
});

test("builds compact historical incident context without inventing update metadata", () => {
  const context = buildIncidentContext({
    region: "Uttarakhand",
    disasterType: "landslide",
    hazardZones: mockData.uttarakhand.redZones,
  });

  assert.deepEqual(context, {
    region: "Uttarakhand",
    disasterType: "Landslide",
    dataset: "3 incidents · 1998–2022",
    lastUpdated: "Not supplied",
    status: "Historical",
  });
});

test("marks the explicitly ongoing coastal erosion layer as active", () => {
  const context = buildIncidentContext({
    region: "Odisha",
    disasterType: "coastal_erosion",
    hazardZones: mockData.odisha.redZones,
  });

  assert.deepEqual(context, {
    region: "Odisha",
    disasterType: "Coastal Erosion",
    dataset: "Astaranga block ongoing coastal erosion zone · 2026",
    lastUpdated: "Not supplied",
    status: "Active",
  });
});
