# 표준 라이브러리
from typing import Annotated

# 외부 라이브러리
from fastapi import APIRouter, Depends, Query

# 프로젝트 모듈
from app.common.errors.codes import ErrorCode
from app.common.errors.openapi import error_responses
from app.common.responses import ApiResponse
from app.weather.application.services import WeatherService
from app.weather.bootstrap import get_weather_service
from app.weather.presentation.schemas import (
    LocationResponse, LocationsResponse, TodayWeatherResponse, WeeklyWeatherResponse,
)


# 라우터 설정
router = APIRouter(prefix="/weather", tags=["weather"], responses=error_responses(
    ErrorCode.WEATHER_INVALID_QUERY,
    ErrorCode.WEATHER_INVALID_RESPONSE,
    ErrorCode.WEATHER_UNAVAILABLE,
    ErrorCode.WEATHER_RATE_LIMITED,
    ErrorCode.WEATHER_TIMEOUT,
))


# 서비스 의존성
WeatherServiceDependency = Annotated[WeatherService, Depends(get_weather_service)]


# 요청 매개변수 타입
Latitude = Annotated[float, Query(ge=-90, le=90, allow_inf_nan=False, description="지역 검색 결과의 위도. 서울 예시: 37.5665", examples=[37.5665])]
Longitude = Annotated[float, Query(ge=-180, le=180, allow_inf_nan=False, description="지역 검색 결과의 경도. 서울 예시: 126.978", examples=[126.978])]


# 날씨 조회 API
@router.get(
    "/default-location", response_model=ApiResponse[LocationResponse],
    summary="첫 화면 기본 지역 조회", operation_id="get_default_weather_location",
    description="저장된 지역이 없을 때 표시할 서울 중구의 GeoNames 식별자와 예보 좌표를 반환합니다.",
)
def get_default_location(service: WeatherServiceDependency) -> ApiResponse[LocationResponse]:
    """검색 색인을 사용하지 않고 첫 화면의 기본 지역을 제공한다."""
    return ApiResponse(data=LocationResponse.model_validate(service.get_default_location()))


@router.get(
    "/locations", response_model=ApiResponse[LocationsResponse],
    summary="국내 지역 검색", operation_id="search_weather_locations",
    description="국내 지역 목록에서 이름·별칭·상위 지역에 검색어가 포함된 후보를 찾습니다. 공백으로 나눈 단어는 모두 포함해야 하며 offset으로 다음 결과를 조회합니다.",
    response_description="지역 후보 목록과 날씨 조회에 사용할 위도·경도",
)
def search_locations(
    query: Annotated[str, Query(min_length=2, max_length=100, description="2~100자의 국내 지역명", examples=["서울"])],
    service: WeatherServiceDependency,
    limit: Annotated[int, Query(ge=1, le=50, description="한 페이지 개수(1~50)")] = 5,
    offset: Annotated[int, Query(ge=0, le=1000000, description="건너뛸 결과 수. 다음 페이지 조회에 사용")] = 0,
) -> ApiResponse[LocationsResponse]:
    """국내 지역명으로 위치 후보 검색"""
    result = service.search_locations(query, limit, offset)
    return ApiResponse(data=LocationsResponse.model_validate(result))


@router.get(
    "/today", response_model=ApiResponse[TodayWeatherResponse],
    summary="오늘 날씨 조회", operation_id="get_today_weather",
    description="한국 시간 기준 현재 날씨, 오늘 예보와 24시간 정보를 반환합니다.",
    response_description="모델 기반 현재 날씨, 오늘 일별·24시간 예보와 한글 요약",
)
def get_today(latitude: Latitude, longitude: Longitude, service: WeatherServiceDependency) -> ApiResponse[TodayWeatherResponse]:
    """현재 날씨와 오늘 예보 조회"""
    result = service.get_today(latitude, longitude)
    return ApiResponse(data=TodayWeatherResponse.from_result(result))


@router.get(
    "/weekly", response_model=ApiResponse[WeeklyWeatherResponse],
    summary="오늘부터 7일 예보 조회", operation_id="get_weekly_weather",
    description="선택한 좌표의 오늘부터 7일간 기온·강수·바람 정보를 반환합니다.",
    response_description="한국 시간 기준 오늘부터 연속된 7일의 일별 날씨",
)
def get_weekly(latitude: Latitude, longitude: Longitude, service: WeatherServiceDependency) -> ApiResponse[WeeklyWeatherResponse]:
    """오늘부터 7일 예보 조회"""
    result = service.get_weekly_result(latitude, longitude)
    return ApiResponse(data=WeeklyWeatherResponse.from_result(result))
