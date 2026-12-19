import { describe, expect, it } from 'vitest'
import { formatNetworkRegion, parseIpRegion } from '@/modules/learner-identity/network-region'

describe('learner network region', () => {
  it('keeps country, province and city and drops the ISP and ISO code', () => {
    expect(parseIpRegion('中国|广东省|深圳市|移动|CN')).toEqual({
      country: '中国',
      province: '广东省',
      city: '深圳市',
    })
    expect(parseIpRegion('United States|California|0|Google LLC|US')).toEqual({
      country: 'United States',
      province: 'California',
      city: null,
    })
  })

  it('treats reserved, empty and zero results as unknown', () => {
    expect(parseIpRegion('Reserved|Reserved|Reserved|0|0')).toBeNull()
    expect(parseIpRegion('')).toBeNull()
    expect(parseIpRegion('0|0|0|0|0')).toBeNull()
  })

  it('shows province and city in mainland China, the country elsewhere', () => {
    expect(formatNetworkRegion({ country: '中国', province: '广东省', city: '深圳市' })).toBe(
      '广东省 深圳市',
    )
    expect(formatNetworkRegion({ country: '中国', province: '北京市', city: '北京市' })).toBe(
      '北京市',
    )
    expect(formatNetworkRegion({ country: '中国', province: null, city: null })).toBe('中国')
    expect(formatNetworkRegion({ country: 'Australia', province: 'Queensland', city: null })).toBe(
      'Australia',
    )
    expect(formatNetworkRegion(null)).toBeNull()
  })
})
