const { sendStatusPage, wantsStatusHtml } = require('./_lib/status-response.cjs')
const { clientIp } = require('./_client-ip')

const VALID_OWNER_RE = /^[A-Za-z0-9._-]{1,100}$/
const VALID_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/
const VALID_REF_RE = /^[A-Za-z0-9._/+~-]{1,256}$/
const ALLOWED_GITHUB_ARCHIVE_HOSTS = new Set(['api.github.com', 'codeload.github.com'])
const MAX_REDIRECTS = 2
const ARCHIVE_TIMEOUT_MS = process.env.VERCEL ? 8500 : 25000
const RATE_WINDOW_MS = 60 * 1000
const RATE_MAX_ARCHIVE_REQUESTS = 30
const archiveRateBuckets = new Map()

function getArchiveLimitBytes() {
  return process.env.VERCEL ? 4 * 1024 * 1024 : 25 * 1024 * 1024
}

function checkArchiveRateLimit(req) {
  const ip = clientIp(req)
  const now = Date.now()
  if (archiveRateBuckets.size > 500) {
    for (const [k, b] of archiveRateBuckets) {
      if (now - b.start > RATE_WINDOW_MS * 2) archiveRateBuckets.delete(k)
    }
  }
  const bucket = archiveRateBuckets.get(ip)
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    archiveRateBuckets.set(ip, { start: now, count: 1 })
    return { allowed: true, retryAfter: 0 }
  }
  bucket.count += 1
  if (bucket.count <= RATE_MAX_ARCHIVE_REQUESTS) {
    return { allowed: true, retryAfter: 0 }
  }
  return {
    allowed: false,
    retryAfter: Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - bucket.start)) / 1000)),
  }
}

function isSafeSegment(value, pattern) {
  if (typeof value !== 'string') return false
  if (!pattern.test(value)) return false
  if (value === '.' || value === '..' || value.includes('..')) return false
  return true
}

function isSafeRef(ref) {
  if (typeof ref !== 'string' || !ref) return false
  if (!VALID_REF_RE.test(ref)) return false
  if (ref.startsWith('/') || ref.endsWith('/') || ref.includes('//') || ref.includes('..')) return false
  return true
}

function isTrustedArchiveUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    return ALLOWED_GITHUB_ARCHIVE_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

async function handlePublicGitHubArchive(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  if (
    (req.headers && req.headers.authorization) ||
    (req.query && typeof req.query.token === 'string' && req.query.token.trim().length > 0)
  ) {
    return res.status(403).json({
      error: 'Private repository credentials must not be sent through the public archive relay.',
      code: 'PRIVATE_TOKEN_FORBIDDEN',
    })
  }

  const rate = checkArchiveRateLimit(req)
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfter))
    return res.status(429).json({ error: 'Too many archive import requests. Try again shortly.' })
  }

  const owner = typeof req.query?.owner === 'string' ? req.query.owner.trim() : ''
  const repo = typeof req.query?.repo === 'string' ? req.query.repo.trim() : ''
  const ref = typeof req.query?.ref === 'string' ? req.query.ref.trim() : 'HEAD'

  if (!isSafeSegment(owner, VALID_OWNER_RE) || !isSafeSegment(repo, VALID_REPO_RE) || !isSafeRef(ref)) {
    return res.status(400).json({ error: 'Invalid GitHub repository or ref parameters.' })
  }

  const encodedRef = ref.split('/').map((seg) => encodeURIComponent(seg)).join('/')
  let currentUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zipball/${encodedRef}`
  const maxBytes = getArchiveLimitBytes()

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ARCHIVE_TIMEOUT_MS)

  try {
    let upstream = null
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!isTrustedArchiveUrl(currentUrl)) {
        return res.status(502).json({ error: 'Blocked untrusted GitHub archive redirect.' })
      }
      upstream = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'GB-Coder-Public-Import',
        },
      })

      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get('location')
        if (!location) {
          return res.status(502).json({ error: 'GitHub archive redirect missing Location header.' })
        }
        const resolved = new URL(location, currentUrl).toString()
        if (!isTrustedArchiveUrl(resolved)) {
          return res.status(502).json({ error: 'Blocked unsafe archive redirect destination.' })
        }
        currentUrl = resolved
        continue
      }
      break
    }

    if (!upstream) {
      return res.status(502).json({ error: 'Failed to reach GitHub archive endpoint.' })
    }

    if (upstream.status === 404) {
      return res.status(404).json({ error: 'Public repository or ref not found on GitHub.' })
    }

    if (upstream.status === 403 || upstream.status === 429) {
      const resetHeader = upstream.headers.get('x-ratelimit-reset')
      if (resetHeader) res.setHeader('X-GitHub-RateLimit-Reset', resetHeader)
      return res.status(429).json({
        error: 'GitHub archive endpoint rate limit reached.',
        code: 'RATE_LIMITED',
      })
    }

    if (!upstream.ok) {
      return res.status(502).json({ error: `GitHub archive download failed (${upstream.status}).` })
    }

    const declaredLen = Number(upstream.headers.get('content-length') || 0)
    if (declaredLen > maxBytes) {
      return res.status(413).json({
        error: `Repository archive exceeds ${(maxBytes / (1024 * 1024)).toFixed(1)} MB relay limit.`,
        code: 'ARCHIVE_RELAY_LIMIT',
      })
    }

    const chunks = []
    let received = 0
    if (upstream.body && typeof upstream.body.getReader === 'function') {
      const reader = upstream.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          received += value.byteLength
          if (received > maxBytes) {
            try { await reader.cancel() } catch {}
            return res.status(413).json({
              error: `Repository archive exceeds ${(maxBytes / (1024 * 1024)).toFixed(1)} MB relay limit.`,
              code: 'ARCHIVE_RELAY_LIMIT',
            })
          }
          chunks.push(Buffer.from(value))
        }
      }
    } else {
      const arrBuf = await upstream.arrayBuffer()
      if (arrBuf.byteLength > maxBytes) {
        return res.status(413).json({
          error: `Repository archive exceeds ${(maxBytes / (1024 * 1024)).toFixed(1)} MB relay limit.`,
          code: 'ARCHIVE_RELAY_LIMIT',
        })
      }
      chunks.push(Buffer.from(arrBuf))
    }

    const body = Buffer.concat(chunks)
    if (typeof res.status === 'function') res.status(200)
    else res.statusCode = 200
    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Length', String(body.length))
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.end(body)
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return res.status(504).json({ error: 'GitHub archive download timed out.' })
    }
    console.error('[api/preview] GitHub archive relay error:', err && err.message ? err.message : err)
    return res.status(502).json({ error: 'Could not retrieve public GitHub archive.' })
  } finally {
    clearTimeout(timer)
  }
}

const { applyCorsHeaders } = require('./_lib/cors.cjs')

module.exports = async (req, res) => {
  applyCorsHeaders(req, res, { methods: 'GET, OPTIONS', headers: 'Content-Type' })

  if (req.method === 'OPTIONS') { res.status(200).end(); return }

  if (req.query && req.query.githubArchive === '1') {
    return handlePublicGitHubArchive(req, res)
  }

  try {
    if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
      if (wantsStatusHtml(req)) return sendStatusPage(res, 503)
      return res.status(503).json({ error: 'Share/Preview storage is not configured (missing Upstash Redis credentials).' })
    }

    const { Redis } = require('@upstash/redis')
    const redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    })

    const { id } = req.query
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{8}$/.test(id)) {
      if (wantsStatusHtml(req)) return sendStatusPage(res, 400)
      return res.status(400).json({ error: 'Invalid preview ID' })
    }

    const data = await redis.get(`preview:${id}`)
    if (!data) {
      if (wantsStatusHtml(req)) return sendStatusPage(res, 404)
      return res.status(404).json({ error: 'Preview not found or expired' })
    }

    const parsed = typeof data === 'string' ? JSON.parse(data) : data
    return res.status(200).json({
      html: parsed.html || '',
      css: parsed.css || '',
      javascript: parsed.javascript || ''
    })

  } catch (error) {
    console.error('[api/preview] Error:', error.message)
    if (wantsStatusHtml(req)) return sendStatusPage(res, 500)
    return res.status(500).json({ error: 'Failed to load preview. Try again.' })
  }
}
