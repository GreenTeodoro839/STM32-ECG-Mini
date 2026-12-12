const config = require('./config')
const auth = require('./session')

// Only the visible monitor owns a socket. Invalidate callbacks before closing it.
function connect(deviceId, receive, status) {
  let stopped = false, socket, retry, watchdog, attempts = 0
  const session = auth.get()
  function disconnect() {
    clearTimeout(watchdog)
    clearTimeout(retry)
    const previous = socket
    socket = null
    if (previous) previous.close({ code: 1000, fail() {} })
  }
  function open() {
    if (stopped || auth.get() !== session || !auth.guard()) return
    const url = config.socket + '/devices/' + encodeURIComponent(deviceId) + '?token=' + encodeURIComponent(session.token)
    const task = wx.connectSocket({ url, timeout: 10000, complete() {} })
    socket = task
    const current = () => !stopped && task === socket && session === auth.get()
    function lost(code) {
      if (!current()) return
      disconnect()
      if (code === 4401) return auth.logout(true)
      if (code === 4403) return status('forbidden')
      status('retry')
      retry = setTimeout(open, Math.min(16000, 1000 * Math.pow(2, attempts++)))
    }
    task.onClose(e => lost(e.code))
    task.onError(() => lost())
    let last = Date.now(), online = true
    function check() {
      if (!current() || !auth.guard()) return
      if (online && Date.now() - last > 12000) return lost()
      watchdog = setTimeout(check, 4000)
    }
    check()
    task.onMessage(({ data }) => {
      if (!current()) return
      let message
      try { message = JSON.parse(data) } catch (e) { return }
      last = Date.now()
      if (message.device) online = message.device.online
      if (message.type === 'snapshot') attempts = 0
      receive(message)
    })
  }
  open()
  return () => {
    stopped = true
    disconnect()
  }
}
module.exports = { connect }
