import { File } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FILES_BETA, uploadFileUpstream } from '../src/routes/files.js'

const onlyCall = <T>(items: T[]): T => {
  expect(items).toHaveLength(1)
  const item = items[0]
  if (!item) {
    throw new Error('expected one upstream call')
  }
  return item
}

describe('Files API 服务端代传', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('用服务端 Key 转发 multipart，并携带 files-api beta 头', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init })
        return new Response(JSON.stringify({ id: 'file_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      })
    )

    const response = await uploadFileUpstream(
      'server-key',
      Buffer.from('hello'),
      'photo.webp',
      'image/webp',
      undefined
    )

    expect(response.status).toBe(200)
    const call = onlyCall(calls)
    expect(call.url).toBe('https://api.deepseek.com/anthropic/v1/files')
    const headers = call.init.headers as Record<string, string>
    expect(headers['x-api-key']).toBe('server-key')
    expect(headers['anthropic-beta']).toBe(FILES_BETA)

    const form = call.init.body as FormData
    const file = form.get('file') as File
    expect(file.name).toBe('photo.webp')
    expect(file.type).toBe('image/webp')
    expect(file.size).toBe(5)
    expect(form.get('purpose')).toBeNull()
    expect(await response.json()).toEqual({ id: 'file_1' })
  })

  it('文档上传把 purpose 放在 file 之前', async () => {
    const calls: RequestInit[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        calls.push(init)
        return new Response('{}', { status: 200 })
      })
    )

    await uploadFileUpstream(
      'server-key',
      Buffer.from('%PDF'),
      'doc.pdf',
      'application/pdf',
      'user_data'
    )

    const form = onlyCall(calls).body as FormData
    expect(form.get('purpose')).toBe('user_data')
    const entries = Array.from(form.keys())
    expect(entries.indexOf('purpose')).toBeLessThan(entries.indexOf('file'))
    expect((form.get('file') as File).name).toBe('doc.pdf')
  })
})
