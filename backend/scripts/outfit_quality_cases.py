"""추천 품질 비교에 사용하는 고정 합성 예보와 취향 조건."""

from dataclasses import dataclass, replace
from datetime import date, timedelta

from app.outfits.domain.models import (
    Activity, AvoidItem, ClothingPreference, ColdSensitivity, OutfitPreferences, OutfitStyle, OutfitWeather,
)


@dataclass(frozen=True)
class EvaluationCase:
    id: str
    weather: tuple[OutfitWeather, ...]
    preferences: OutfitPreferences | None = None

    @property
    def period(self) -> str:
        return "today" if len(self.weather) == 1 else "weekly"

    @property
    def mode(self) -> str:
        return "personalized" if self.preferences is not None else "common"


_MILD = OutfitWeather(
    date=date(2026, 10, 5),
    temperature_min_c=13, temperature_max_c=22,
    apparent_temperature_min_c=12, apparent_temperature_max_c=21,
    precipitation_probability_percent=10, precipitation_mm=0, snowfall_cm=0,
    wind_speed_m_s=3, uv_index=4, weather_code=2, description="구름 많음",
)
_RAIN = replace(
    _MILD, temperature_min_c=11, temperature_max_c=17,
    apparent_temperature_min_c=9, apparent_temperature_max_c=15,
    precipitation_probability_percent=85, precipitation_mm=12, weather_code=63, description="비",
)
_HOT_WITHOUT_APPARENT = replace(
    _MILD, date=date(2026, 7, 6), temperature_min_c=28, temperature_max_c=34,
    apparent_temperature_min_c=None, apparent_temperature_max_c=None,
    precipitation_probability_percent=None, precipitation_mm=None,
    uv_index=8, weather_code=0, description="맑음",
)
_COOL_AND_WINDY = replace(
    _MILD, temperature_min_c=5, temperature_max_c=13,
    apparent_temperature_min_c=1, apparent_temperature_max_c=10,
    wind_speed_m_s=12, weather_code=3, description="흐리고 바람이 강함",
)
_WEEK = tuple(
    replace(weather, date=_MILD.date + timedelta(days=index))
    for index, weather in enumerate((_MILD, _RAIN, _RAIN, _COOL_AND_WINDY, _MILD, _COOL_AND_WINDY, _MILD))
)

CASES = (
    EvaluationCase("today-common-rain", (_RAIN,)),
    EvaluationCase(
        "today-personalized-hot-missing-apparent",
        (_HOT_WITHOUT_APPARENT,),
        OutfitPreferences(
            activity=Activity.ACTIVE, clothing_preference=ClothingPreference.MENSWEAR,
            avoid_items=(AvoidItem.SANDALS, AvoidItem.SLEEVELESS),
        ),
    ),
    EvaluationCase("weekly-common-variable-weather", _WEEK),
    EvaluationCase(
        "weekly-personalized-variable-weather",
        _WEEK,
        OutfitPreferences(
            cold_sensitivity=ColdSensitivity.COLD, style=OutfitStyle.FORMAL, activity=Activity.OUTDOOR,
            clothing_preference=ClothingPreference.WOMENSWEAR, avoid_items=(AvoidItem.SKIRTS, AvoidItem.HEELS),
        ),
    ),
)
