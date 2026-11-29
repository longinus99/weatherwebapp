import { seoulDate } from '../../seoulDate'

const locations = [
  { name: '도봉구', nx: '61', ny: '129' },
  { name: '서대문구', nx: '59', ny: '127' },
]

function issue(now, hours) {
  const local = new Date(now.getTime() + 9 * 3600000 - 15 * 60000)
  let hour = hours.find(value => value <= local.getUTCHours())
  if (hour == null) {
    local.setUTCDate(local.getUTCDate() - 1)
    hour = hours[0]
  }
  return {
    date: local.toISOString().slice(0, 10),
    time: String(hour).padStart(2, '0') + '00',
  }
}

function number(value) {
  if (value == null || String(value).trim() === '') return null
  const result = Number(value)
  return Number.isFinite(result) ? result : null
}

function weatherCode(sky, rain) {
  if (rain === 3) return 73
  if (rain === 2) return 68
  if (rain === 1 || rain === 4) return 61
  if (sky === 4) return 3
  if (sky === 3) return 2
  return sky === 1 ? 0 : null
}

function textCode(text) {
  if (!text) return null
  if (text.includes('눈') && !text.includes('비')) return 73
  if (text.includes('비') || text.includes('소나기')) return 61
  if (text.includes('흐림')) return 3
  if (text.includes('구름')) return 2
  return text.includes('맑음') ? 0 : null
}

async function call(service, method, params, key) {
  const query = new URLSearchParams({
    serviceKey: key, pageNo: '1', numOfRows: '1500', dataType: 'JSON', ...params,
  })
  const response = await fetch('https://apis.data.go.kr/1360000/' + service + '/' + method + '?' + query, {
    next: { revalidate: 600 }, signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) throw new Error('기상청 연결 실패')
  const data = await response.json()
  if (data.response?.header?.resultCode !== '00') throw new Error('기상청 예보 조회 실패')
  const items = data.response?.body?.items?.item
  if (!Array.isArray(items) || !items.length) throw new Error('기상청 예보 없음')
  return items
}

function shortForecast(items) {
  const rows = new Map()
  for (const item of items) {
    const date = item.fcstDate
    const time = item.fcstTime
    if (!/^\d{8}$/.test(date) || !/^\d{4}$/.test(time)) continue
    const iso = date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6, 8)
    const stamp = iso + 'T' + time.slice(0, 2) + ':' + time.slice(2)
    if (!rows.has(stamp)) rows.set(stamp, { time: stamp })
    rows.get(stamp)[item.category] = number(item.fcstValue)
  }
  return [...rows.values()].sort((a, b) => a.time.localeCompare(b.time))
}

export async function GET() {
  let key = process.env.KMA_WEATHER_API_KEY || process.env.NEXT_PUBLIC_WEATHER_API_KEY
  if (!key) return Response.json({ error: '기상청 API 키가 필요합니다.' }, { status: 503 })
  try {
    key = decodeURIComponent(key)
  } catch {}
  const now = new Date()
  const today = seoulDate(now)
  const shortIssue = issue(now, [23, 20, 17, 14, 11, 8, 5, 2])
  const midIssue = issue(now, [18])
  const midKey = process.env.KMA_MID_API_KEY ? decodeURIComponent(process.env.KMA_MID_API_KEY) : key
  const tmFc = midIssue.date.replaceAll('-', '') + midIssue.time
  const shortParams = { base_date: shortIssue.date.replaceAll('-', ''), base_time: shortIssue.time }
  const midResults = await Promise.allSettled([
    call('MidFcstInfoService', 'getMidLandFcst', { regId: '11B00000', tmFc }, midKey),
    call('MidFcstInfoService', 'getMidTa', { regId: '11B10101', tmFc }, midKey),
  ])
  const land = midResults[0].status === 'fulfilled' ? midResults[0].value[0] : null
  const temperatures = midResults[1].status === 'fulfilled' ? midResults[1].value[0] : null

  const results = await Promise.allSettled(locations.map(async location => {
    const params = { ...shortParams, nx: location.nx, ny: location.ny }
    const items = await call('VilageFcstInfoService_2.0', 'getVilageFcst', params, key)
    // Keep this morning's hours and daily extrema after the latest forecast has moved past them.
    let morning = []
    if (shortIssue.date === today && shortIssue.time !== '0200') {
      try {
        morning = await call('VilageFcstInfoService_2.0', 'getVilageFcst',
          { ...params, base_date: today.replaceAll('-', ''), base_time: '0200' }, key)
      } catch {}
    }
    const rows = shortForecast([...morning, ...items])
    const days = Array.from({ length: 7 }, (_, offset) => {
      const date = seoulDate(now, offset)
      const daily = rows.filter(row => row.time.startsWith(date))
      const dayOffset = Math.round((Date.parse(date) - Date.parse(midIssue.date)) / 86400000)
      const periods = ['Am', 'Pm'].map((suffix, index) => ({
        label: index === 0 ? '오전' : '오후',
        condition: land?.['wf' + dayOffset + suffix] ?? null,
        probability: number(land?.['rnSt' + dayOffset + suffix]),
      }))
      const high = daily.find(row => row.TMX != null)?.TMX ?? number(temperatures?.['taMax' + dayOffset])
      const low = daily.find(row => row.TMN != null)?.TMN ?? number(temperatures?.['taMin' + dayOffset])
      const codes = daily.map(row => weatherCode(row.SKY, row.PTY)).filter(code => code != null)
      const code = codes.length ? Math.max(...codes) : textCode(periods[1].condition || periods[0].condition)
      return { date, high, low, code, periods, hourly: daily.some(row => row.TMP != null) }
    })
    return [location.name, {
      hours: rows.map(row => ({ time: row.time, temperature: row.TMP ?? null, probability: row.POP ?? null })),
      days,
      notice: !land || !temperatures ? '중기예보 조회 실패 · 기상청 중기예보 API 활용 승인을 확인해 주세요.' : null,
    }]
  }))
  const forecast = Object.fromEntries(results.filter(result => result.status === 'fulfilled').map(result => result.value))
  if (Object.keys(forecast).length !== locations.length) {
    return Response.json({ error: '기상청 예보를 불러오지 못했습니다.' }, { status: 502 })
  }
  return Response.json(forecast, { headers: { 'Cache-Control': 'no-store' } })
}
