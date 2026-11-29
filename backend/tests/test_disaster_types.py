import unittest
from unittest.mock import patch

import pandas as pd
from fastapi import HTTPException

import main as backend_main
from regions.odisha import score_route_feasibility as odisha_scoring
from regions.uttarakhand import score_route_feasibility as uttarakhand_scoring


NO_LAYER_MESSAGE = "No verified hazard layer is currently available for this disaster type."


def disaster_values(payload):
    return [item["value"] for item in payload["available_disaster_types"]]


def route_frame(disaster_type):
    return pd.DataFrame(
        [
            {
                "village": "Village",
                "site": "Shelter",
                "distance_km": 10.0,
                "travel_time_min": 24.0,
                "hazard_score": 80.0,
                "bridge_score": 100.0,
                "distance_score": 50.0,
                "base_feasibility": 75.0,
                "verification_status": "UNVERIFIED - provisional",
                "verification_note": "No recent field/drone observation",
                "route_feasibility_score": 63.8,
                "disaster_type": disaster_type,
            }
        ]
    )


class DisasterCatalogTests(unittest.TestCase):
    def test_catalog_is_derived_from_verified_odisha_layers(self):
        payload = backend_main.get_disaster_types("odisha")

        self.assertEqual(
            disaster_values(payload),
            ["cyclone", "storm_surge", "coastal_erosion"],
        )
        self.assertEqual(payload["default_disaster_type"], "cyclone")
        self.assertEqual(
            payload["available_disaster_types"][1]["label"],
            "Flood / Storm Surge",
        )

    def test_catalog_is_derived_from_verified_uttarakhand_layers(self):
        payload = backend_main.get_disaster_types("uttarakhand")

        self.assertEqual(disaster_values(payload), ["landslide", "cloudburst"])
        self.assertEqual(payload["default_disaster_type"], "landslide")

    def test_catalog_does_not_invent_unsupported_layers(self):
        all_values = {
            *disaster_values(backend_main.get_disaster_types("odisha")),
            *disaster_values(backend_main.get_disaster_types("uttarakhand")),
        }

        self.assertNotIn("glof", all_values)
        self.assertNotIn("flood", all_values)
        self.assertNotIn("compound_event", all_values)


class HazardGeoJsonFilteringTests(unittest.TestCase):
    def test_each_supported_disaster_returns_only_its_features(self):
        expected = {
            "odisha": ["cyclone", "storm_surge", "coastal_erosion"],
            "uttarakhand": ["landslide", "cloudburst"],
        }

        for region, disaster_types in expected.items():
            for disaster_type in disaster_types:
                with self.subTest(region=region, disaster_type=disaster_type):
                    collection = backend_main.get_red_zones(region, disaster_type)
                    feature_types = {
                        feature["properties"]["hazard_type"]
                        for feature in collection["features"]
                    }
                    self.assertEqual(feature_types, {disaster_type})

    def test_omitted_disaster_type_preserves_all_hazard_response(self):
        odisha = backend_main.get_red_zones("odisha")
        uttarakhand = backend_main.get_red_zones("uttarakhand")

        self.assertEqual(
            {feature["properties"]["hazard_type"] for feature in odisha["features"]},
            {"cyclone", "storm_surge", "coastal_erosion"},
        )
        self.assertEqual(
            {feature["properties"]["hazard_type"] for feature in uttarakhand["features"]},
            {"landslide", "cloudburst"},
        )

    def test_unavailable_layer_uses_exact_message(self):
        with self.assertRaises(HTTPException) as raised:
            backend_main.get_red_zones("uttarakhand", "glof")

        self.assertEqual(raised.exception.status_code, 404)
        self.assertEqual(raised.exception.detail, NO_LAYER_MESSAGE)


class RouteEndpointForwardingTests(unittest.TestCase):
    def test_routes_forwards_selected_disaster_to_scorer(self):
        class Scorer:
            score_routes = unittest.mock.Mock(return_value=route_frame("cyclone"))

        scorer = Scorer()
        with patch.object(backend_main, "_route_module", return_value=scorer):
            records = backend_main.get_routes("odisha", "Village", "cyclone")

        scorer.score_routes.assert_called_once_with("Village", disaster_type="cyclone")
        self.assertEqual(records[0]["disaster_type"], "cyclone")

    def test_recommendation_forwards_and_returns_selected_disaster(self):
        class Scorer:
            score_routes = unittest.mock.Mock(return_value=route_frame("cloudburst"))

        scorer = Scorer()
        with patch.object(backend_main, "_route_module", return_value=scorer):
            recommendation = backend_main.get_recommendation(
                "uttarakhand", "Village", "cloudburst"
            )

        scorer.score_routes.assert_called_once_with(
            "Village", disaster_type="cloudburst"
        )
        self.assertEqual(recommendation["disaster_type"], "cloudburst")


class SelectedDisasterRouteScoringTests(unittest.TestCase):
    def test_odisha_supported_types_drive_selected_hazard_scoring(self):
        signatures = []
        for disaster_type in ("cyclone", "storm_surge", "coastal_erosion"):
            scored = odisha_scoring.score_routes(
                "Astaranga", disaster_type=disaster_type
            )
            self.assertFalse(scored.empty)
            self.assertEqual(set(scored["disaster_type"]), {disaster_type})
            signatures.append(tuple(scored["hazard_score"]))

        self.assertGreater(len(set(signatures)), 1)

    def test_uttarakhand_supported_types_drive_selected_hazard_scoring(self):
        signatures = []
        for disaster_type in ("landslide", "cloudburst"):
            scored = uttarakhand_scoring.score_routes(
                "Gaurikund", disaster_type=disaster_type
            )
            self.assertFalse(scored.empty)
            self.assertEqual(set(scored["disaster_type"]), {disaster_type})
            signatures.append(tuple(scored["hazard_score"]))

        self.assertGreater(len(set(signatures)), 1)


if __name__ == "__main__":
    unittest.main()
