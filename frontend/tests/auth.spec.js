import { test, expect } from '@playwright/test'
import {
  mockApi,
  success,
  failure,
  preferences,
  location,
  busan,
  seed,
  weather,
  weeklyOutfit,
} from './fixtures.js'

const password = 'test-password-123'
const user = {
  id: '01a83ce4-6d0b-4fcb-800e-bc9bf0ee59b1',
  name: '온도친구',
  email: 'user@example.com',
}

async function mockAccount(page, { signedIn = false, profileReady = false, isAdmin = false } = {}) {
  await mockApi(page)
  const state = {
    signedIn,
    failSave: false,
    expired: false,
    calls: [],
    current: {
      user,
      is_admin: isAdmin,
      profile: {
        location: profileReady ? location : null,
        preferences: { ...preferences, avoid_items: [] },
      },
    },
  }
  await page.route('**/api/v1/users/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const values = request.method() === 'GET' ? null : request.postDataJSON()
    state.calls.push({ path, method: request.method(), values, headers: request.headers() })
    if (path.endsWith('/auth/login') || path.endsWith('/auth/register')) {
      if (values.password !== password)
        return route.fulfill({
          status: 401,
          json: failure('AUTH_INVALID_CREDENTIALS', '이메일 또는 비밀번호를 확인해 주세요.'),
        })
      state.signedIn = true
      state.expired = false
      if (values.name) state.current.user = { ...user, name: values.name }
      return route.fulfill({
        status: path.endsWith('/register') ? 201 : 200,
        headers: {
          'Set-Cookie': 'ondo_session=browser-test-session; HttpOnly; SameSite=Lax; Path=/api/v1',
        },
        json: success(state.current),
      })
    }
    if (path.endsWith('/auth/logout')) {
      state.signedIn = false
      return route.fulfill({
        headers: { 'Set-Cookie': 'ondo_session=; Max-Age=0; Path=/api/v1' },
        json: success({ logged_out: true }),
      })
    }
    if (state.expired)
      return route.fulfill({
        status: 401,
        json: failure('AUTH_SESSION_EXPIRED', '세션이 만료되었습니다. 다시 로그인해 주세요.'),
      })
    if (!state.signedIn)
      return route.fulfill({
        status: 401,
        json: failure('AUTH_REQUIRED', '로그인이 필요합니다. 다시 로그인해 주세요.'),
      })
    if (path.endsWith('/me/profile')) {
      if (state.failSave)
        return route.fulfill({
          status: 500,
          json: failure('COMMON_INTERNAL_ERROR', '저장에 실패했어요. 다시 시도해 주세요.'),
        })
      state.current = {
        ...state.current,
        user: { ...state.current.user, name: values.name },
        profile: {
          location:
            values.location_id === location.id
              ? location
              : values.location_id === busan.id
                ? busan
                : null,
          preferences: values.preferences,
        },
      }
    }
    return route.fulfill({ json: success(state.current) })
  })
  return state
}

test('저장된 로그인 세션은 프로필 지역으로만 날씨를 요청한다', async ({ page }) => {
  await seed(page, busan)
  await page.addInitScript(() => localStorage.setItem('ondo.signed-in.v1', '1'))
  const state = await mockAccount(page, { signedIn: true, profileReady: true })
  let finishSession
  const pendingSession = new Promise((resolve) => {
    finishSession = resolve
  })
  await page.route('**/users/me', async (route) => {
    await pendingSession
    return route.fulfill({ json: success(state.current) })
  })
  const latitudes = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith('/weather/today')) latitudes.push(url.searchParams.get('latitude'))
  })

  try {
    await page.goto('./')
    await expect(page.getByRole('button', { name: '부산', exact: true })).toBeVisible()
    expect(latitudes).toEqual([])
  } finally {
    finishSession()
  }
  await expect(page.locator('.current-temperature')).toHaveText('17°')
  expect(latitudes).toEqual([String(location.latitude)])
})

test('프로필에서 돌아올 때 조회 중인 같은 날씨 요청을 다시 보내지 않는다', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ondo.signed-in.v1', '1'))
  await mockAccount(page, { signedIn: true, profileReady: true })
  let releaseWeather
  const pendingWeather = new Promise((resolve) => {
    releaseWeather = resolve
  })
  let requests = 0
  await page.route('**/weather/today?**', async (route) => {
    requests++
    await pendingWeather
    await route.fulfill({ json: success(weather) }).catch(() => {})
  })

  try {
    await page.goto('./')
    await expect.poll(() => requests).toBe(1)
    await page.getByRole('button', { name: '온도친구 님' }).click()
    await expect(page.getByRole('heading', { name: '나의 추천 프로필' })).toBeVisible()
    await page.getByRole('button', { name: '추천으로 돌아가기' }).click()
    await expect(page.locator('.weather-panel')).toHaveAttribute('aria-busy', 'true')
  } finally {
    releaseWeather()
  }
  await expect(page.locator('.current-temperature')).toHaveText('17°')
  expect(requests).toBe(1)
})

test('관리자 운영 현황을 표시하고 새로고침 시 서버 권한을 다시 확인한다', async ({ page }) => {
  await mockAccount(page, { signedIn: true, profileReady: true, isAdmin: true })
  let status = 200
  let weeklyBatch = {
    run_date: '2026-11-27',
    status: 'running',
    pending: 2,
    completed: 9,
    failed: 1,
  }
  let history = [
    { batch: weeklyBatch, started_at: '2026-11-26T16:30:00Z', finished_at: null },
    {
      batch: {
        run_date: '2026-11-26',
        status: 'partial_failure',
        pending: 0,
        completed: 7,
        failed: 2,
      },
      started_at: '2026-11-25T16:00:00Z',
      finished_at: '2026-11-25T16:20:00Z',
    },
  ]
  await page.route('**/api/v1/admin/overview', (route) =>
    route.fulfill({
      status,
      json:
        status === 200
          ? success({
              registered_accounts: 12,
              feedback: { reported: 3, draft: 1, approved: 4, rejected: 0 },
              weekly_batch: weeklyBatch,
              weekly_batch_history: history,
            })
          : failure('AUTH_FORBIDDEN', '이 요청을 처리할 권한이 없습니다.'),
    }),
  )
  await page.goto('./')
  await page.getByRole('button', { name: '관리자 페이지', exact: true }).click()
  await expect(page).toHaveURL(/#admin$/)
  await expect(page.getByRole('heading', { name: '관리자 페이지', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '가입 계정' })).toBeVisible()
  await expect(page.getByText('12개', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '추천 피드백' })).toBeVisible()
  await expect(page.getByText('3건', { exact: true })).toBeVisible()
  const summary = page.getByRole('region', { name: '최근 주간 배치', exact: true })
  await expect(summary.getByText('진행 중', { exact: true })).toBeVisible()
  await expect(summary.getByText('9건', { exact: true })).toBeVisible()
  const entries = page
    .getByRole('region', { name: '최근 7개 주간 배치 실행 기록' })
    .getByRole('listitem')
  await expect(entries).toHaveCount(2)
  await expect(entries.nth(0)).toContainText('진행 중')
  await expect(entries.nth(0)).toContainText('01:30')
  await expect(entries.nth(0)).toContainText('—')
  await expect(entries.nth(1)).toContainText('일부 실패')
  await expect(entries.nth(1)).toContainText('01:20')
  await expect(entries.nth(1)).toContainText('2건')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  weeklyBatch = null
  history = []
  await page.getByRole('button', { name: '새로고침' }).click()
  await expect(page.getByText('주간 배치 실행 기록이 없습니다.')).toBeVisible()
  await expect(entries).toHaveCount(0)
  status = 403
  await page.getByRole('button', { name: '새로고침' }).click()
  await expect(page.getByRole('heading', { name: '관리자 페이지 접근 제한' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '가입 계정' })).toHaveCount(0)
})

test('관리자 화면에서 오늘과 주간 추천으로 바로 이동한다', async ({ page }) => {
  await mockAccount(page, { signedIn: true, profileReady: true, isAdmin: true })
  await page.route('**/api/v1/admin/overview', (route) =>
    route.fulfill({
      json: success({
        registered_accounts: 1,
        feedback: { reported: 0, draft: 0, approved: 0, rejected: 0 },
        weekly_batch: null,
        weekly_batch_history: [],
      }),
    }),
  )
  await page.goto('./')
  const admin = page.getByRole('button', { name: '관리자 페이지', exact: true })
  const categories = page.getByRole('navigation', { name: '추천 카테고리' })

  await admin.click()
  await expect(page.getByRole('heading', { name: '관리자 페이지', exact: true })).toBeVisible()
  await categories.getByRole('button', { name: '일주일 미리보기', exact: true }).click()
  await expect(page).toHaveURL(/#main-content$/)
  await expect(page.getByRole('heading', { name: /일주일을 가볍게 준비해요/ })).toBeVisible()
  await expect(page.getByRole('button', { name: '일주일', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  await admin.click()
  await categories.getByRole('button', { name: '오늘의 옷차림', exact: true }).click()
  await expect(page).toHaveURL(/#main-content$/)
  await expect(page.getByRole('heading', { name: /오늘, 뭐 입지/ })).toBeVisible()
  await expect(page.getByRole('button', { name: '오늘', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

for (const signedIn of [true, false]) {
  test(`${signedIn ? '일반 사용자' : '비로그인 사용자'}의 관리자 메뉴와 직접 접근을 제한한다`, async ({
    page,
  }) => {
    await mockAccount(page, { signedIn, profileReady: true })
    await page.route('**/api/v1/admin/overview', (route) =>
      route.fulfill({
        status: signedIn ? 403 : 401,
        json: signedIn
          ? failure('AUTH_FORBIDDEN', '이 요청을 처리할 권한이 없습니다.')
          : failure('AUTH_REQUIRED', '로그인이 필요합니다.'),
      }),
    )
    const session = page.waitForResponse('**/api/v1/users/me')
    await page.goto('./')
    await session
    await expect(page.getByRole('button', { name: '관리자 페이지', exact: true })).toHaveCount(0)
    await page.goto('./#admin')
    await expect(page.getByRole('heading', { name: '관리자 페이지 접근 제한' })).toBeVisible()
    await page
      .getByRole('navigation', { name: '추천 카테고리' })
      .getByRole('button', { name: '일주일 미리보기', exact: true })
      .click()
    await expect(page.getByRole('heading', { name: /일주일을 가볍게 준비해요/ })).toBeVisible()
  })
}

test('입력 이벤트 없이 채워진 로그인 정보를 화면 값 그대로 전송한다', async ({ page }) => {
  await mockAccount(page, { profileReady: true })
  await page.goto('./#login')
  // 자동완성이 입력 이벤트 없이 값을 채운 뒤 화면이 갱신되는 상황을 재현합니다.
  await page.getByRole('textbox', { name: '이메일', exact: true }).evaluate((field, value) => {
    field.value = value
  }, user.email)
  await page.getByLabel('비밀번호', { exact: true }).evaluate((field, value) => {
    field.value = value
  }, password)
  await page.getByRole('button', { name: '비밀번호 표시', exact: true }).click()
  const request = page.waitForRequest('**/api/v1/users/auth/login')
  await page.getByRole('button', { name: '로그인하기', exact: true }).click()
  expect((await request).postDataJSON()).toEqual({ email: user.email, password })
  await expect(page).not.toHaveURL(/#login$/)
})

async function openSignup(page) {
  await page.goto('./#signup')
  await page.getByRole('textbox', { name: '닉네임', exact: true }).fill('온도친구')
  await page.getByRole('textbox', { name: '이메일', exact: true }).fill(user.email)
  await page.getByLabel('비밀번호', { exact: true }).fill(password)
  await page.getByLabel('비밀번호 확인', { exact: true }).fill(password)
}

test('회원가입 비밀번호가 다르면 전송 전에 안내한다', async ({ page }, testInfo) => {
  const state = await mockAccount(page)
  await openSignup(page)
  await page.getByLabel('비밀번호 확인', { exact: true }).fill('different-password')
  await page.getByRole('button', { name: '가입하고 취향 설정하기' }).click()
  await expect(page.getByRole('alert')).toContainText('비밀번호가 서로 달라요')
  expect(state.calls.filter((call) => call.method === 'POST')).toHaveLength(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({ path: testInfo.outputPath('signup.png'), fullPage: true })
})

test('회원가입 후 지역과 추가 취향을 저장하고 추천 요청에 반영한다', async ({ page }, testInfo) => {
  const state = await mockAccount(page)
  const outfits = []
  page.on('request', (request) => {
    if (request.url().includes('/outfits/')) outfits.push(new URL(request.url()))
  })
  await openSignup(page)
  await page.getByRole('button', { name: '가입하고 취향 설정하기' }).click()
  await expect(page.getByRole('heading', { name: '먼저, 당신의 하루를 알려주세요.' })).toBeVisible()
  await page.getByRole('button', { name: '우리 동네 찾아보기' }).click()
  await page.getByRole('searchbox', { name: '지역명' }).fill('서울')
  await page.getByRole('button', { name: /서울 서울특별시/ }).click()
  await page.getByRole('radio', { name: '추위를 타요' }).check()
  await page.getByRole('radio', { name: '단정하게' }).check()
  await page.getByRole('radio', { name: '야외활동' }).check()
  await page.getByRole('radio', { name: '남성복 위주' }).check()
  await page.getByRole('checkbox', { name: '반바지', exact: true }).check()
  await page.getByRole('checkbox', { name: '샌들', exact: true }).check()
  expect(outfits).toHaveLength(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({ path: testInfo.outputPath('profile.png'), fullPage: true })
  await page.getByRole('button', { name: '저장하고 나의 추천 보기' }).click()
  await expect(page.getByRole('button', { name: '온도친구 님' })).toBeVisible()
  await expect(page.getByText('부드러운 코튼 셔츠', { exact: true })).toBeVisible()
  const saved = state.calls.find((call) => call.path.endsWith('/me/profile'))
  expect(saved.values.location_id).toBe(location.id)
  expect(saved.values.preferences).toMatchObject({
    cold_sensitivity: 'cold',
    style: 'formal',
    activity: 'outdoor',
    clothing_preference: 'menswear',
    avoid_items: ['sandals', 'shorts'],
  })
  expect(saved.headers['x-ondo-request']).toBe('1')
  expect(outfits).toHaveLength(1)
  expect(outfits[0].searchParams.get('clothing_preference')).toBe('menswear')
  expect(outfits[0].searchParams.getAll('avoid_items')).toEqual(['sandals', 'shorts'])
  const browserStorage = await page.evaluate(() => JSON.stringify(localStorage))
  expect(browserStorage).not.toContain(password)
  expect(browserStorage).not.toContain(user.email)
  expect(await page.evaluate(() => document.cookie)).not.toContain('ondo_session')
})

test('로그인한 프로필을 복원하고 로그아웃하면 계정 데이터를 화면에서 제거한다', async ({
  page,
}) => {
  await seed(page, busan)
  const state = await mockAccount(page, { profileReady: true })
  state.current.profile.preferences = {
    ...preferences,
    style: 'formal',
    clothing_preference: 'womenswear',
    avoid_items: ['heels'],
  }
  await page.goto('./#login')
  await page.getByRole('textbox', { name: '이메일', exact: true }).fill(user.email)
  await page.getByLabel('비밀번호', { exact: true }).fill(password)
  await page.getByRole('button', { name: '로그인하기' }).click()
  await expect(page.getByRole('button', { name: '온도친구 님' })).toBeVisible()
  await expect(page.getByRole('button', { name: '서울', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: '온도친구 님' })).toBeVisible()
  await page.getByRole('button', { name: '로그아웃', exact: true }).click()
  await expect(page.getByRole('button', { name: '로그인 · 회원가입' })).toBeVisible()
  await expect(page.getByRole('button', { name: '부산', exact: true })).toBeVisible()
  await expect(page.getByText('온도친구 님', { exact: true })).not.toBeVisible()
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('ondo.settings.v1')))
  expect(stored.location.id).toBe(busan.id)
  expect(stored.preferences.style).toBe('default')
})

test('로그아웃하면 같은 지역과 취향의 이전 계정 추천도 다시 조회한다', async ({ page }) => {
  await seed(page)
  await mockAccount(page, { signedIn: true, profileReady: true })
  await page.clock.setFixedTime(new Date(`${weeklyOutfit.forecast_start_date}T12:00:00+09:00`))
  await page.route('**/outfits/regions/**/weekly?**', (route) =>
    route.fulfill({ json: success(weeklyOutfit) }),
  )
  await page.goto('./')
  await expect(page.getByRole('button', { name: '온도친구 님' })).toBeVisible()
  const signedIn = page.waitForResponse('**/outfits/regions/**/weekly?**')
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await signedIn
  await expect(page.getByRole('heading', { name: '베스트 옷차림' })).toBeVisible()
  await page.getByRole('button', { name: '오늘', exact: true }).click()
  await page.getByRole('button', { name: '로그아웃', exact: true }).click()
  await expect(page.getByRole('button', { name: '로그인 · 회원가입' })).toBeVisible()
  const signedOut = page.waitForRequest('**/outfits/regions/**/weekly?**')
  await page.getByRole('button', { name: '일주일', exact: true }).click()
  await signedOut
})

test('잘못된 로그인은 오류를 표시하고 재입력할 수 있다', async ({ page }) => {
  await mockAccount(page)
  await page.goto('./#login')
  await page.getByRole('textbox', { name: '이메일', exact: true }).fill(user.email)
  await page.getByLabel('비밀번호', { exact: true }).fill('wrong-password')
  await page.getByRole('button', { name: '로그인하기' }).click()
  await expect(page.getByRole('alert')).toContainText('이메일 또는 비밀번호')
  await page.getByLabel('비밀번호', { exact: true }).fill(password)
  await page.getByRole('button', { name: '로그인하기' }).click()
  await expect(page.getByRole('heading', { name: '먼저, 당신의 하루를 알려주세요.' })).toBeVisible()
})

test('저장한 지역이 없는 계정은 기본 지역을 표시하고 취향만 저장할 수 있다', async ({ page }) => {
  const state = await mockAccount(page, { signedIn: true })
  await page.goto('./')
  await expect(page.locator('.toolbar-caption')).toHaveText('기본 지역 · 서울특별시 중구')
  expect(state.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
  await page.getByRole('button', { name: '내 취향 설정' }).click()
  await page.getByRole('radio', { name: '추위를 타요' }).check()
  await page.getByRole('button', { name: '내 취향 반영하기' }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  expect(state.calls.find((call) => call.method === 'PUT').values.location_id).toBeNull()
  await expect(page.locator('.toolbar-caption')).toHaveText('기본 지역 · 서울특별시 중구')
})

test('프로필 저장 실패는 초안을 유지하고 재시도 성공 후에만 적용한다', async ({ page }) => {
  const state = await mockAccount(page, { signedIn: true, profileReady: true })
  state.failSave = true
  await page.goto('./#profile')
  await page.getByRole('radio', { name: '편안하게' }).check()
  await page.getByRole('checkbox', { name: '원피스', exact: true }).check()
  await page.getByRole('button', { name: '저장하고 나의 추천 보기' }).click()
  await expect(page.getByRole('alert')).toContainText('저장에 실패')
  await expect(page.getByRole('radio', { name: '편안하게' })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: '원피스', exact: true })).toBeChecked()
  state.failSave = false
  await page.getByRole('button', { name: '저장하고 나의 추천 보기' }).click()
  await expect(page.locator('.success-notice')).toContainText('저장했어요')
  expect(state.current.profile.preferences.style).toBe('casual')
})

test('세션이 만료되면 프로필을 덮어쓰지 않고 재로그인을 안내한다', async ({ page }) => {
  const state = await mockAccount(page, { signedIn: true, profileReady: true })
  await page.goto('./#profile')
  await page.getByRole('radio', { name: '편안하게' }).check()
  state.expired = true
  await page.getByRole('button', { name: '저장하고 나의 추천 보기' }).click()
  await expect(page.getByRole('alert')).toContainText('세션이 만료되었어요')
  expect(state.current.profile.preferences.style).toBe('default')
  await expect(page.getByRole('button', { name: '로그인하기' })).toBeVisible()
  await expect(page.getByLabel('비밀번호', { exact: true })).toHaveValue('')
  await page.getByRole('textbox', { name: '이메일', exact: true }).fill(user.email)
  await page.getByLabel('비밀번호', { exact: true }).fill(password)
  await page.getByRole('button', { name: '로그인하기' }).click()
  await expect(page.getByRole('button', { name: '온도친구 님' })).toBeVisible()
})

test('새로고침 후 유효한 세션은 복원하고 쿠키가 사라지면 만료를 안내한다', async ({ page }) => {
  const state = await mockAccount(page, { signedIn: true, profileReady: true })
  await page.goto('./')
  await expect(page.getByRole('button', { name: '온도친구 님' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: '온도친구 님' })).toBeVisible()

  state.signedIn = false
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('세션이 만료되었어요')
  await expect(page.getByRole('button', { name: '로그인하기' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('ondo.signed-in.v1'))).toBeNull()
})

test('설정을 취소하면 추천 조건을 변경하지 않는다', async ({ page }) => {
  const state = await mockAccount(page, { signedIn: true, profileReady: true })
  await page.goto('./#profile')
  await page.getByRole('radio', { name: '더위를 타요' }).check()
  await page.getByRole('button', { name: '추천으로 돌아가기' }).click()
  await expect(page.getByRole('heading', { name: /오늘, 뭐 입지/ })).toBeVisible()
  expect(state.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
  expect(state.current.profile.preferences.cold_sensitivity).toBe('normal')
})
