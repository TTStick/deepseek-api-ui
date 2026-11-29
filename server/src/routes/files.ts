import { File } from 'node:buffer'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { env } from '../env.js'
import { getRuntimeConfig } from '../runtimeConfig.js'

/** 与前端直连 DeepSeek 时一致：Files API 必须携带的 beta 头 */
export const FILES_BETA = 'files-api-2025-04-14'

const MAX_FILE_BYTES = 64 * 1024 * 1024
const FILES_PATH = '/anthropic/v1/files'

const upstreamOrigin = () => env.deepseekApiOrigin.replace(/\/+$/, '')

const stringQuery = (value: unknown, fallback = '') =>
  typeof value === 'string' && value.trim() ? value.trim() : fallback

/**
 * 服务器模式下手机不保存 DeepSeek Key，附件由服务端代传给 Files API。
 * 单独抽出便于测试 multipart 与 beta 头。
 */
export const uploadFileUpstream = async (
  apiKey: string,
  file: Buffer,
  name: string,
  type: string,
  purpose: string | undefined
): Promise<Response> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', new File([file], name, { type }))
  return fetch(`${upstreamOrigin()}${FILES_PATH}`, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-beta': FILES_BETA,
    },
    body: form,
  })
}

const forward = async (reply: FastifyReply, upstream: Response) => {
  if (upstream.status === 204) {
    return reply.code(204).send()
  }
  const text = await upstream.text().catch(() => '')
  if (!upstream.ok && !text) {
    return reply.code(upstream.status).send({ error: { message: `Files API ${upstream.status}` } })
  }
  return reply
    .code(upstream.status)
    .type(upstream.headers.get('content-type') ?? 'application/json')
    .send(text)
}

export const registerFiles = (app: FastifyInstance) => {
  // 手机端直接发送文件字节，避免在 WebView 里做 multipart 编码；
  // 文件名/类型/用途走 query，避免额外 CORS 头。
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES },
    (_request, body, done) => {
      done(null, body)
    }
  )

  app.post('/files', { bodyLimit: MAX_FILE_BYTES }, async (request, reply) => {
    const apiKey = getRuntimeConfig().deepseekApiKey
    if (!apiKey) {
      return reply
        .code(400)
        .send({ error: { message: '服务端未配置 DeepSeek API Key，无法上传附件' } })
    }
    if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
      return reply.code(400).send({ error: { message: '缺少文件内容' } })
    }
    const query = request.query as Record<string, unknown>
    const name = stringQuery(query.name, 'upload.bin')
    const type = stringQuery(query.type, 'application/octet-stream')
    const purpose = stringQuery(query.purpose) || undefined
    let upstream: Response
    try {
      upstream = await uploadFileUpstream(apiKey, request.body, name, type, purpose)
    } catch (error) {
      request.log.error({ err: error }, 'files upstream upload failed')
      return reply.code(502).send({ error: { message: '附件上传失败：无法连接上游服务' } })
    }
    return forward(reply, upstream)
  })

  app.delete('/files/:id', async (request, reply) => {
    const apiKey = getRuntimeConfig().deepseekApiKey
    if (!apiKey) {
      return reply
        .code(400)
        .send({ error: { message: '服务端未配置 DeepSeek API Key，无法删除附件' } })
    }
    const { id } = request.params as { id: string }
    if (!/^[A-Za-z0-9._-]+$/.test(id)) {
      return reply.code(400).send({ error: { message: '附件 id 不合法' } })
    }
    let upstream: Response
    try {
      upstream = await fetch(`${upstreamOrigin()}${FILES_PATH}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: {
          'x-api-key': apiKey,
          'anthropic-beta': FILES_BETA,
        },
      })
    } catch (error) {
      request.log.error({ err: error }, 'files upstream delete failed')
      return reply.code(502).send({ error: { message: '附件删除失败：无法连接上游服务' } })
    }
    return forward(reply, upstream)
  })
}
