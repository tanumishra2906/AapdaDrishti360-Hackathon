"""Temporary, graph-based rerouting around a selected road segment."""

import importlib
import math
import networkx as nx
from pyproj import CRS, Transformer
from pyproj.exceptions import ProjError
from shapely.errors import ShapelyError
from shapely.geometry import LineString, MultiLineString, Point
from shapely.ops import linemerge, transform

SUPPORTED_REGIONS = {"uttarakhand", "odisha"}
MAX_SNAP_DISTANCE_M = 100
ROAD_AMBIGUITY_DISTANCE_M = 12
RESTRICTED_EDGE_COST_MULTIPLIER = 4.0


def _failure(reason, blocked_edge=None, blocked_edges=None, original_distance_km=None):
    return {
        "success": False,
        "status": "no_detour",
        "blocked_edge": blocked_edge,
        "blocked_edges": blocked_edges or [],
        "original_distance_km": original_distance_km,
        "alternative_distance_km": None,
        "additional_distance_km": None,
        "original_geometry": None,
        "geometry": None,
        "failure_reason": reason,
    }


def _edge_rows(graph):
    if graph.is_multigraph():
        return list(graph.edges(keys=True, data=True))
    return [(u, v, None, data) for u, v, data in graph.edges(data=True)]


def _edge_length(data):
    value = data.get("length")
    if isinstance(value, bool):
        return None
    try:
        length = float(value)
    except (TypeError, ValueError):
        return None
    return length if math.isfinite(length) and length >= 0 else None


def _as_line(graph, u, v, data):
    try:
        geometry = data.get("geometry")
        if isinstance(geometry, MultiLineString):
            geometry = linemerge(geometry)
        if isinstance(geometry, LineString) and len(geometry.coords) >= 2:
            coordinates = [
                (float(coordinate[0]), float(coordinate[1]))
                for coordinate in geometry.coords
            ]
            if all(math.isfinite(value) for coordinate in coordinates for value in coordinate):
                return LineString(coordinates)

        start = graph.nodes[u]
        end = graph.nodes[v]
        coordinates = [
            (float(start["x"]), float(start["y"])),
            (float(end["x"]), float(end["y"])),
        ]
        if all(math.isfinite(value) for coordinate in coordinates for value in coordinate):
            return LineString(coordinates)
    except (KeyError, TypeError, ValueError):
        return None
    return None


def _valid_edges(graph):
    """Copy the graph and remove unusable length weights from the copy."""
    cleaned = graph.copy()
    valid = {}
    invalid = []
    for u, v, key, data in _edge_rows(cleaned):
        length = _edge_length(data)
        edge_id = (u, v, key)
        if length is None:
            invalid.append(edge_id)
            continue
        if cleaned.is_multigraph():
            cleaned.edges[u, v, key]["length"] = length
        else:
            cleaned.edges[u, v]["length"] = length
        line = _as_line(cleaned, u, v, data)
        if line is not None:
            valid[edge_id] = (length, line)

    for u, v, key in invalid:
        if cleaned.is_multigraph():
            if cleaned.has_edge(u, v, key):
                cleaned.remove_edge(u, v, key)
        elif cleaned.has_edge(u, v):
            cleaned.remove_edge(u, v)

    return cleaned, valid


def _stable_edge_id(edge_id):
    u, v, key, data = edge_id
    osmid = data.get("osmid")
    return {
        "u": str(u),
        "v": str(v),
        "key": None if key is None else str(key),
        "osmid": str(osmid) if osmid is not None else None,
    }


def _resolve_edge(graph, edge_id, edge_lines):
    if not isinstance(edge_id, dict) or "u" not in edge_id or "v" not in edge_id:
        return None
    if graph.is_multigraph() and "key" not in edge_id:
        return None

    def find_node(value):
        if value in graph:
            return value
        return next((node for node in graph if str(node) == str(value)), None)

    u = find_node(edge_id["u"])
    v = find_node(edge_id["v"])
    if u is None or v is None:
        return None

    if graph.is_multigraph():
        candidates = [
            row for row in _edge_rows(graph)
            if row[0] == u and row[1] == v and str(row[2]) == str(edge_id["key"])
        ]
    else:
        candidates = [row for row in _edge_rows(graph) if row[0] == u and row[1] == v]

    if not candidates:
        return None
    row = candidates[0]
    resolved_id = (row[0], row[1], row[2])
    return resolved_id if resolved_id in edge_lines else None


def _projected_crs(longitude, latitude):
    if not -80 <= latitude <= 84:
        raise ValueError("Selected location is outside the supported UTM latitude range.")
    zone = min(60, max(1, int((longitude + 180) // 6) + 1))
    return CRS.from_epsg((32600 if latitude >= 0 else 32700) + zone)


def _graph_crs(graph):
    value = graph.graph.get("crs")
    if value is None:
        raise ValueError("Road graph is missing its coordinate reference system.")
    try:
        return CRS.from_user_input(value)
    except (TypeError, ValueError, ProjError):
        raise ValueError("Road graph has an invalid coordinate reference system.")


def _projected_transformers(graph, longitude, latitude):
    graph_crs = _graph_crs(graph)
    projected_crs = _projected_crs(longitude, latitude)
    to_projected = Transformer.from_crs(graph_crs, projected_crs, always_xy=True)
    point_to_projected = Transformer.from_crs("EPSG:4326", projected_crs, always_xy=True)
    to_wgs84 = Transformer.from_crs(graph_crs, "EPSG:4326", always_xy=True)
    return graph_crs, to_projected, point_to_projected, to_wgs84


def _point_xy(point):
    if not isinstance(point, Point) or point.is_empty:
        raise ValueError("Origin and destination must be valid geographic points.")
    x, y = float(point.x), float(point.y)
    if not math.isfinite(x) or not math.isfinite(y) or not -180 <= x <= 180 or not -90 <= y <= 90:
        raise ValueError("Origin and destination coordinates must be finite longitude/latitude values.")
    return x, y


def _nearest_node(graph, point, graph_transformer, point_transformer):
    px, py = point_transformer.transform(point.x, point.y)
    best_node = None
    best_distance = math.inf
    for node, data in graph.nodes(data=True):
        try:
            x, y = graph_transformer.transform(float(data["x"]), float(data["y"]))
        except (KeyError, TypeError, ValueError):
            continue
        distance = math.hypot(x - px, y - py)
        if math.isfinite(distance) and distance < best_distance:
            best_node, best_distance = node, distance
    if best_node is None:
        raise ValueError("Road graph has no nodes with usable geographic coordinates.")
    return best_node


def _nearest_edges(point, graph_transformer, point_transformer, edge_lines, limit=2):
    edge_ids = list(edge_lines)
    projected_lines = [
        transform(graph_transformer.transform, edge_lines[edge_id][1])
        for edge_id in edge_ids
    ]
    if not projected_lines:
        return []

    projected_point = transform(point_transformer.transform, point)
    ranked = sorted(
        (
            (edge_id, float(projected_point.distance(projected_line)))
            for edge_id, projected_line in zip(edge_ids, projected_lines)
        ),
        key=lambda item: item[1],
    )
    return ranked[:limit]


def _nearest_edge(point, graph_transformer, point_transformer, edge_lines):
    ranked = _nearest_edges(point, graph_transformer, point_transformer, edge_lines, limit=1)
    return ranked[0] if ranked else (None, None)


def _edge_identifier_key(edge_id):
    return str(edge_id[0]), str(edge_id[1]), None if edge_id[2] is None else str(edge_id[2])


def _describe_edge(graph, edge_id):
    u, v, key = edge_id
    data = graph.edges[u, v, key] if graph.is_multigraph() else graph.edges[u, v]
    return _stable_edge_id((u, v, key, data))


def _edge_geojson(graph, edge_id, edge_lines, to_wgs84):
    line = edge_lines.get(edge_id, (None, None))[1]
    if line is None:
        return None
    wgs84_line = transform(to_wgs84.transform, line)
    return {
        "type": "LineString",
        "coordinates": [[float(x), float(y)] for x, y in wgs84_line.coords],
    }


def match_road_segment_graph(graph, lat, lon):
    """Match coordinates to one unambiguous nearby physical road segment."""
    if graph is None or not isinstance(graph, nx.Graph) or graph.number_of_edges() == 0:
        return {"matched": False, "status": "graph_unavailable", "message": "Road graph is missing or contains no edges."}
    try:
        lat, lon = float(lat), float(lon)
        if not math.isfinite(lat) or not math.isfinite(lon) or not -90 <= lat <= 90 or not -180 <= lon <= 180:
            raise ValueError("Location must use finite latitude/longitude coordinates in range.")
        _, to_projected, point_to_projected, to_wgs84 = _projected_transformers(graph, lon, lat)
        cleaned_graph, edge_lines = _valid_edges(graph)
        ranked = _nearest_edges(Point(lon, lat), to_projected, point_to_projected, edge_lines, limit=8)
        if not ranked:
            return {"matched": False, "status": "no_road", "message": "No valid road edge was found near the detected location."}

        selected_edge, distance_m = ranked[0]
        if distance_m > MAX_SNAP_DISTANCE_M:
            return {
                "matched": False,
                "status": "too_far",
                "distance_m": round(distance_m, 1),
                "message": f"Nearest road edge is {distance_m:.1f} m away, beyond the {MAX_SNAP_DISTANCE_M} m snap limit.",
            }

        selected_data = (
            cleaned_graph.edges[selected_edge[0], selected_edge[1], selected_edge[2]]
            if cleaned_graph.is_multigraph()
            else cleaned_graph.edges[selected_edge[0], selected_edge[1]]
        )
        selected_osmid = selected_data.get("osmid")
        competing = None
        for candidate_edge, candidate_distance in ranked[1:]:
            candidate_data = (
                cleaned_graph.edges[candidate_edge[0], candidate_edge[1], candidate_edge[2]]
                if cleaned_graph.is_multigraph()
                else cleaned_graph.edges[candidate_edge[0], candidate_edge[1]]
            )
            same_osmid = selected_osmid is not None and str(candidate_data.get("osmid")) == str(selected_osmid)
            reverse = candidate_edge[0] == selected_edge[1] and candidate_edge[1] == selected_edge[0]
            if same_osmid or reverse:
                continue
            competing = (candidate_edge, candidate_distance)
            break

        if competing and competing[1] - distance_m <= ROAD_AMBIGUITY_DISTANCE_M:
            return {
                "matched": False,
                "status": "ambiguous",
                "distance_m": round(distance_m, 1),
                "alternate_distance_m": round(competing[1], 1),
                "message": "Multiple road segments are similarly close; operator location verification is required.",
            }

        name = selected_data.get("name")
        if isinstance(name, list):
            name = " / ".join(str(item) for item in name)
        return {
            "matched": True,
            "status": "matched",
            "distance_m": round(distance_m, 1),
            "edge_id": _describe_edge(cleaned_graph, selected_edge),
            "name": str(name) if name else "Unnamed road segment",
            "geometry": _edge_geojson(cleaned_graph, selected_edge, edge_lines, to_wgs84),
        }
    except (KeyError, TypeError, ValueError, OverflowError, ShapelyError, ProjError) as error:
        return {"matched": False, "status": "error", "message": str(error)}


def match_road_segment(region, lat, lon):
    if region not in SUPPORTED_REGIONS:
        return {"matched": False, "status": "unknown_region", "message": f"Unknown region '{region}'."}
    try:
        regional_routes = importlib.import_module(f"regions.{region}.build_routes")
        graph = regional_routes.load_graph()
    except (ImportError, OSError, ValueError, SyntaxError, KeyError, TypeError, nx.NetworkXException):
        return {"matched": False, "status": "graph_unavailable", "message": f"Road graph for region '{region}' is missing or malformed."}
    return match_road_segment_graph(graph, lat, lon)


def _blocked_edge_ids(graph, selected_id, edge_lines):
    blocked = [selected_id]
    selected_data = (
        graph.edges[selected_id[0], selected_id[1], selected_id[2]]
        if graph.is_multigraph()
        else graph.edges[selected_id[0], selected_id[1]]
    )
    selected_osmid = selected_data.get("osmid")
    selected_line = edge_lines[selected_id][1]
    for u, v, key, data in _edge_rows(graph):
        candidate_id = (u, v, key)
        if candidate_id == selected_id:
            continue
        same_direction = u == selected_id[0] and v == selected_id[1]
        reverse_direction = graph.is_directed() and u == selected_id[1] and v == selected_id[0]
        if not same_direction and not reverse_direction:
            continue

        candidate_line = edge_lines.get(candidate_id, (None, None))[1]
        same_osmid = (
            selected_osmid is not None
            and str(data.get("osmid")) == str(selected_osmid)
        )
        same_geometry = (
            candidate_line is not None
            and selected_line.hausdorff_distance(candidate_line) < 1e-5
        )
        same_physical_edge = same_osmid or same_geometry
        if same_physical_edge:
            blocked.append(candidate_id)
    return blocked


def _path_edges(graph, nodes, routing_weight="length"):
    chosen = []
    total_length = 0.0
    for u, v in zip(nodes, nodes[1:]):
        data = graph.get_edge_data(u, v)
        if not data:
            raise ValueError("Route references a missing graph edge.")
        if graph.is_multigraph():
            key, edge_data = min(
                data.items(),
                key=lambda item: float(item[1].get(routing_weight, _edge_length(item[1]))),
            )
        else:
            key, edge_data = None, data
        length = _edge_length(edge_data)
        if length is None:
            raise ValueError("Route contains an edge without a valid length weight.")
        chosen.append((u, v, key))
        total_length += length
    return chosen, total_length


def _path_geojson(graph, chosen_edges, edge_lines, to_wgs84):
    coordinates = []
    for edge_id in chosen_edges:
        line = edge_lines.get(edge_id, (None, None))[1]
        if line is None:
            line = _as_line(graph, edge_id[0], edge_id[1], {})
        if line is None:
            raise ValueError("Route edge has no usable geometry or endpoint coordinates.")

        edge_coordinates = [
            (float(coordinate[0]), float(coordinate[1]))
            for coordinate in line.coords
        ]
        u_data, v_data = graph.nodes[edge_id[0]], graph.nodes[edge_id[1]]
        try:
            start = (float(u_data["x"]), float(u_data["y"]))
            end = (float(v_data["x"]), float(v_data["y"]))
            forward_distance = math.dist(edge_coordinates[0], start) + math.dist(edge_coordinates[-1], end)
            reverse_distance = math.dist(edge_coordinates[-1], start) + math.dist(edge_coordinates[0], end)
            if reverse_distance < forward_distance:
                edge_coordinates.reverse()
        except (KeyError, TypeError, ValueError):
            pass

        if coordinates and coordinates[-1] == edge_coordinates[0]:
            coordinates.extend(edge_coordinates[1:])
        else:
            coordinates.extend(edge_coordinates)

    if len(coordinates) < 2:
        raise ValueError("Calculated route has no usable geometry.")
    wgs84_line = transform(to_wgs84.transform, LineString(coordinates))
    if wgs84_line.is_empty or not wgs84_line.is_valid:
        raise ValueError("Calculated route geometry is invalid.")
    return {
        "type": "LineString",
        "coordinates": [[float(x), float(y)] for x, y in wgs84_line.coords],
    }


def reroute_graph(
    graph,
    origin_point,
    destination_point,
    lat=None,
    lon=None,
    edge_id=None,
    availability_status="blocked",
    restricted_cost_multiplier=RESTRICTED_EDGE_COST_MULTIPLIER,
):
    """Return a temporary alternative route after excluding the selected edge."""
    if graph is None or not isinstance(graph, nx.Graph) or graph.number_of_edges() == 0:
        return _failure("Road graph is missing or contains no edges.")

    try:
        origin_lon, origin_lat = _point_xy(origin_point)
        destination_lon, destination_lat = _point_xy(destination_point)
        if (lat is None) != (lon is None):
            raise ValueError("Both latitude and longitude are required when selecting by coordinates.")
        if edge_id is None and lat is None:
            raise ValueError("Provide either a geographic location or a graph edge identifier.")
        if lat is not None:
            lat, lon = float(lat), float(lon)
            if not math.isfinite(lat) or not math.isfinite(lon) or not -90 <= lat <= 90 or not -180 <= lon <= 180:
                raise ValueError("Blocked location must use finite latitude/longitude coordinates in range.")
            if not -80 <= lat <= 84:
                raise ValueError("Blocked location is outside the supported UTM latitude range.")
            projection_lon, projection_lat = lon, lat
        else:
            projection_lon = (origin_lon + destination_lon) / 2
            projection_lat = (origin_lat + destination_lat) / 2
        _, to_projected, point_to_projected, to_wgs84 = _projected_transformers(
            graph, projection_lon, projection_lat
        )
        cleaned_graph, edge_lines = _valid_edges(graph)
        if not edge_lines:
            return _failure("Road graph contains no edges with valid length and geometry data.")
        if availability_status not in {"blocked", "restricted"}:
            raise ValueError("Road availability must be 'blocked' or 'restricted'.")
        restricted_cost_multiplier = float(restricted_cost_multiplier)
        if not math.isfinite(restricted_cost_multiplier) or restricted_cost_multiplier <= 1:
            raise ValueError("Restricted-road cost multiplier must be greater than one.")
        for u, v, key, data in _edge_rows(cleaned_graph):
            length = _edge_length(data)
            if cleaned_graph.is_multigraph():
                cleaned_graph.edges[u, v, key]["_routing_cost"] = length
            else:
                cleaned_graph.edges[u, v]["_routing_cost"] = length

        origin = Point(origin_lon, origin_lat)
        destination = Point(destination_lon, destination_lat)
        start_node = _nearest_node(cleaned_graph, origin, to_projected, point_to_projected)
        end_node = _nearest_node(cleaned_graph, destination, to_projected, point_to_projected)
        if start_node == end_node:
            return _failure("Origin and destination snap to the same road node.")

        try:
            original_nodes = nx.shortest_path(cleaned_graph, start_node, end_node, weight="_routing_cost")
            original_edges, original_length_m = _path_edges(cleaned_graph, original_nodes)
        except (nx.NetworkXNoPath, nx.NodeNotFound):
            return _failure("No original road route connects the origin and destination.")
        original_distance_km = original_length_m / 1000
        try:
            original_geometry = _path_geojson(
                cleaned_graph, original_edges, edge_lines, to_wgs84
            )
        except (KeyError, TypeError, ValueError):
            return _failure(
                "Original route geometry could not be constructed from the road graph.",
                original_distance_km=original_distance_km,
            )

        if edge_id is not None:
            selected_edge = _resolve_edge(cleaned_graph, edge_id, edge_lines)
            if selected_edge is None:
                return _failure(
                    "The supplied graph edge identifier does not identify a valid road edge.",
                    original_distance_km=original_distance_km,
                )
        else:
            selected_edge, snap_distance_m = _nearest_edge(
                Point(lon, lat), to_projected, point_to_projected, edge_lines
            )
            if selected_edge is None:
                return _failure(
                    "No valid road edge was found near the selected location.",
                    original_distance_km=original_distance_km,
                )
            if snap_distance_m > MAX_SNAP_DISTANCE_M:
                return _failure(
                    f"Nearest road edge is {snap_distance_m:.1f} m away, beyond the {MAX_SNAP_DISTANCE_M} m snap limit.",
                    original_distance_km=original_distance_km,
                )

        blocked_edges = _blocked_edge_ids(cleaned_graph, selected_edge, edge_lines)
        blocked_edge_result = _describe_edge(cleaned_graph, selected_edge)
        blocked_edges_result = [_describe_edge(cleaned_graph, blocked_id) for blocked_id in blocked_edges]
        blocked_keys = {_edge_identifier_key(value) for value in blocked_edges}
        original_keys = {_edge_identifier_key(value) for value in original_edges}
        if not blocked_keys.intersection(original_keys):
            return _failure(
                "The selected road edge is not part of the current route.",
                blocked_edge_result,
                blocked_edges_result,
                original_distance_km,
            )

        for u, v, key in blocked_edges:
            if availability_status == "blocked":
                if cleaned_graph.is_multigraph():
                    cleaned_graph.remove_edge(u, v, key)
                elif cleaned_graph.has_edge(u, v):
                    cleaned_graph.remove_edge(u, v)
            elif cleaned_graph.is_multigraph():
                edge = cleaned_graph.edges[u, v, key]
                edge["_routing_cost"] = float(edge["length"]) * restricted_cost_multiplier
            else:
                edge = cleaned_graph.edges[u, v]
                edge["_routing_cost"] = float(edge["length"]) * restricted_cost_multiplier

        try:
            alternative_nodes = nx.shortest_path(cleaned_graph, start_node, end_node, weight="_routing_cost")
            alternative_edges, alternative_length_m = _path_edges(cleaned_graph, alternative_nodes, "_routing_cost")
        except (nx.NetworkXNoPath, nx.NodeNotFound):
            return _failure(
                "No alternative road route exists after excluding the selected segment.",
                blocked_edge_result,
                blocked_edges_result,
                original_distance_km,
            )

        route_is_unchanged = {_edge_identifier_key(value) for value in alternative_edges} == original_keys
        if route_is_unchanged and availability_status == "blocked":
            return _failure(
                "The calculated path is unchanged; no alternative route was found.",
                blocked_edge_result,
                blocked_edges_result,
                original_distance_km,
            )

        try:
            geometry = _path_geojson(
                cleaned_graph, alternative_edges, edge_lines, to_wgs84
            )
        except (KeyError, TypeError, ValueError):
            return _failure(
                "Alternative route geometry could not be constructed from the road graph.",
                blocked_edge_result,
                blocked_edges_result,
                original_distance_km,
            )

        original_metric = transform(
            point_to_projected.transform,
            LineString(original_geometry["coordinates"]),
        )
        alternative_metric = transform(
            point_to_projected.transform,
            LineString(geometry["coordinates"]),
        )
        if original_metric.hausdorff_distance(alternative_metric) <= 1 and availability_status == "blocked":
            return _failure(
                "The alternative path geometry matches the original route; no distinct detour was found.",
                blocked_edge_result,
                blocked_edges_result,
                original_distance_km,
            )

        alternative_distance_km = alternative_length_m / 1000
        return {
            "success": True,
            "status": "restricted_route" if route_is_unchanged else "rerouted",
            "availability_status": availability_status,
            "blocked_edge": blocked_edge_result,
            "blocked_edges": blocked_edges_result,
            "original_distance_km": round(original_distance_km, 3),
            "alternative_distance_km": round(alternative_distance_km, 3),
            "additional_distance_km": round(alternative_distance_km - original_distance_km, 3),
            "original_geometry": original_geometry,
            "geometry": geometry,
            "failure_reason": None,
        }
    except (KeyError, TypeError, ValueError, OverflowError, ShapelyError, ProjError) as error:
        return _failure(str(error))


def reroute_region(
    region,
    origin_point,
    destination_point,
    lat=None,
    lon=None,
    edge_id=None,
    availability_status="blocked",
):
    """Load the selected region's graph and run the shared rerouting algorithm."""
    if region not in SUPPORTED_REGIONS:
        return _failure(f"Unknown region '{region}'.")
    try:
        regional_routes = importlib.import_module(f"regions.{region}.build_routes")
        graph = regional_routes.load_graph()
    except (ImportError, OSError, ValueError, SyntaxError, KeyError, TypeError, nx.NetworkXException):
        return _failure(f"Road graph for region '{region}' is missing or malformed.")

    return reroute_graph(
        graph,
        origin_point,
        destination_point,
        lat,
        lon,
        edge_id,
        availability_status,
    )
