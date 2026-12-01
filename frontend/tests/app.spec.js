import { test, expect } from '@playwright/test'
import {
  mockApi,
  seed,
  success,
  failure,
  location,
  defaultDistrict,
  outfit,
  weather,
  dayAt,
  weeklyOutfit,
  recommendation,
} from './fixtures.js'

test('블루종은 의류 종류로 처리하고 명시된 색상만 일러스트에 반영한다', async ({ page }) => {
  const day = outfit.recommendation
  await mockApi(page, {
    outfitData: {
      ...outfit,
      recommendation: {
        ...day,
        best: { ...day.best, outerwear: '블루종 네이비 재킷', top: '블루 셔츠' },
        worst: { ...day.worst, outerwear: '블루종 재킷' },
      },
    },
  })
  await page.goto('./')

  const best = page.locator('.outfit-comparison article').filter({ hasText: '베스트 옷차림' })
  const worst = page.locator('.outfit-comparison article').filter({ hasText: '워스트 옷차림' })
  await expect(best.getByText('블루종 네이비 재킷', { exact: true })).toBeVisible()
  await expect(best.locator('[data-garment="outerwear"] .garment-fill')).toHaveAttribute(
    'fill',
    '#303f5d',
  )
  await expect(worst.getByText('블루종 재킷', { exact: true })).toBeVisible()
  await expect(worst.locator('[data-garment="outerwear"] .garment-fill')).toHaveAttribute(
    'fill',
    '#bcb6a9',
  )
  await expect(best.getByText('블루 셔츠', { exact: true })).toBeVisible()
  await expect(best.locator('[data-garment="top"] .garment-fill')).toHaveAttribute(
    'fill',
    '#526f96',
  )
})

test('바탕색과 긴소매 원피스·코트를 반영하고 카드별 무늬를 구분한다', async ({ page }) => {
  const day = outfit.recommendation
  await mockApi(page, {
    outfitData: {
      ...outfit,
      recommendation: {
        ...day,
        best: {
          ...day.best,
          top: '검정 줄무늬가 있는 흰색 바탕 반팔 티셔츠',
          bottom: '베이지 긴바지',
          outerwear: null,
        },
        worst: {
          ...day.worst,
          outfit_type: 'one_piece',
          top: null,
          bottom: null,
          one_piece: '검정 체크 긴소매 원피스',
          outerwear: '버건디 코트',
        },
      },
    },
  })
  await page.goto('./')

  const best = page.locator('.outfit-comparison article').filter({ hasText: '베스트 옷차림' })
  const worst = page.locator('.outfit-comparison article').filter({ hasText: '워스트 옷차림' })
  const top = best.locator('[data-garment="top"]')
  const dress = worst.locator('[data-garment="one_piece"]')
  await expect(top).toHaveAttribute('data-shape', 'shortSleeve')
  await expect(top.locator('.garment-fill')).toHaveAttribute('fill', '#faf8f1')
  await expect(top.locator('pattern path')).toHaveAttribute('stroke', '#453d32')
  await expect(dress).toHaveAttribute('data-shape', 'longSleeveDress')
  await expect(dress.locator('.garment-fill')).toHaveAttribute('fill', '#2c2b29')
  await expect(worst.locator('[data-garment="outerwear"]')).toHaveAttribute('data-shape', 'coat')
  await expect(worst.locator('[data-garment="outerwear"] .garment-fill')).toHaveAttribute(
    'fill',
    '#834754',
  )
  await expect(best.locator('[data-garment="outerwear"]')).toHaveCount(0)
  await expect(worst.locator('[data-garment="top"], [data-garment="bottom"]')).toHaveCount(0)

  const stripeId = await top.locator('pattern[data-pattern="stripe"]').getAttribute('id')
  const checkId = await dress.locator('pattern[data-pattern="check"]').getAttribute('id')
  expect(stripeId).not.toBe(checkId)
  await expect(top.locator(`path[fill="url(#${stripeId})"]`)).toBeVisible()
  await expect(dress.locator(`path[fill="url(#${checkId})"]`)).toBeVisible()
  await expect(best.getByText('옷차림 예시 일러스트')).toBeVisible()
  await expect(best.getByText('검정 줄무늬가 있는 흰색 바탕 반팔 티셔츠')).toBeVisible()
})

test('첫 방문에는 서울특별시 중구의 날씨와 옷차림을 불러온다', async ({ page }) => {
  await mockApi(page)
  const searchRequests = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/v1/weather/locations')
      searchRequests.push(request.url())
  })
  const requestedDefault = page.waitForRequest('**/weather/default-location')
  const requestedWeather = page.waitForRequest('**/weather/today?**')
  const requestedOutfit = page.waitForRequest(`**/outfits/regions/${defaultDistrict.id}/today?**`)
  await page.goto('./')
  const url = new URL((await requestedWeather).url())
  expect(url.searchParams.get('latitude')).toBe(String(defaultDistrict.latitude))
  expect(url.searchParams.get('longitude')).toBe(String(defaultDistrict.longitude))
  await requestedOutfit
  await expect(page.locator('.toolbar-caption')).toHaveText('기본 지역 · 서울특별시 중구')
  await expect(page.getByRole('heading', { name: '베스트 옷차림' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '워스트 옷차림' })).toBeVisible()
  await requestedDefault
  expect(searchRequests).toEqual([])
  expect(await page.evaluate(() => localStorage.getItem('ondo.settings.v1'))).toBeNull()
})

test('비로그인 첫 방문의 날씨는 로그인 확인을 기다리지 않는다', async ({ page }) => {
  await mockApi(page)
  let finishSession
  const pendingSession = new Promise((resolve) => {
    finishSession = resolve
  })
  await page.route('**/users/me', async (route) => {
    await pendingSession
    return route.fulfill({ status: 401, json: failure('AUTH_REQUIRED', '로그인이 필요합니다.') })
  })
  const requestedOutfits = []
  page.on('request', (request) => {
    if (request.url().includes('/outfits/regions/')) requestedOutfits.push(request.url())
  })

  try {
    await page.goto('./')
    await expect(page.locator('.current-temperature')).toHaveText('17°')
    expect(requestedOutfits).toEqual([])
  } finally {
    finishSession()
  }
  await expect(page.getByRole('heading', { name: '베스트 옷차림' })).toBeVisible()
  expect(requestedOutfits).toHaveLength(1)
})

test('외부 글꼴이 지연되어도 기온을 먼저 표시한다', async ({ page }) => {
  await mockApi(page)
  let releaseFont
  const pendingFont = new Promise((resolve) => {
    releaseFont = resolve
  })
  await page.route('https://fonts.googleapis.com/**', async (route) => {
    await pendingFont
    return route.fulfill({ contentType: 'text/css', body: '' })
  })

  try {
    const fontRequested = page.waitForRequest('https://fonts.googleapis.com/**')
    await page.goto('./', { waitUntil: 'commit' })
    await fontRequested
    await expect(page.locator('.current-temperature')).toHaveText('17°')
  } finally {
    releaseFont()
  }
})

test('이전 예보와 실제 조회 시각을 표시하고 정상 갱신 후 안내를 숨긴다', async ({ page }) => {
  await mockApi(page)
  let stale = true
  await page.route('**/weather/today?**', (route) =>
    route.fulfill({ json: success({ ...weather, is_stale: stale }) }),
  )
  await page.goto('./')
  const notice = page.getByText('10:00에 조회한 이전 예보를 표시하고 있어요.')
  await expect(notice).toBeVisible()
  await expect(page.locator('.current-temperature')).toHaveText('17°')

  stale = false
  await page.getByRole('button', { name: '날씨 다시 불러오기' }).click()
  await expect(page.locator('.current-temperature')).toHaveText('17°')
  await expect(notice).not.toBeVisible()
})

test('기본 지역 조회에 실패해도 지역을 직접 선택할 수 있다', async ({ page }) => {
  await mockApi(page)
  await page.route('**/weather/default-location', (route) =>
    route.fulfill({ status: 503, json: failure('WEATHER_UNAVAILABLE', '기본 지역 조회 오류') }),
  )
  const requests = []
  page.on('request', (req) => {
    if (req.url().includes('/outfits/') || req.url().includes('/weather/today?'))
      requests.push(req.url())
  })
  await page.goto('./')
  await expect(page.getByRole('heading', { name: /날씨를 알면/ })).toBeVisible()
  await page.getByRole('button', { name: '우리 동네 찾아보기' }).click()
  await expect(page.getByRole('searchbox', { name: '지역명' })).toBeFocused()
  expect(requests).toEqual([])
  await page.getByRole('searchbox', { name: '지역명' }).fill('서울')
  await page.getByRole('button', { name: /서울 서울특별시/ }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(page.locator('.current-temperature')).toHaveText('17°')
})

test('지역 검색·선택으로 실제 계약의 날씨와 추천을 함께 표시한다', async ({ page }) => {
  await mockApi(page)
  await page.goto('./')
  await page.getByRole('button', { name: '서울특별시 중구', exact: true }).click()
  await page.getByRole('searchbox', { name: '지역명' }).fill('서울')
  await page.getByRole('button', { name: /서울 서울특별시/ }).click()
  await expect(page.locator('.current-temperature')).toHaveText('17°')
  const best = page.locator('.outfit-comparison article').filter({ hasText: '베스트 옷차림' })
  const worst = page.locator('.outfit-comparison article').filter({ hasText: '워스트 옷차림' })
  await expect(best.getByText('부드러운 코튼 셔츠', { exact: true })).toBeVisible()
  await expect(worst.getByText('얇은 반팔 티셔츠', { exact: true })).toBeVisible()
  await expect(page.locator('.weather-metrics')).toContainText('0%')
  await expect(page.locator('.weather-metrics')).toContainText('52%')
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('ondo.settings.v1')))
  expect(saved.location.id).toBe(location.id)
  await page.reload()
  await expect(page.getByText('부드러운 코튼 셔츠', { exact: true })).toBeVisible()
})

test('베스트·워스트 일러스트에 각 의류의 색상, 형태, 무늬를 적용한다', async ({
  page,
}, testInfo) => {
  await seed(page)
  const day = outfit.recommendation
  await mockApi(page, {
    outfitData: {
      ...outfit,
      recommendation: {
        ...day,
        best: {
          ...day.best,
          top: '네이비 줄무늬 반팔 티셔츠',
          bottom: '베이지 긴바지',
          outerwear: null,
        },
        worst: {
          ...day.worst,
          top: '화이트 체크 긴팔 티셔츠',
          bottom: '회색 반바지',
          outerwear: '기능성 겉옷',
        },
      },
    },
  })
  await page.goto('./')

  const cards = page.locator('.outfit-comparison article')
  const best = cards.nth(0)
  const worst = cards.nth(1)
  const bestTop = best.locator('[data-garment="top"]')
  const worstTop = worst.locator('[data-garment="top"]')
  await expect(best.getByText('옷차림 예시 일러스트')).toBeVisible()
  await expect(best.getByText('네이비 줄무늬 반팔 티셔츠')).toBeVisible()
  await expect(bestTop).toHaveAttribute('data-shape', 'shortSleeve')
  await expect(bestTop).toHaveAttribute('data-pattern', 'stripe')
  await expect(bestTop.locator('.garment-fill')).toHaveAttribute('fill', '#303f5d')
  await expect(best.locator('[data-garment="bottom"]')).toHaveAttribute('data-shape', 'pants')
  await expect(best.locator('[data-garment="bottom"] .garment-fill')).toHaveAttribute(
    'fill',
    '#ddc7a0',
  )
  await expect(best.locator('[data-garment="outerwear"]')).toHaveCount(0)

  await expect(worst.getByText('기능성 겉옷')).toBeVisible()
  await expect(worstTop).toHaveAttribute('data-shape', 'longSleeve')
  await expect(worstTop).toHaveAttribute('data-pattern', 'check')
  await expect(worstTop.locator('.garment-fill')).toHaveAttribute('fill', '#faf8f1')
  await expect(worst.locator('[data-garment="bottom"]')).toHaveAttribute('data-shape', 'shorts')
  await expect(worst.locator('[data-garment="outerwear"]')).toHaveAttribute('data-shape', 'jacket')
  await expect(worst.locator('[data-garment="outerwear"] .garment-fill')).toHaveAttribute(
    'fill',
    '#bcb6a9',
  )
  expect(await bestTop.locator('pattern').getAttribute('id')).not.toBe(
    await worstTop.locator('pattern').getAttribute('id'),
  )
  await page
    .locator('.outfit-comparison')
    .screenshot({ path: testInfo.outputPath('comparison.png') })
})

test('옷 추천이 느려도 날씨를 먼저 제공하고 같은 요청을 중복 전송하지 않는다', async ({ page }) => {
  await seed(page)
  await mockApi(page)
  let finish
  const wait = new Promise((resolve) => {
    finish = resolve
  })
  let calls = 0
  await page.route('**/outfits/regions/**', async (route) => {
    calls++
    await wait
    await route.fulfill({ json: success(outfit) }).catch(() => {})
  })
  await page.goto('./')
  await expect(page.locator('.current-temperature')).toHaveText('17°')
  await expect(page.getByRole('heading', { name: '오늘의 한 벌을 고르고 있어요.' })).toBeVisible()
  expect(calls).toBe(1)
  finish()
  await expect(page.getByText('부드러운 코튼 셔츠', { exact: true })).toBeVisible()
})

test('주간 미준비 응답은 장애 대신 준비 안내를 표시하고 날씨는 유지한다', async ({ page }) => {
  await seed(page)
  await mockApi(page, { weeklyReady: false })
  await page.goto('./')
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: '일주일의 옷장을 준비하고 있어요.' }),
  ).toBeVisible()
  const retry = page.getByRole('button', { name: '준비 상태 다시 확인' })
  await expect(retry).toBeVisible()
  await expect(page.locator('.day-button')).toHaveCount(7)
  await expect(page.locator('.current-temperature')).toHaveText('19°')

  await page.route('**/outfits/regions/**/weekly?**', (route) =>
    route.fulfill({ json: success(weeklyOutfit) }),
  )
  const retried = page.waitForRequest('**/outfits/regions/**/weekly?**')
  await retry.click()
  await retried
  await expect(page.getByRole('heading', { name: '베스트 옷차림' })).toBeVisible()
})

test('같은 지역과 취향으로 기간을 오가면 오늘과 일주일 추천을 한 번씩 조회한다', async ({
  page,
}) => {
  await seed(page)
  await mockApi(page)
  await page.clock.setFixedTime(new Date(`${dayAt()}T12:00:00+09:00`))
  const calls = []
  await page.route('**/outfits/regions/**', (route) => {
    const kind = new URL(route.request().url()).pathname.split('/').pop()
    calls.push(kind)
    return route.fulfill({ json: success(kind === 'today' ? outfit : weeklyOutfit) })
  })
  await page.goto('./')
  const best = page.getByRole('heading', { name: '베스트 옷차림' })
  await expect(best).toBeVisible()

  for (const label of ['일주일', '오늘', '일주일', '오늘']) {
    await page.getByRole('button', { name: label, exact: true }).click()
    await expect(best).toBeVisible()
  }
  expect(calls).toEqual(['today', 'weekly'])

  await page.clock.setFixedTime(new Date(`${dayAt()}T12:01:01+09:00`))
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await expect(best).toBeVisible()
  expect(calls).toEqual(['today', 'weekly', 'weekly'])
})

test('한국 날짜가 바뀌면 60초 이내에도 이전 추천을 다시 조회한다', async ({ page }) => {
  await seed(page)
  await mockApi(page)
  await page.clock.setFixedTime(new Date(`${dayAt()}T23:59:50+09:00`))
  await page.goto('./')
  await expect(page.getByRole('heading', { name: '베스트 옷차림' })).toBeVisible()
  const weekly = page.waitForResponse('**/outfits/regions/**/weekly?**')
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await weekly
  await page.clock.setFixedTime(new Date(`${dayAt(1)}T00:00:10+09:00`))
  const newDay = page.waitForRequest('**/outfits/regions/**/today?**')
  await page.getByRole('button', { name: '오늘', exact: true }).click()
  await newDay
})

test('기간을 오갈 때 최근 날씨를 재사용하고 수동 갱신은 새 응답을 표시한다', async ({ page }) => {
  await seed(page)
  await mockApi(page)
  const noon = new Date(`${dayAt()}T12:00:00+09:00`)
  await page.clock.setFixedTime(noon)
  let todayRequests = 0
  let releaseRefresh
  const pendingRefresh = new Promise((resolve) => {
    releaseRefresh = resolve
  })
  await page.route('**/weather/today?**', async (route) => {
    const requestNumber = ++todayRequests
    if (requestNumber === 2) await pendingRefresh
    const current = { ...weather.current, temperature_c: 16 + requestNumber }
    return route.fulfill({ json: success({ ...weather, current }) })
  })

  await page.goto('./')
  const temperature = page.locator('.current-temperature')
  await expect(temperature).toHaveText('17°')
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await expect(page.locator('.day-button')).toHaveCount(7)
  await page.getByRole('button', { name: '오늘', exact: true }).click()
  await expect(temperature).toHaveText('17°')
  expect(todayRequests).toBe(1)

  try {
    await page.getByRole('button', { name: '날씨 다시 불러오기' }).click()
    await expect.poll(() => todayRequests).toBe(2)
    await expect(page.locator('.weather-panel')).toHaveAttribute('aria-busy', 'true')
    await expect(temperature).toHaveText('17°')
  } finally {
    releaseRefresh()
  }
  await expect(temperature).toHaveText('18°')

  await page.clock.setFixedTime(new Date(noon.getTime() + 61_000))
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await page.getByRole('button', { name: '오늘', exact: true }).click()
  await expect(temperature).toHaveText('19°')
  expect(todayRequests).toBe(3)
})

test('주간 날짜별 추천과 원피스·준비 의류를 표시한다', async ({ page }) => {
  await seed(page)
  await mockApi(page)
  await page.goto('./')
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await expect(page.locator('.day-button')).toHaveCount(7)
  await page.locator('.day-button').nth(2).click()
  await expect(page.locator('.day-button').nth(2)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { name: '이번 주, 옷장에 준비해요.' })).toBeVisible()
  await expect(page.locator('.wardrobe-panel')).toContainText('코튼 셔츠')
  await expect(page.locator('.recommendation-region')).toContainText('서울특별시 중구')
  await expect(page.locator('#outfit-title')).toContainText(`${Number(dayAt(2).slice(8))}일`)
})

test('주간 최신 날씨에 장애가 있어도 저장된 날짜별 추천은 조회한다', async ({ page }) => {
  await seed(page)
  await mockApi(page)
  await page.route('**/weather/weekly?**', (route) =>
    route.fulfill({ status: 503, json: failure('WEATHER_UNAVAILABLE', '날씨 연결 실패') }),
  )
  await page.goto('./')
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await expect(page.getByRole('heading', { name: '날씨를 불러오지 못했어요' })).toBeVisible()
  await expect(page.locator('.day-button')).toHaveCount(7)
  await page.locator('.day-button').nth(2).click()
  await expect(page.getByText('부드러운 코튼 셔츠', { exact: true })).toBeVisible()
  await expect(page.locator('.day-button').nth(2)).toHaveAttribute('aria-pressed', 'true')
})

test('이전 배치의 주간 추천은 배열 순서가 아니라 날짜로 연결한다', async ({ page }) => {
  await seed(page)
  await mockApi(page)
  const older = {
    ...weeklyOutfit,
    forecast_start_date: dayAt(-1),
    daily: Array.from({ length: 7 }, (_, i) => {
      const day = recommendation(i - 1)
      return {
        ...day,
        best: {
          ...day.best,
          top: i === 0 ? '어제의 셔츠' : i === 1 ? '오늘의 흰색 셔츠' : '다른 날의 네이비 셔츠',
          bottom: i === 1 ? '베이지 긴바지' : '검정 치마',
        },
        worst: {
          ...day.worst,
          top: i === 1 ? '오늘 피할 반팔' : '다른 날에 피할 반팔',
          bottom: i === 1 ? '회색 반바지' : '네이비 긴바지',
        },
      }
    }),
  }
  await page.route('**/outfits/regions/**/weekly?**', (route) =>
    route.fulfill({ json: success(older) }),
  )
  await page.goto('./')
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  const bestTop = page.locator('.outfit-card:not(.avoid-card) [data-garment="top"]')
  await expect(page.getByText('오늘의 흰색 셔츠', { exact: true })).toBeVisible()
  await expect(bestTop.locator('.garment-fill')).toHaveAttribute('fill', '#faf8f1')
  await expect(page.getByText('오늘 피할 반팔', { exact: true })).toBeVisible()
  const bottoms = page.locator('.outfit-comparison [data-garment="bottom"]')
  await expect(bottoms.nth(0)).toHaveAttribute('data-shape', 'pants')
  await expect(bottoms.nth(1)).toHaveAttribute('data-shape', 'shorts')
  await expect(page.getByText('어제의 셔츠', { exact: true })).not.toBeVisible()
  await expect(page.locator('.inline-notice')).toContainText('예보 기준 추천')
  await page.locator('.day-button').nth(1).click()
  await expect(page.getByText('다른 날의 네이비 셔츠', { exact: true })).toBeVisible()
  await expect(bestTop.locator('.garment-fill')).toHaveAttribute('fill', '#303f5d')
  await expect(page.getByText('다른 날에 피할 반팔', { exact: true })).toBeVisible()
  await expect(bottoms.nth(0)).toHaveAttribute('data-shape', 'skirt')
  await expect(bottoms.nth(1)).toHaveAttribute('data-shape', 'pants')
  await expect(page.getByText('오늘 피할 반팔', { exact: true })).toHaveCount(0)
  await page.locator('.day-button').last().click()
  await expect(page.getByRole('heading', { name: '선택한 날짜의 추천이 없어요.' })).toBeVisible()
})

test('개인 취향은 적용할 때 한 번만 요청에 전달하고 날씨는 재조회하지 않는다', async ({ page }) => {
  await seed(page)
  await mockApi(page)
  await page.route('**/outfits/regions/**/today?**', (route) => {
    const url = new URL(route.request().url())
    const personalized = url.searchParams.get('style') === 'formal'
    const day = outfit.recommendation
    return route.fulfill({
      json: success(
        personalized
          ? {
              ...outfit,
              recommendation: {
                ...day,
                best: { ...day.best, top: '단정한 흰색 옥스퍼드 셔츠' },
                worst: { ...day.worst, top: '피할 민소매 티셔츠' },
              },
            }
          : outfit,
      ),
    })
  })
  const calls = []
  page.on('request', (req) => {
    if (req.url().includes('/api/')) calls.push(req.url())
  })
  await page.goto('./')
  await expect(page.getByText('부드러운 코튼 셔츠', { exact: true })).toBeVisible()
  const tops = page.locator('.outfit-comparison [data-garment="top"]')
  await expect(tops.nth(0).locator('.garment-fill')).toHaveAttribute('fill', '#bcb6a9')
  await expect(tops.nth(1)).toHaveAttribute('data-shape', 'shortSleeve')
  await page.getByRole('button', { name: '내 취향 설정' }).click()
  await page.getByRole('radio', { name: '추위를 타요' }).check()
  await page.getByRole('radio', { name: '단정하게' }).check()
  expect(calls.filter((url) => url.includes('/outfits/'))).toHaveLength(1)
  await page.getByRole('button', { name: '내 취향 반영하기' }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(page.locator('.small-label')).toContainText('취향을 더한 추천')
  await expect(page.getByText('단정한 흰색 옥스퍼드 셔츠', { exact: true })).toBeVisible()
  await expect(page.getByText('피할 민소매 티셔츠', { exact: true })).toBeVisible()
  await expect(tops.nth(0).locator('.garment-fill')).toHaveAttribute('fill', '#faf8f1')
  await expect(tops.nth(1)).toHaveAttribute('data-shape', 'sleeveless')
  await expect(page.getByText('부드러운 코튼 셔츠', { exact: true })).toHaveCount(0)
  await expect(page.getByText('얇은 반팔 티셔츠', { exact: true })).toHaveCount(0)
  expect(calls.filter((url) => url.includes('/weather/'))).toHaveLength(1)
  expect(calls.filter((url) => url.includes('/outfits/'))).toHaveLength(2)
  const request = new URL(calls.filter((url) => url.includes('/outfits/')).at(-1))
  expect(request.searchParams.get('cold_sensitivity')).toBe('cold')
  expect(request.searchParams.get('style')).toBe('formal')
  expect(request.searchParams.get('activity')).toBe('daily')
})

test('추천 오류를 숨기지 않으며 명시적으로 재시도할 수 있다', async ({ page }) => {
  await seed(page)
  await mockApi(page, { outfitStatus: 503 })
  await page.goto('./')
  await expect(page.getByRole('heading', { name: '추천을 잠시 불러오지 못했어요.' })).toBeVisible()
  await expect(page.locator('.current-temperature')).toHaveText('17°')
  await page.route('**/outfits/regions/**', (route) => route.fulfill({ json: success(outfit) }))
  await page.getByRole('button', { name: '추천 다시 불러오기' }).click()
  await expect(page.getByText('부드러운 코튼 셔츠', { exact: true })).toBeVisible()
})

test('원피스의 null 상하의와 누락된 날씨를 올바르게 표시한다', async ({ page }) => {
  await seed(page)
  await mockApi(page, {
    outfitData: {
      ...outfit,
      recommendation: {
        ...outfit.recommendation,
        best: {
          ...outfit.recommendation.best,
          outfit_type: 'one_piece',
          top: null,
          bottom: null,
          one_piece: '검정 원피스',
          outerwear: null,
        },
      },
    },
  })
  await page.route('**/weather/today?**', (route) =>
    route.fulfill({
      json: success({
        ...weather,
        current: {
          ...weather.current,
          humidity_percent: null,
          wind_speed_m_s: null,
          apparent_temperature_c: null,
        },
        today: { ...weather.today, precipitation_probability_max_percent: null },
      }),
    }),
  )
  await page.goto('./')
  await expect(page.getByText('검정 원피스', { exact: true })).toBeVisible()
  const best = page.locator('.outfit-comparison article').filter({ hasText: '베스트 옷차림' })
  const worst = page.locator('.outfit-comparison article').filter({ hasText: '워스트 옷차림' })
  await expect(best.locator('.outfit-illustration [data-garment]')).toHaveCount(1)
  await expect(best.locator('[data-garment="one_piece"]')).toHaveAttribute('data-shape', 'dress')
  await expect(best.locator('[data-garment="one_piece"] .garment-fill')).toHaveAttribute(
    'fill',
    '#2c2b29',
  )
  const clothingLabels = ['상의', '하의', '원피스', '신발', '준비물']
  await expect(best.locator('.clothing-list dt')).toHaveText(clothingLabels)
  await expect(worst.locator('.clothing-list dt')).toHaveText(clothingLabels)
  await expect(best.locator('.clothing-list dd').first()).toHaveText('없음')
  await expect(worst.locator('.clothing-list dd').nth(2)).toHaveText('없음')
  await expect(page.locator('.weather-metrics')).not.toContainText('null')
  await expect(page.locator('.weather-metrics')).toContainText('정보 없음')
  await expect(page.locator('.feels-like')).toHaveText('체감 —')
})

test('검색 결과가 없거나 조회에 실패하면 다시 검색할 수 있다', async ({ page }) => {
  await mockApi(page)
  await page.goto('./')
  await page.getByRole('button', { name: '서울특별시 중구', exact: true }).click()
  await page.getByRole('searchbox', { name: '지역명' }).fill('없는동네')
  await expect(page.getByText('검색 결과가 없어요.', { exact: false })).toBeVisible()
  await page.route('**/weather/locations?**', (route) =>
    route.fulfill({
      status: 503,
      json: failure('WEATHER_UNAVAILABLE', '지역 검색을 잠시 사용할 수 없습니다.'),
    }),
  )
  await page.getByRole('searchbox', { name: '지역명' }).fill('부산')
  await expect(page.getByRole('button', { name: '다시 검색' })).toBeVisible()
})

test('손상된 저장값이 있어도 기본 지역을 불러온다', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ondo.settings.v1', '{broken-json'))
  await mockApi(page)
  await page.goto('./')
  await expect(page.getByRole('button', { name: '서울특별시 중구', exact: true })).toBeVisible()
})

test('지역을 바꾸면 이전 지역의 늦은 응답이 날씨와 추천을 덮어쓰지 않는다', async ({ page }) => {
  await seed(page)
  await mockApi(page)
  let release
  const delayed = new Promise((resolve) => {
    release = resolve
  })
  await page.route('**/weather/today?**', async (route) => {
    const latitude = new URL(route.request().url()).searchParams.get('latitude')
    const old = latitude === String(location.latitude)
    if (old) await delayed
    const current = { ...weather.current, temperature_c: old ? 17 : 21 }
    await route.fulfill({ json: success({ ...weather, current }) }).catch(() => {})
  })
  await page.route('**/outfits/regions/**', async (route) => {
    const old = route.request().url().includes(String(location.id))
    if (old) await delayed
    const result = old
      ? outfit
      : {
          ...outfit,
          region: { ...outfit.region, name: '부산광역시 중구' },
          recommendation: {
            ...outfit.recommendation,
            best: { ...outfit.recommendation.best, top: '부산의 셔츠' },
          },
        }
    await route.fulfill({ json: success(result) }).catch(() => {})
  })
  await page.goto('./')
  await page.getByRole('button', { name: '서울', exact: true }).click()
  await page.getByRole('searchbox', { name: '지역명' }).fill('부산')
  await page.getByRole('button', { name: /부산 부산광역시/ }).click()
  await expect(page.getByText('부산의 셔츠', { exact: true })).toBeVisible()
  await expect(page.locator('.current-temperature')).toHaveText('21°')
  release()
  await expect(page.locator('.weather-location')).toContainText('부산')
  await expect(page.locator('.current-temperature')).toHaveText('21°')
  await expect(page.locator('.recommendation-region')).toContainText('부산광역시 중구')
  await expect(page.getByText('부드러운 코튼 셔츠', { exact: true })).not.toBeVisible()
})

test('화면 넘침과 브라우저 오류 없이 데스크톱·모바일에서 사용한다', async ({ page }, testInfo) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await seed(page)
  const longReason = '바람이 강한 시간에는 체감온도가 크게 낮아질 수 있어요. '.repeat(4).trim()
  await mockApi(page, {
    outfitData: {
      ...outfit,
      recommendation: {
        ...outfit.recommendation,
        avoid_reasons: [longReason],
      },
    },
  })
  await page.goto('./')
  await expect(page.getByText('부드러운 코튼 셔츠', { exact: true })).toBeVisible()
  const cards = page.locator('.outfit-comparison article')
  await expect(cards).toHaveCount(2)
  const [best, worst] = await cards.evaluateAll((elements) =>
    elements.map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }),
  )
  if (testInfo.project.name === 'desktop') {
    expect(worst.x).toBeGreaterThan(best.x + best.width)
    expect(worst.y).toBe(best.y)
  } else {
    expect(worst.x).toBe(best.x)
    expect(worst.y).toBeGreaterThan(best.y + best.height)
  }
  const reasonToggle = page.getByLabel('워스트 옷차림 이유 자세히 보기')
  const preview = cards.nth(1).locator('.outfit-reasons > p')
  await expect(preview).toContainText(/^바람이 강한 시간.*…$/)
  await expect(page.getByText(longReason, { exact: true })).not.toBeVisible()
  await reasonToggle.focus()
  await expect(reasonToggle).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText(longReason, { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.keyboard.press('Space')
  await expect(page.getByText(longReason, { exact: true })).not.toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('today.png'), fullPage: true })
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await expect(page.locator('.day-button')).toHaveCount(7)
  await expect(cards.nth(1)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({ path: testInfo.outputPath('weekly.png'), fullPage: true })
  expect(errors).toEqual([])
})
