/* Hassa phone app — QR check-in against the desktop centre app over the local network */
const $ = (s) => document.querySelector(s)
const LS = { url: 'hassa.url', key: 'hassa.key' }

const state = {
  base: localStorage.getItem(LS.url) || '',
  key: localStorage.getItem(LS.key) || '',
  session: null,
  roster: [],
  stream: null,
  raf: 0,
  lastCode: '',
  lastAt: 0,
  mode: 'attendance' // or 'pair'
}

/* ---------- helpers ---------- */
function show (id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id))
}
function setMsg (text, ok) {
  const el = $('#setup-msg')
  el.textContent = text || ''
  el.classList.toggle('ok', !!ok)
}
async function api (path, opts = {}) {
  const res = await fetch(state.base.replace(/\/$/, '') + path, {
    ...opts,
    headers: { 'content-type': 'application/json', 'x-hassa-key': state.key, ...(opts.headers || {}) }
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status))
  return data
}
const todayISO = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const arabicDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number)
  try {
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(y, m - 1, d))
  } catch { return iso }
}
const timeNow = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const buzz = (ms) => { try { navigator.vibrate?.(ms) } catch {} }

/* ---------- connect ---------- */
async function connect (base, key) {
  state.base = base.trim().replace(/\/$/, '')
  state.key = key.trim()
  if (!/^https?:\/\//.test(state.base)) state.base = 'http://' + state.base
  setMsg('بجرّب الاتصال…', true)
  const res = await fetch(state.base + '/api/pair', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: state.key })
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) throw new Error('الكود غلط أو السيرفر مش شغال')
  localStorage.setItem(LS.url, state.base)
  localStorage.setItem(LS.key, state.key)
  setMsg('اتصلنا ✓', true)
  await loadSessions()
  show('screen-home')
}

async function loadSessions () {
  const data = await api('/api/sessions?date=' + todayISO())
  const list = $('#sessions')
  $('#home-date').textContent = arabicDate(data.date || todayISO())
  $('#home-dot').classList.toggle('off', false)
  if (!data.sessions?.length) {
    list.innerHTML = '<div class="empty" style="text-align:center;color:#8FA8A1;padding:40px 10px">مفيش حصص النهارده</div>'
    return
  }
  list.innerHTML = data.sessions.map(s => `
    <div class="sess" data-id="${s.id}">
      <div>
        <div class="sess-name">${escapeHtml(s.name)}</div>
        <div class="sess-sub">${escapeHtml(s.time || '')} · ${escapeHtml(s.room || '')}</div>
      </div>
      <div class="sess-count"><b>${s.present}</b><span>من ${s.total}</span></div>
    </div>`).join('')
  list.querySelectorAll('.sess').forEach(el => el.addEventListener('click', () => {
    const s = data.sessions.find(x => String(x.id) === el.dataset.id)
    if (s) openSession(s)
  }))
}
function escapeHtml (s = '') {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

/* ---------- session / scan ---------- */
async function openSession (s) {
  state.session = s
  state.roster = []
  $('#scan-group').textContent = s.name
  $('#feed').innerHTML = '<div class="empty">لسه مفيش مسح</div>'
  show('screen-scan')
  await refreshRoster()
  startCamera('attendance')
}
async function refreshRoster () {
  if (!state.session) return
  try {
    const data = await api('/api/roster?sessionId=' + state.session.id)
    state.roster = data.students || []
    const present = state.roster.filter(x => x.status === 'present' || x.status === 'late').length
    $('#scan-count').textContent = `${present} من ${state.roster.length}`
  } catch (e) {
    $('#scan-count').textContent = 'مش قادر أقرأ الكشف'
  }
}

async function startCamera (mode) {
  state.mode = mode
  stopCamera()
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
    const v = $('#video')
    v.srcObject = state.stream
    await v.play().catch(() => {})
    tick()
  } catch (e) {
    banner('الكاميرا مش متاحة', 'bad', 'استخدم الإدخال اليدوي')
    $('#manual-box').classList.remove('hidden')
  }
}
function stopCamera () {
  cancelAnimationFrame(state.raf)
  state.stream?.getTracks().forEach(t => t.stop())
  state.stream = null
}
const canvas = document.createElement('canvas')
function tick () {
  const v = $('#video')
  if (v && v.readyState >= 2 && window.jsQR) {
    const w = v.videoWidth, h = v.videoHeight
    if (w && h) {
      canvas.width = w; canvas.height = h
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      ctx.drawImage(v, 0, 0, w, h)
      const img = ctx.getImageData(0, 0, w, h)
      const found = window.jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' })
      if (found?.data) {
        const now = Date.now()
        if (found.data !== state.lastCode || now - state.lastAt > 5000) {
          state.lastCode = found.data
          state.lastAt = now
          handleScan(found.data)
        }
      }
    }
  }
  state.raf = requestAnimationFrame(tick)
}

async function handleScan (text) {
  if (state.mode === 'pair') return pairFromQr(text)
  try {
    const data = await api('/api/checkin', {
      method: 'POST',
      body: JSON.stringify({ sessionId: state.session.id, code: text })
    })
    const name = data.student?.name || text
    if (data.result === 'ok') {
      banner(name, 'ok', 'تم تسجيل الحضور')
      pushFeed(name, 'ok', 'حاضر')
      buzz(60)
      refreshRoster()
    } else if (data.result === 'already') {
      banner(name, 'warn', 'كان مسجل حاضر بالفعل')
      pushFeed(name, 'warn', 'مسجل قبل كده')
      buzz([30, 60, 30])
    } else if (data.result === 'not_enrolled') {
      banner(name, 'bad', 'مش في المجموعة دي')
      pushFeed(name, 'bad', 'مش في المجموعة')
      buzz(200)
    } else {
      banner(text, 'bad', 'الكود مش موجود')
      pushFeed(text, 'bad', 'كود غير معروف')
      buzz(200)
    }
  } catch (e) {
    banner('مش قادر أوصل للاب', 'bad', 'اتأكد من الواي فاي والسيرفر')
  }
}

function banner (title, kind, sub) {
  const el = $('#banner')
  el.className = 'banner show ' + kind
  el.innerHTML = escapeHtml(title) + (sub ? `<small>${escapeHtml(sub)}</small>` : '')
  clearTimeout(banner._t)
  banner._t = setTimeout(() => { el.className = 'banner ' + kind }, 1600)
}
function pushFeed (name, kind, label) {
  const feed = $('#feed')
  if (feed.querySelector('.empty')) feed.innerHTML = ''
  const row = document.createElement('div')
  row.className = 'row'
  row.innerHTML = `<span>${escapeHtml(name)}</span><span class="pill ${kind}">${escapeHtml(label)}</span><span class="t">${timeNow()}</span>`
  feed.prepend(row)
}

/* ---------- pairing by QR ---------- */
function pairFromQr (text) {
  try {
    const data = JSON.parse(text)
    if (!data.u || !data.k) throw new Error('bad')
    connect(data.u, data.k).catch(e => {
      setMsg(e.message)
      show('screen-setup')
      stopCamera()
    })
  } catch {
    banner('الكود ده مش كود ربط', 'bad', 'امسح الكود اللي في الإعدادات')
  }
}

/* ---------- wiring ---------- */
$('#btn-connect').addEventListener('click', async () => {
  try { await connect($('#in-url').value, $('#in-key').value) } catch (e) { setMsg(e.message) }
})
$('#btn-pair-scan').addEventListener('click', async () => {
  show('screen-scan')
  $('#scan-group').textContent = 'امسح كود الربط'
  $('#scan-count').textContent = ''
  $('#feed').innerHTML = '<div class="empty">الكود موجود في الإعدادات ← الموبايل والربط</div>'
  await startCamera('pair')
})
$('#btn-back').addEventListener('click', () => {
  stopCamera()
  if (state.mode === 'pair') { show('screen-setup'); return }
  show('screen-home')
  loadSessions().catch(() => {})
})
$('#btn-refresh').addEventListener('click', () => loadSessions().catch(e => setMsg(e.message)))
$('#btn-setup').addEventListener('click', () => { stopCamera(); show('screen-setup') })
$('#btn-manual').addEventListener('click', () => $('#manual-box').classList.toggle('hidden'))
$('#btn-code').addEventListener('click', () => {
  const v = $('#in-code').value.trim()
  if (v) { handleScan(v); $('#in-code').value = '' }
})
$('#in-code').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btn-code').click() })

/* boot */
;(async function boot () {
  $('#in-url').value = state.base
  $('#in-key').value = state.key
  if (state.base && state.key) {
    try {
      await connect(state.base, state.key)
      return
    } catch (e) {
      setMsg('الاتصال القديم مش شغال — اتأكد إن اللاب مفتوح')
    }
  }
  show('screen-setup')
})()
