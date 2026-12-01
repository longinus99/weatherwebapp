export const dynamic = 'force-dynamic'

function concentration(value) {
  if (value == null || String(value).trim() === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

export async function GET() {
  const key = process.env.SEOUL_AIR_API_KEY || process.env.NEXT_PUBLIC_SEOUL_FINE_DUST_API_KEY
  if (!key) return Response.json({ error: '서울시 대기질 API 키가 필요합니다.' }, { status: 503 })

  try {
    const url = 'http://openapi.seoul.go.kr:8088/' + encodeURIComponent(key) + '/json/RealtimeCityAir/1/25/'
    const upstream = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(12000) })
    if (!upstream.ok) throw new Error()
    const data = await upstream.json()
    const rows = data.RealtimeCityAir?.row
    if (!Array.isArray(rows)) throw new Error()
    const districts = {}
    for (const row of rows) {
      const name = row.MSRSTN_NM ?? row.MSRSTE_NM
      if (typeof name !== 'string' || !name.trim()) continue
      districts[name.trim()] = {
        fine: concentration(row.PM ?? row.PM10),
        ultra: concentration(row.FPM ?? row.PM25),
        observedAt: row.MSRMT_DT ?? row.MSRDT,
      }
    }
    if (Object.keys(districts).length === 0) throw new Error()
    const latest = Object.values(districts).map(row => String(row.observedAt ?? '')).sort().at(-1)
    if (!/^\d{12}$/.test(latest)) throw new Error()
    const measuredAt = Date.parse(latest.slice(0, 4) + '-' + latest.slice(4, 6) + '-' +
      latest.slice(6, 8) + 'T' + latest.slice(8, 10) + ':' + latest.slice(10, 12) + ':00+09:00')
    if (!Number.isFinite(measuredAt) || Date.now() - measuredAt > 3 * 3600000) {
      return Response.json({ error: '서울시 최신 관측값이 지연되고 있습니다.' }, {
        status: 503, headers: { 'Cache-Control': 'no-store' },
      })
    }
    return Response.json(districts, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    })
  } catch {
    return Response.json({ error: '서울시 대기질을 불러오지 못했습니다.' }, { status: 502 })
  }
}
