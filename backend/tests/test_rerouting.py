import unittest
from unittest.mock import patch

import networkx as nx
import geopandas as gpd
from shapely.geometry import LineString, Point

import main as backend_main
from regions.rerouting import reroute_graph, reroute_region


ORIGIN = Point(85.0, 20.0)
DESTINATION = Point(85.02, 20.0)


def add_road(graph, u, v, key, length, osmid, geometry):
    graph.add_edge(u, v, key=key, length=length, osmid=osmid, geometry=geometry)


def road_graph(include_alternative=True):
    graph = nx.MultiDiGraph(crs="EPSG:4326")
    nodes = {
        "a": (85.0, 20.0),
        "b": (85.01, 20.0),
        "c": (85.01, 20.01),
        "d": (85.02, 20.0),
    }
    for node, (x, y) in nodes.items():
        graph.add_node(node, x=x, y=y)

    add_road(graph, "a", "b", 2, 1000, "main-ab", LineString([nodes["a"], nodes["b"]]))
    add_road(graph, "b", "a", 4, 1000, "main-ab", LineString([nodes["b"], nodes["a"]]))
    add_road(graph, "b", "d", 0, 1000, "main-bd", LineString([nodes["b"], nodes["d"]]))
    add_road(graph, "d", "b", 0, 1000, "main-bd", LineString([nodes["d"], nodes["b"]]))

    if include_alternative:
        add_road(graph, "a", "c", 0, 1600, "alt-ac", LineString([nodes["a"], nodes["c"]]))
        add_road(graph, "c", "a", 0, 1600, "alt-ac", LineString([nodes["c"], nodes["a"]]))
        add_road(graph, "c", "d", 0, 1600, "alt-cd", LineString([nodes["c"], nodes["d"]]))
        add_road(graph, "d", "c", 0, 1600, "alt-cd", LineString([nodes["d"], nodes["c"]]))
    return graph


class ReroutingTests(unittest.TestCase):
    def reroute(self, graph, **kwargs):
        return reroute_graph(graph, ORIGIN, DESTINATION, **kwargs)

    def test_valid_blocked_segment_returns_alternative_route(self):
        result = self.reroute(road_graph(), lat=20.0, lon=85.005)

        self.assertTrue(result["success"])
        self.assertEqual(result["status"], "rerouted")
        self.assertAlmostEqual(result["original_distance_km"], 2.0)
        self.assertAlmostEqual(result["alternative_distance_km"], 3.2)
        self.assertAlmostEqual(result["additional_distance_km"], 1.2)
        self.assertEqual(result["geometry"]["type"], "LineString")

    def test_no_alternative_path_is_reported_without_geometry(self):
        result = self.reroute(road_graph(include_alternative=False), lat=20.0, lon=85.005)

        self.assertFalse(result["success"])
        self.assertEqual(result["status"], "no_detour")
        self.assertIsNone(result["geometry"])
        self.assertIn("No alternative", result["failure_reason"])

    def test_invalid_coordinates_are_rejected(self):
        result = self.reroute(road_graph(), lat=float("nan"), lon=85.005)

        self.assertFalse(result["success"])
        self.assertIn("finite latitude/longitude", result["failure_reason"])

    def test_graph_without_coordinate_reference_is_rejected(self):
        graph = road_graph()
        graph.graph.pop("crs")

        result = self.reroute(graph, lat=20.0, lon=85.005)

        self.assertFalse(result["success"])
        self.assertIn("coordinate reference system", result["failure_reason"])

    def test_missing_regional_graph_is_a_structured_failure(self):
        with patch("regions.uttarakhand.build_routes.load_graph", side_effect=FileNotFoundError):
            result = reroute_region("uttarakhand", ORIGIN, DESTINATION, lat=20.0, lon=85.005)

        self.assertFalse(result["success"])
        self.assertIsNone(result["geometry"])
        self.assertIn("missing or malformed", result["failure_reason"])

    def test_uttarakhand_dispatch_uses_uttarakhand_graph_loader(self):
        graph = road_graph()
        with patch("regions.uttarakhand.build_routes.load_graph", return_value=graph) as load:
            result = reroute_region("uttarakhand", ORIGIN, DESTINATION, lat=20.0, lon=85.005)

        load.assert_called_once_with()
        self.assertTrue(result["success"])

    def test_odisha_dispatch_uses_odisha_graph_loader(self):
        graph = road_graph()
        with patch("regions.odisha.build_routes.load_graph", return_value=graph) as load:
            result = reroute_region("odisha", ORIGIN, DESTINATION, lat=20.0, lon=85.005)

        load.assert_called_once_with()
        self.assertTrue(result["success"])

    def test_original_graph_is_unchanged(self):
        graph = road_graph()
        original_edges = [
            (u, v, key, dict(data))
            for u, v, key, data in graph.edges(keys=True, data=True)
        ]

        result = self.reroute(graph, lat=20.0, lon=85.005)

        self.assertTrue(result["success"])
        self.assertEqual(
            [(u, v, key, dict(data)) for u, v, key, data in graph.edges(keys=True, data=True)],
            original_edges,
        )

    def test_multidigraph_key_targets_only_selected_edge_and_reverse(self):
        graph = road_graph(include_alternative=False)
        coordinates = {
            "a": (85.0, 20.0),
            "b": (85.01, 20.0),
            "d": (85.02, 20.0),
            "mid": (85.005, 20.0001),
        }
        add_road(
            graph,
            "a",
            "b",
            9,
            1100,
            "parallel-ab",
            LineString([coordinates["a"], coordinates["mid"], coordinates["b"]]),
        )
        add_road(
            graph,
            "b",
            "a",
            8,
            1100,
            "parallel-ab",
            LineString([coordinates["b"], coordinates["mid"], coordinates["a"]]),
        )

        result = self.reroute(
            graph,
            edge_id={"u": "a", "v": "b", "key": 2},
        )

        self.assertTrue(result["success"])
        self.assertEqual(result["blocked_edge"]["key"], "2")
        self.assertEqual({edge["key"] for edge in result["blocked_edges"]}, {"2", "4"})
        self.assertAlmostEqual(result["alternative_distance_km"], 2.1)
        self.assertTrue(graph.has_edge("a", "b", 2))
        self.assertTrue(graph.has_edge("a", "b", 9))

    def test_geometrically_duplicate_parallel_edge_is_not_a_detour(self):
        graph = road_graph(include_alternative=False)
        coordinates = {"a": (85.0, 20.0), "b": (85.01, 20.0)}
        add_road(graph, "a", "b", 9, 1100, "duplicate-ab", LineString([coordinates["a"], coordinates["b"]]))

        result = self.reroute(
            graph,
            edge_id={"u": "a", "v": "b", "key": 2},
        )

        self.assertFalse(result["success"])
        self.assertIsNone(result["geometry"])
        self.assertIn("No alternative", result["failure_reason"])
        self.assertEqual(
            {edge["key"] for edge in result["blocked_edges"]},
            {"2", "4", "9"},
        )

    def test_missing_or_invalid_weights_are_not_used_as_routes(self):
        graph = road_graph()
        graph["a"]["c"][0].pop("length")
        graph["c"]["a"][0]["length"] = float("nan")

        result = self.reroute(graph, lat=20.0, lon=85.005)

        self.assertFalse(result["success"])
        self.assertIsNone(result["geometry"])
        self.assertIn("No alternative", result["failure_reason"])

    def test_missing_edge_geometry_uses_graph_node_coordinates(self):
        graph = road_graph()
        for u, v in (("a", "c"), ("c", "a"), ("c", "d"), ("d", "c")):
            graph[u][v][0].pop("geometry")

        result = self.reroute(graph, lat=20.0, lon=85.005)

        self.assertTrue(result["success"])
        self.assertEqual(result["geometry"]["type"], "LineString")

    def test_unknown_region_is_rejected(self):
        result = reroute_region("unknown", ORIGIN, DESTINATION, lat=20.0, lon=85.005)
        self.assertFalse(result["success"])
        self.assertIn("Unknown region", result["failure_reason"])

    def test_block_point_api_returns_geometry_and_legacy_distance_aliases(self):
        villages = gpd.GeoDataFrame(
            {"name": ["Village"], "geometry": [ORIGIN]},
            crs="EPSG:4326",
        )
        sites = gpd.GeoDataFrame(
            {"name": ["Shelter"], "geometry": [DESTINATION]},
            crs="EPSG:4326",
        )
        reroute_result = {
            "success": True,
            "status": "rerouted",
            "blocked_edge": {"u": "a", "v": "b", "key": "0", "osmid": "road-1"},
            "blocked_edges": [],
            "original_distance_km": 2.0,
            "alternative_distance_km": 3.2,
            "additional_distance_km": 1.2,
            "geometry": {"type": "LineString", "coordinates": [[85.0, 20.0], [85.02, 20.0]]},
            "failure_reason": None,
        }

        with (
            patch.object(backend_main, "_require_file", side_effect=lambda region, name: name),
            patch.object(backend_main.gpd, "read_file", side_effect=[villages, sites]),
            patch.object(backend_main, "reroute_region", return_value=reroute_result),
            patch.object(backend_main, "_route_module", side_effect=AssertionError("verification must not be changed")),
        ):
            response = backend_main.post_block_point(
                "odisha",
                backend_main.BlockPointRequest(
                    village="Village",
                    site="Shelter",
                    edge_id={"u": "a", "v": "b", "key": "0"},
                ),
            )

        self.assertTrue(response["success"])
        self.assertEqual(response["geometry"]["type"], "LineString")
        self.assertEqual(response["new_distance_km"], 3.2)
        self.assertEqual(response["detour_added_km"], 1.2)


if __name__ == "__main__":
    unittest.main()
