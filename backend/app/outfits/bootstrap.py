# 표준 라이브러리
import hashlib
import json
from functools import lru_cache

# 프로젝트 모듈
from app.common.config import Settings, get_settings
from app.outfits.application.policies import FallbackOutfitRecommender
from app.outfits.application.ports import OutfitRecommender
from app.outfits.application.exceptions import OutfitCloudNotConfiguredError, OutfitCloudResponseError
from app.outfits.application.services import OutfitService, RegionOutfitService
from app.outfits.infrastructure.clients import OllamaClient, GeminiClient
from app.outfits.infrastructure.recommenders import (
    OllamaOutfitRecommender,
    GeminiOutfitRecommender,
    LlmOutfitPersonalizer,
    PersonalizationChatClient,
    StructuredOutfitRecommender,
)
from app.outfits.infrastructure.weather_reader import WeatherServiceReader
from app.outfits.infrastructure.prompts import PERSONALIZATION_VERSION, PROMPT_VERSION
from app.outfits.infrastructure.cache import CachedOutfitService, SQLitePersonalizedOutfitCache
from app.outfits.infrastructure.jobs import WeeklyOutfitBatch
from app.outfits.domain.models import OutfitPreferences
from app.outfits.feedback_bootstrap import feedback_store_for_path
from app.outfits.infrastructure.feedback import RecordingChatClient
from app.weather.bootstrap import get_location_catalog, get_sigungu_resolver, get_weather_service


_COMMON_CACHE_VERSION = "outfit-cache-v2-sigungu"
_PREVIOUS_PROMPT_VERSION = "2.3"
_PREVIOUS_PERSONALIZATION_VERSION = "2.8"


def _sampling_options(settings: Settings) -> dict:
    """생성 클라이언트와 캐시가 같은 샘플링 설정을 사용한다."""
    return {"temperature": settings.llm_temperature, "top_p": settings.llm_top_p, "min_p": settings.llm_min_p}


def _cache_scope(settings: Settings, version: str, *, prompt_version: str = PROMPT_VERSION) -> str:
    """기존 순서를 유지해 공통·개인 캐시가 같은 생성 설정을 구분한다."""
    signature = json.dumps([
        version, prompt_version, settings.llm_base_url, settings.llm_model,
        settings.llm_context_size, settings.cloud_fallback_enabled, settings.gemini_model,
        settings.llm_today_context_size, settings.llm_thinking, settings.gemini_max_output_tokens,
        _sampling_options(settings),
    ])
    return hashlib.sha256(signature.encode()).hexdigest()


def _local_timeout(settings: Settings, *, weekly: bool = False) -> float:
    """자동 전환 설정과 추천 길이에 맞는 로컬 대기 제한을 선택한다."""
    timeout = settings.llm_timeout_seconds
    if not settings.cloud_fallback_enabled:
        return timeout
    fallback_timeout = settings.fallback_local_timeout_seconds
    default_timeout = 60.0 if weekly else 20.0
    return min(timeout, fallback_timeout if fallback_timeout is not None else default_timeout)


def build_ollama_client(settings: Settings, *, timeout_seconds: float | None = None) -> OllamaClient:
    return OllamaClient(
        settings.llm_base_url,
        timeout_seconds if timeout_seconds is not None else _local_timeout(settings),
        settings.llm_context_size,
        today_context_size=settings.llm_today_context_size,
        thinking=settings.llm_thinking,
        weekly_timeout_seconds=_local_timeout(settings, weekly=True),
        **_sampling_options(settings),
    )


def build_gemini_client(settings: Settings) -> GeminiClient:
    return GeminiClient(settings.gemini_api_key, settings.gemini_timeout_seconds, settings.gemini_max_output_tokens)


def _local_recommender(
    settings: Settings, timeout_seconds: float, preferences: OutfitPreferences | None = None,
) -> OutfitRecommender:
    client = build_ollama_client(settings, timeout_seconds=timeout_seconds)
    recorded = RecordingChatClient(client, feedback_store_for_path(settings.database_path), "ollama")
    if preferences is None:
        return OllamaOutfitRecommender(
            recorded, settings.llm_model, repair_attempts=1,
            retry_on_timeout=settings.cloud_fallback_enabled,
        )
    return StructuredOutfitRecommender(
        PersonalizationChatClient(recorded, preferences), settings.llm_model, "ollama", repair_attempts=1,
        retry_on_timeout=settings.cloud_fallback_enabled,
    )


def _cloud_recommender(settings: Settings, preferences: OutfitPreferences | None = None) -> OutfitRecommender:
    """클라우드 전환 시에만 Gemini 설정을 확인하고 추천 구현을 생성한다."""
    client = build_gemini_client(settings)
    recorded = RecordingChatClient(client, feedback_store_for_path(settings.database_path), "gemini")
    if preferences is None:
        return GeminiOutfitRecommender(recorded, settings.gemini_model)
    return StructuredOutfitRecommender(
        PersonalizationChatClient(recorded, preferences), settings.gemini_model, "gemini",
        OutfitCloudResponseError, OutfitCloudNotConfiguredError,
    )


def get_outfit_service() -> OutfitService:
    """날씨 조회와 로컬 우선 추천 구현 연결"""
    settings = get_settings()
    timeout = _local_timeout(settings)
    if settings.cloud_fallback_enabled:
        recommender: OutfitRecommender = FallbackOutfitRecommender(
            lambda: _local_recommender(settings, timeout), lambda: _cloud_recommender(settings),
        )
    else:
        recommender = _local_recommender(settings, timeout)
    return OutfitService(WeatherServiceReader(get_weather_service()), recommender)


@lru_cache
def get_cached_outfit_service() -> CachedOutfitService:
    """같은 모델·프롬프트 설정의 추천을 서버 재시작 후에도 공유"""
    settings = get_settings()
    return CachedOutfitService(
        settings.database_path, _cache_scope(settings, _COMMON_CACHE_VERSION),
        get_outfit_service, settings.outfit_refresh_seconds,
        reuse_unchanged_weather=True,
        max_entries=settings.outfit_cache_max_entries,
        weekly_batch_only=True, weekly_batch_hour=settings.outfit_weekly_batch_hour,
        weekly_max_age_seconds=settings.outfit_weekly_max_age_seconds,
        weather_refresh_workers=settings.outfit_weather_refresh_workers,
        previous_scope=_cache_scope(settings, _COMMON_CACHE_VERSION, prompt_version=_PREVIOUS_PROMPT_VERSION),
    )


def get_region_outfit_service() -> RegionOutfitService:
    """대표 지역 기준의 공유 추천과 요청별 개인화 조립"""
    return RegionOutfitService(
        get_location_catalog(), get_cached_outfit_service(), get_personalized_outfit_cache(), get_sigungu_resolver(),
    )


def _personal_recommender(preferences: OutfitPreferences) -> OutfitRecommender:
    """개인화에도 로컬 우선과 명시적 클라우드 전환 정책 적용"""
    settings = get_settings()

    timeout = _local_timeout(settings)
    if settings.cloud_fallback_enabled:
        return FallbackOutfitRecommender(
            lambda: _local_recommender(settings, timeout, preferences),
            lambda: _cloud_recommender(settings, preferences),
        )
    return _local_recommender(settings, timeout, preferences)


@lru_cache
def get_personalized_outfit_cache() -> SQLitePersonalizedOutfitCache:
    """개인 조건의 동적 결과와 사전 생성 대상을 서버 수명 동안 공유"""
    settings = get_settings()
    return SQLitePersonalizedOutfitCache(
        settings.database_path, _cache_scope(settings, PERSONALIZATION_VERSION),
        LlmOutfitPersonalizer(_personal_recommender),
        get_cached_outfit_service(), get_sigungu_resolver(), max_entries=settings.outfit_cache_max_entries,
        weekly_batch_only=True,
        previous_scope=_cache_scope(
            settings, _PREVIOUS_PERSONALIZATION_VERSION, prompt_version=_PREVIOUS_PROMPT_VERSION,
        ),
    )


def get_weekly_outfit_batch() -> WeeklyOutfitBatch:
    """주간 전용 일일 배치 구성"""
    return WeeklyOutfitBatch(get_cached_outfit_service(), get_personalized_outfit_cache())
