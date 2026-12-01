import { computed, onBeforeUnmount, ref } from 'vue'
import { ApiError, errorMessage, getDefaultLocation, getOutfit, getWeather } from '../api'
import type { Account, Location, OutfitResult, Period, Preferences, WeatherResult } from '../types'
import { defaultPreferences, avoidOptions, kstDate } from '../utils'

const defaults = defaultPreferences()
const storageKey = 'ondo.settings.v1'
const recentWeatherMs = 60_000
const recentOutfitMs = 60_000

interface RecentWeather {
  coordinates: string
  expiresAt: number
  result: WeatherResult
}

interface RecentOutfit {
  day: string
  expiresAt: number
  result: OutfitResult
}

function restore(): { location: Location | null; preferences: Preferences } {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || 'null')
    const candidate = value?.location
    const location =
      candidate &&
      Number.isSafeInteger(candidate.id) &&
      candidate.id > 0 &&
      typeof candidate.name === 'string' &&
      typeof candidate.latitude === 'number' &&
      Number.isFinite(candidate.latitude) &&
      Math.abs(candidate.latitude) <= 90 &&
      typeof candidate.longitude === 'number' &&
      Number.isFinite(candidate.longitude) &&
      Math.abs(candidate.longitude) <= 180 &&
      candidate.country_code === 'KR'
        ? (candidate as Location)
        : null
    const p = value?.preferences
    return {
      location,
      preferences: {
        cold_sensitivity: ['normal', 'cold', 'warm'].includes(p?.cold_sensitivity)
          ? p.cold_sensitivity
          : defaults.cold_sensitivity,
        style: ['default', 'casual', 'formal'].includes(p?.style) ? p.style : defaults.style,
        activity: ['daily', 'outdoor', 'active'].includes(p?.activity)
          ? p.activity
          : defaults.activity,
        clothing_preference: ['any', 'menswear', 'womenswear'].includes(p?.clothing_preference)
          ? p.clothing_preference
          : 'any',
        avoid_items: Array.isArray(p?.avoid_items)
          ? ([
              ...new Set(
                p.avoid_items.filter((item: unknown) =>
                  avoidOptions.some(([value]) => value === item),
                ),
              ),
            ].sort() as Preferences['avoid_items'])
          : [],
      },
    }
  } catch {
    return { location: null, preferences: { ...defaults } }
  }
}

export function useWardrobe() {
  const saved = restore()
  const selectedLocation = ref<Location | null>(saved.location)
  const defaultLocation = ref<Location | null>(null)
  const location = computed(() => selectedLocation.value ?? defaultLocation.value)
  const usingDefaultLocation = computed(() => !selectedLocation.value && !!defaultLocation.value)
  const preferences = ref<Preferences>(saved.preferences)
  const period = ref<Period>('today')
  const weather = ref<WeatherResult | null>(null)
  const outfit = ref<OutfitResult | null>(null)
  const weatherLoading = ref(false)
  const outfitLoading = ref(false)
  const weatherError = ref('')
  const outfitError = ref('')
  const outfitErrorCode = ref('')
  const storageNotice = ref('')
  const recentWeather = new Map<Period, RecentWeather>()
  const recentOutfits = new Map<Period, RecentOutfit>()
  let weatherRequest: { controller: AbortController; coordinates: string; period: Period } | null =
    null
  let outfitRequest: AbortController | null = null
  let accountResolved = false
  let signedIn = false

  function save() {
    if (signedIn) return
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ location: selectedLocation.value, preferences: preferences.value }),
      )
      storageNotice.value = ''
    } catch {
      storageNotice.value =
        '이 브라우저에서는 설정을 저장할 수 없어요. 현재 화면에서는 그대로 사용할 수 있어요.'
    }
  }

  async function updateWeather(reuseRecent: boolean) {
    const selected = location.value
    const mode = period.value
    const coordinates = selected ? `${selected.latitude},${selected.longitude}` : ''
    if (
      reuseRecent &&
      weatherRequest?.period === mode &&
      weatherRequest.coordinates === coordinates
    ) {
      return
    }

    weatherRequest?.controller.abort()
    weatherRequest = null
    weatherLoading.value = false
    weatherError.value = ''
    if (reuseRecent) weather.value = null
    if (!selected) return
    const cached = recentWeather.get(mode)
    if (
      reuseRecent &&
      cached?.coordinates === coordinates &&
      cached.expiresAt > Date.now() &&
      (cached.result.today?.date ?? cached.result.daily?.[0]?.date) === kstDate()
    ) {
      weather.value = cached.result
      return
    }
    if (cached?.coordinates === coordinates) recentWeather.delete(mode)

    const controller = new AbortController()
    const request = { controller, coordinates, period: mode }
    weatherRequest = request
    weatherLoading.value = true
    try {
      const result = await getWeather(selected, mode, controller.signal)
      if (weatherRequest !== request) return
      weather.value = result
      if (!result.is_stale) {
        recentWeather.set(mode, { coordinates, expiresAt: Date.now() + recentWeatherMs, result })
      }
    } catch (error) {
      if (!controller.signal.aborted) weatherError.value = errorMessage(error)
    } finally {
      if (weatherRequest === request) {
        weatherRequest = null
        weatherLoading.value = false
      }
    }
  }

  const loadSelectedWeather = () => updateWeather(true)
  const loadWeather = () => updateWeather(false)

  async function updateOutfit(reuseRecent: boolean) {
    if (!accountResolved) return
    outfitRequest?.abort()
    outfitRequest = null
    outfitLoading.value = false
    outfitError.value = ''
    outfitErrorCode.value = ''
    const selected = location.value
    if (!selected) return

    const mode = period.value
    const day = kstDate()
    const cached = recentOutfits.get(mode)
    if (reuseRecent && cached?.day === day && cached.expiresAt > Date.now()) {
      outfit.value = cached.result
      return
    }
    recentOutfits.delete(mode)

    const controller = new AbortController()
    outfitRequest = controller
    outfitLoading.value = true
    try {
      const result = await getOutfit(selected, mode, preferences.value, controller.signal)
      if (outfitRequest !== controller) return
      outfit.value = result
      const forecastDay = mode === 'today' ? result.recommendation?.date : result.forecast_start_date
      if (forecastDay === day && day === kstDate()) {
        recentOutfits.set(mode, { day, expiresAt: Date.now() + recentOutfitMs, result })
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        outfitError.value = errorMessage(error)
        outfitErrorCode.value = error instanceof ApiError ? error.code : ''
      }
    } finally {
      if (outfitRequest === controller) {
        outfitRequest = null
        outfitLoading.value = false
      }
    }
  }

  const loadOutfit = () => updateOutfit(false)

  function reloadOutfit(reuseRecent = false) {
    if (!reuseRecent) recentOutfits.clear()
    outfit.value = null
    void updateOutfit(reuseRecent)
  }

  function selectLocation(value: Location) {
    selectedLocation.value = value
    save()
    reloadOutfit()
  }
  async function loadDefaultLocation(signal: AbortSignal) {
    if (location.value) return
    try {
      const district = await getDefaultLocation(signal)
      if (signal.aborted || selectedLocation.value) return
      defaultLocation.value = district
      reloadOutfit()
    } catch {
      // 기본 지역 조회에 실패하면 첫 화면에서 사용자가 직접 지역을 검색할 수 있다.
    }
  }
  function selectPeriod(value: Period) {
    if (period.value !== value) {
      period.value = value
      reloadOutfit(true)
    }
  }
  function applyPreferences(value: Preferences) {
    if (JSON.stringify(value) === JSON.stringify(preferences.value)) return
    preferences.value = { ...value }
    save()
    reloadOutfit()
  }
  const isPersonalized = computed(
    () =>
      preferences.value.cold_sensitivity !== 'normal' ||
      preferences.value.style !== 'default' ||
      preferences.value.activity !== 'daily' ||
      preferences.value.clothing_preference !== 'any' ||
      preferences.value.avoid_items.length > 0,
  )
  onBeforeUnmount(() => {
    weatherRequest?.controller.abort()
    outfitRequest?.abort()
  })
  function adoptAccount(account: Account | null) {
    accountResolved = true
    signedIn = !!account
    const next = account
      ? { location: account.profile.location, preferences: account.profile.preferences }
      : restore()
    selectedLocation.value = next.location
    preferences.value = {
      ...defaultPreferences(),
      ...next.preferences,
      avoid_items: [...(next.preferences.avoid_items || [])],
    }
    storageNotice.value = ''
    reloadOutfit()
  }
  return {
    location,
    usingDefaultLocation,
    preferences,
    period,
    weather,
    outfit,
    weatherLoading,
    outfitLoading,
    weatherError,
    outfitError,
    outfitErrorCode,
    storageNotice,
    isPersonalized,
    selectLocation,
    loadDefaultLocation,
    selectPeriod,
    applyPreferences,
    loadSelectedWeather,
    loadWeather,
    loadOutfit,
    adoptAccount,
  }
}
