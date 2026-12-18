"""Captação no Google Maps via Places API (New) Text Search (paginada)."""

from collections.abc import AsyncIterator
from typing import Any

import httpx

from ..config import settings

FIELDS = ",".join([
    "places.id", "places.displayName", "places.formattedAddress", "places.addressComponents",
    "places.nationalPhoneNumber", "places.internationalPhoneNumber", "places.websiteUri",
    "places.rating", "places.userRatingCount", "places.businessStatus", "places.googleMapsUri",
    "places.primaryType", "nextPageToken",
])


class MapsNotConfigured(RuntimeError):
    pass


async def search_places(http: httpx.AsyncClient, query: str, *, max_results: int = 60) -> AsyncIterator[dict[str, Any]]:
    key = settings().google_maps_api_key
    if not key:
        raise MapsNotConfigured("OE_GOOGLE_MAPS_API_KEY ausente: configure a Places API (New) para captar no Maps")
    token: str | None = None
    got = 0
    while got < max_results:
        body: dict[str, Any] = {"textQuery": query, "languageCode": "pt-BR", "regionCode": "BR", "pageSize": 20}
        if token:
            body["pageToken"] = token
        r = await http.post(
            "https://places.googleapis.com/v1/places:searchText",
            json=body,
            headers={"X-Goog-Api-Key": key, "X-Goog-FieldMask": FIELDS},
        )
        r.raise_for_status()
        data = r.json()
        for place in data.get("places", []):
            if place.get("businessStatus") not in (None, "OPERATIONAL"):
                continue
            got += 1
            yield place
            if got >= max_results:
                return
        token = data.get("nextPageToken")
        if not token:
            return


def city_of(place: dict[str, Any]) -> tuple[str | None, str | None]:
    city = state = None
    for c in place.get("addressComponents", []):
        types = c.get("types", [])
        if "administrative_area_level_2" in types:
            city = c.get("longText")
        if "administrative_area_level_1" in types:
            state = (c.get("shortText") or "")[:2].upper() or None
    return city, state
